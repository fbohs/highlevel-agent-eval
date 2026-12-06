import { HermesRunFailure, HermesRunsClient } from './hermes-runs.js';

const BASE = 'http://127.0.0.1:8642/v1';

function sse(...frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream({
    start(controller) {
      // Split mid-frame so the parser has to buffer across reads, which is
      // what a real socket does.
      const payload = `: open\n\n${frames.join('')}`;
      const half = Math.ceil(payload.length / 2);
      controller.enqueue(encoder.encode(payload.slice(0, half)));
      controller.enqueue(encoder.encode(payload.slice(half)));
      controller.close();
    },
  });
}

const frame = (event: Record<string, unknown>) =>
  `id: 0\ndata: ${JSON.stringify(event)}\n\n`;

function stubFetch(body: ReadableStream<Uint8Array>, runId = 'run_1') {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ run_id: runId, status: 'started' }),
    })
    .mockResolvedValueOnce({ ok: true, status: 200, body });

  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const request = () => ({
  model: 'claude-haiku-4-5',
  provider: 'anthropic',
  instructions: 'use the tools',
  input: 'hello',
  signal: AbortSignal.timeout(5_000),
});

describe('HermesRunsClient', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('pairs tool events and returns the terminal output and usage', async () => {
    stubFetch(
      sse(
        frame({ event: 'tool.started', tool: 'web_search', tool_call_id: 't1' }),
        frame({
          event: 'tool.completed',
          tool: 'web_search',
          tool_call_id: 't1',
          duration: 0.5,
          error: false,
        }),
        // Deltas stream to `onEvent`; the aggregate takes the terminal output.
        frame({ event: 'message.delta', delta: 'partial' }),
        frame({
          event: 'tool.started',
          tool: 'mcp__eval_tools__get_order',
          tool_call_id: 't2',
        }),
        frame({
          event: 'tool.completed',
          tool: 'mcp__eval_tools__get_order',
          tool_call_id: 't2',
          duration: 0,
          error: true,
        }),
        frame({
          event: 'run.completed',
          output: '  169.5  ',
          usage: { input_tokens: 23_067, output_tokens: 117 },
        }),
      ),
    );

    const run = await new HermesRunsClient(BASE, 'key').run(request());

    expect(run.output).toBe('169.5');
    expect(run.usage).toEqual({ promptTokens: 23_067, completionTokens: 117 });
    expect(run.toolEvents).toEqual([
      { tool: 'web_search', durationMs: 500, isError: false },
      { tool: 'mcp__eval_tools__get_order', durationMs: 0, isError: true },
    ]);
  });

  it('keeps two parallel calls to one tool apart without a tool_call_id', async () => {
    stubFetch(
      sse(
        // Hermes omits tool_call_id when it is empty, so both calls key alike.
        frame({ event: 'tool.started', tool: 'mcp__eval_tools__get_order' }),
        frame({ event: 'tool.started', tool: 'mcp__eval_tools__get_order' }),
        frame({
          event: 'tool.completed',
          tool: 'mcp__eval_tools__get_order',
          duration: 0.01,
          error: false,
        }),
        frame({
          event: 'tool.completed',
          tool: 'mcp__eval_tools__get_order',
          duration: 0.01,
          error: false,
        }),
        frame({ event: 'run.completed', output: '169.5' }),
      ),
    );

    const run = await new HermesRunsClient(BASE, 'key').run(request());

    // Two calls, not three: neither start may survive as a phantom event.
    expect(run.toolEvents).toEqual([
      { tool: 'mcp__eval_tools__get_order', durationMs: 10, isError: false },
      { tool: 'mcp__eval_tools__get_order', durationMs: 10, isError: false },
    ]);
  });

  it('reports deltas and tool events to onEvent as frames arrive', async () => {
    stubFetch(
      sse(
        frame({ event: 'message.delta', delta: 'One' }),
        frame({ event: 'tool.started', tool: 'calculator', tool_call_id: 't1' }),
        frame({
          event: 'tool.completed',
          tool: 'calculator',
          tool_call_id: 't1',
          duration: 0.25,
          error: false,
        }),
        frame({ event: 'message.delta', delta: ', two.' }),
        frame({ event: 'run.completed', output: 'One, two.' }),
      ),
    );

    const seen: unknown[] = [];
    await new HermesRunsClient(BASE, 'key').run({
      ...request(),
      onEvent: (event) => seen.push(event),
    });

    expect(seen).toEqual([
      { type: 'delta', text: 'One' },
      { type: 'tool.started', tool: 'calculator' },
      {
        type: 'tool.completed',
        tool: 'calculator',
        durationMs: 250,
        isError: false,
      },
      { type: 'delta', text: ', two.' },
    ]);
  });

  it('skips an empty delta rather than emitting a blank event', async () => {
    stubFetch(
      sse(
        frame({ event: 'message.delta', delta: '' }),
        frame({ event: 'run.completed', output: 'ok' }),
      ),
    );

    const seen: unknown[] = [];
    await new HermesRunsClient(BASE, 'key').run({
      ...request(),
      onEvent: (event) => seen.push(event),
    });

    expect(seen).toEqual([]);
  });

  it('sends the model and provider on creation', async () => {
    const fetchMock = stubFetch(sse(frame({ event: 'run.completed', output: 'ok' })));

    await new HermesRunsClient(BASE, 'key').run(request());

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body).toMatchObject({
      model: 'claude-haiku-4-5',
      provider: 'anthropic',
      instructions: 'use the tools',
      input: 'hello',
    });
  });

  it('keeps a tool that started but never completed', async () => {
    stubFetch(
      sse(
        frame({ event: 'tool.started', tool: 'execute_code', tool_call_id: 't1' }),
        frame({ event: 'run.completed', output: 'done' }),
      ),
    );

    const run = await new HermesRunsClient(BASE, 'key').run(request());

    // A no-tool task has to fail on this, so it cannot be dropped — but the
    // run completed cleanly, so there is nothing to call an error.
    expect(run.toolEvents).toEqual([
      { tool: 'execute_code', durationMs: 0, isError: false },
    ]);
  });

  it('throws when the run ends in a non-completed terminal state', async () => {
    stubFetch(sse(frame({ event: 'run.failed', error: 'provider down' })));

    await expect(
      new HermesRunsClient(BASE, 'key').run(request()),
    ).rejects.toBeInstanceOf(HermesRunFailure);
  });

  it('throws when the stream ends before a terminal event', async () => {
    stubFetch(sse(frame({ event: 'message.delta', delta: 'partial' })));

    await expect(
      new HermesRunsClient(BASE, 'key').run(request()),
    ).rejects.toMatchObject({ status: 'incomplete' });
  });

  it('throws when run creation fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 503, json: () => ({}) }),
    );

    await expect(
      new HermesRunsClient(BASE, 'key').run(request()),
    ).rejects.toMatchObject({ status: '503' });
  });
});
