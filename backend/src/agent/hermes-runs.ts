export interface HermesToolEvent {
  tool: string;
  durationMs: number;
  isError: boolean;
}

export interface HermesRun {
  hermesRunId: string;
  status: string;
  output: string;
  toolEvents: HermesToolEvent[];
  usage: { promptTokens: number; completionTokens: number } | null;
}

export type HermesStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool.started'; tool: string }
  | {
      type: 'tool.completed';
      tool: string;
      durationMs: number;
      isError: boolean;
    };

export interface HermesRunRequest {
  model: string;
  provider: string;
  instructions: string;
  input: string;
  signal: AbortSignal;
  // Fires as frames arrive. The aggregate is still returned, so a caller that
  // only wants the final answer can omit this.
  onEvent?: (event: HermesStreamEvent) => void;
}

export class HermesRunFailure extends Error {
  constructor(
    message: string,
    readonly status: string,
    readonly hermesRunId: string | null,
  ) {
    super(message);
  }
}

interface ToolStarted {
  event: 'tool.started';
  tool: string;
  tool_call_id?: string;
}

interface ToolCompleted {
  event: 'tool.completed';
  tool: string;
  duration?: number;
  error?: boolean;
  tool_call_id?: string;
}

interface MessageDelta {
  event: 'message.delta';
  delta?: string;
}

interface RunTerminal {
  event: string;
  output?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
  error?: unknown;
}

type RunEvent = ToolStarted | ToolCompleted | MessageDelta | RunTerminal;

const TERMINAL = new Set([
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.interrupted',
]);

// The runs API is the only surface that reports every tool call, built-ins
// included, which is what grading a no-tool task requires. The OpenAI-compatible
// endpoints replay tool calls as already-executed and omit the built-ins.
export class HermesRunsClient {
  constructor(
    private readonly baseUrl: string,
    private readonly apiKey: string,
  ) {}

  async run(request: HermesRunRequest): Promise<HermesRun> {
    const created = await this.post(request);
    const hermesRunId = created.run_id;

    const response = await fetch(
      `${this.baseUrl}/runs/${encodeURIComponent(hermesRunId)}/events`,
      {
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          accept: 'text/event-stream',
        },
        signal: request.signal,
      },
    );

    if (!response.ok || !response.body) {
      throw new HermesRunFailure(
        `events stream failed with ${response.status}`,
        'stream_failed',
        hermesRunId,
      );
    }

    return this.drain(response.body, hermesRunId, request.onEvent);
  }

  private async post(
    request: HermesRunRequest,
  ): Promise<{ run_id: string; status?: string }> {
    const response = await fetch(`${this.baseUrl}/runs`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: request.model,
        // Without `provider` Hermes ignores the requested model and silently
        // uses its gateway default.
        provider: request.provider,
        instructions: request.instructions,
        input: request.input,
      }),
      signal: request.signal,
    });

    if (!response.ok) {
      throw new HermesRunFailure(
        `run creation failed with ${response.status}`,
        String(response.status),
        null,
      );
    }

    const created = (await response.json()) as { run_id?: string };
    if (!created.run_id) {
      throw new HermesRunFailure('run creation returned no run_id', '200', null);
    }

    return { run_id: created.run_id };
  }

  private async drain(
    body: ReadableStream<Uint8Array>,
    hermesRunId: string,
    onEvent?: (event: HermesStreamEvent) => void,
  ): Promise<HermesRun> {
    const reader = body.getReader();
    const decoder = new TextDecoder();

    // tool.started carries the name, tool.completed the outcome; correlate on
    // tool_call_id so the pair becomes one event with a duration. Hermes omits
    // that field when it is empty, and the orders task calls one tool twice in
    // parallel, so two starts can share a key: count them instead of keeping a
    // single entry, or one call leaks out as a phantom third event.
    const pending = new Map<string, { tool: string; outstanding: number }>();
    const toolEvents: HermesToolEvent[] = [];
    let buffer = '';
    let terminal: RunTerminal | null = null;

    try {
      while (!terminal) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        let cut = buffer.indexOf('\n\n');
        for (; cut !== -1; cut = buffer.indexOf('\n\n')) {
          const frame = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);

          const event = parseFrame(frame);
          if (!event) continue;

          if (event.event === 'message.delta') {
            const text = (event as MessageDelta).delta;
            if (text) onEvent?.({ type: 'delta', text });
            continue;
          }

          if (event.event === 'tool.started') {
            const started = event as ToolStarted;
            const key = started.tool_call_id ?? started.tool;
            const entry = pending.get(key);

            if (entry) entry.outstanding += 1;
            else pending.set(key, { tool: started.tool, outstanding: 1 });

            onEvent?.({ type: 'tool.started', tool: started.tool });
            continue;
          }

          if (event.event === 'tool.completed') {
            const completed = event as ToolCompleted;
            const key = completed.tool_call_id ?? completed.tool;
            const entry = pending.get(key);

            if (entry && --entry.outstanding < 1) pending.delete(key);
            const toolEvent = {
              tool: completed.tool,
              durationMs: Math.round((completed.duration ?? 0) * 1000),
              isError: completed.error === true,
            };
            toolEvents.push(toolEvent);
            onEvent?.({ type: 'tool.completed', ...toolEvent });
            continue;
          }

          if (TERMINAL.has(event.event)) {
            terminal = event as RunTerminal;
            break;
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }

    if (!terminal) {
      throw new HermesRunFailure(
        'events stream ended before the run finished',
        'incomplete',
        hermesRunId,
      );
    }

    // A tool that started and never completed still happened — a no-tool task
    // must fail on it rather than ignore it. Only a clean run.completed reaches
    // here (any other terminal throws below), so there is no evidence it
    // failed: report the call, not an outcome we never saw.
    for (const { tool, outstanding } of pending.values()) {
      for (let call = 0; call < outstanding; call += 1) {
        toolEvents.push({ tool, durationMs: 0, isError: false });
      }
    }

    if (terminal.event !== 'run.completed') {
      throw new HermesRunFailure(
        `run ended as ${terminal.event}`,
        terminal.event,
        hermesRunId,
      );
    }

    return {
      hermesRunId,
      status: 'completed',
      output: (terminal.output ?? '').trim(),
      toolEvents,
      usage: terminal.usage
        ? {
            promptTokens: terminal.usage.input_tokens ?? 0,
            completionTokens: terminal.usage.output_tokens ?? 0,
          }
        : null,
    };
  }
}

// Frames are `id: n` plus `data: {json}`; `:` comments are keepalives.
function parseFrame(frame: string): RunEvent | null {
  for (const line of frame.split('\n')) {
    if (!line.startsWith('data:')) continue;

    try {
      const parsed = JSON.parse(line.slice(5).trim()) as RunEvent;
      return typeof parsed.event === 'string' ? parsed : null;
    } catch {
      return null;
    }
  }

  return null;
}
