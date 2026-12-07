import type { ConfigService } from '@nestjs/config';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService, RunAbortedError } from './agent.service.js';
import {
  HermesRun,
  HermesRunFailure,
  HermesRunsClient,
} from './hermes-runs.js';

// A run that names no model gets the cheapest one in the catalogue.
const DEFAULT_MODEL = 'claude-haiku-4-5';
const PROVIDER = 'anthropic';
const ALL_TOOLS = ['get_order', 'calculator'];

function hermesRun(overrides: Partial<HermesRun> = {}): HermesRun {
  return {
    hermesRunId: 'run_abc',
    status: 'completed',
    output: 'ok',
    toolEvents: [],
    usage: { promptTokens: 23_067, completionTokens: 117 },
    ...overrides,
  };
}

function setup() {
  const run = vi.fn<(...args: never[]) => Promise<HermesRun>>();
  const client = { run } as unknown as HermesRunsClient;
  const stateDir = mkdtempSync(join(tmpdir(), 'eval-tools-'));
  const config = {
    getOrThrow: vi.fn((key: string) =>
      key === 'EVAL_TOOLS_STATE_DIR' ? stateDir : PROVIDER,
    ),
  } as unknown as ConfigService;

  return { run, stateDir, service: new AgentService(client, config) };
}

function requestAt(run: ReturnType<typeof vi.fn>, index: number) {
  return run.mock.calls[index][0] as {
    model: string;
    provider: string;
    instructions: string;
    input: string;
  };
}

// Mirrors fetch: an already-aborted signal rejects rather than waiting for an
// abort event that has already fired.
function rejectsOnAbort({ signal }: { signal: AbortSignal }): Promise<never> {
  return new Promise((_resolve, reject) => {
    const stop = () => reject(new Error('aborted'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop);
  });
}

function selection(stateDir: string) {
  return JSON.parse(readFileSync(join(stateDir, 'selection.json'), 'utf8')) as {
    runId: string;
    allowed: string[];
  };
}

function logCall(stateDir: string, runId: string, tool: string) {
  writeFileSync(
    join(stateDir, 'trajectory.jsonl'),
    `${JSON.stringify({
      runId,
      tool,
      args: { order_id: 'A100' },
      result: 'ok',
      isError: false,
      denied: false,
      durationMs: 1,
    })}\n`,
    { flag: 'a' },
  );
}

describe('AgentService', () => {
  it('returns the answer, usage and latency from one Hermes run', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(hermesRun({ output: '169.5' }));

    const result = await service.run({
      input: "What's the combined total of orders A100 and A200?",
    });

    expect(result.output).toBe('169.5');
    expect(result.usage).toEqual({
      promptTokens: 23_067,
      completionTokens: 117,
    });
    expect(result.latencyMs).toEqual(expect.any(Number));
    expect(result.model).toBe(DEFAULT_MODEL);
    expect(result.hermesRunId).toBe('run_abc');
    expect(result.runId).toEqual(expect.any(String));
    expect(Date.parse(result.createdAt)).not.toBeNaN();
  });

  it('always sends the provider, so the requested model is authoritative', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(hermesRun());

    // Hermes silently ignores a bare `model` and falls back to its gateway
    // default, which would make every comparison meaningless.
    await service.run({ input: 'hello', model: 'claude-haiku-4-5' });

    expect(requestAt(run, 0)).toMatchObject({
      model: 'claude-haiku-4-5',
      provider: PROVIDER,
    });
  });

  it('names tools with the double-underscore runtime prefix', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'hello' });

    const { instructions } = requestAt(run, 0);
    expect(instructions).toContain('mcp__eval_tools__get_order');
    expect(instructions).toContain('mcp__eval_tools__calculator');
    expect(instructions).toContain('Do not use execute_code');
  });

  it('routes each catalogue model and reports back the one it ran', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(hermesRun());

    for (const [index, id] of [
      'claude-opus-5',
      'claude-sonnet-5',
      'claude-haiku-4-5',
    ].entries()) {
      const result = await service.run({ input: 'same prompt', model: id });

      expect(requestAt(run, index).model).toBe(id);
      expect(result.model).toBe(id);
    }
  });

  it('publishes every tool when the request omits a selection', async () => {
    const { run, stateDir, service } = setup();
    run.mockResolvedValue(hermesRun());

    const result = await service.run({ input: 'hello' });

    expect(result.toolsSelected).toEqual(ALL_TOOLS);
    expect(selection(stateDir)).toEqual({
      runId: result.runId,
      allowed: ALL_TOOLS,
    });
  });

  it('publishes a narrowed selection and keeps it out of the prompt', async () => {
    const { run, stateDir, service } = setup();
    run.mockResolvedValue(hermesRun());

    const result = await service.run({
      input: 'status of A100?',
      tools: ['get_order'],
    });

    expect(result.toolsSelected).toEqual(['get_order']);
    expect(selection(stateDir).allowed).toEqual(['get_order']);

    const { instructions } = requestAt(run, 0);
    expect(instructions).toContain('mcp__eval_tools__get_order');
    expect(instructions).not.toContain('mcp__eval_tools__calculator');
  });

  it('supports a no-tool run, which a noTools task needs', async () => {
    const { run, stateDir, service } = setup();
    run.mockResolvedValue(hermesRun({ output: 'Paris' }));

    const result = await service.run({
      input: "What's the capital of France?",
      tools: [],
    });

    expect(result.toolsSelected).toEqual([]);
    expect(selection(stateDir).allowed).toEqual([]);
    expect(requestAt(run, 0).instructions).toContain('No tools are enabled');
  });

  it('runs one at a time, so two runs cannot rescope each other', async () => {
    const { run, stateDir, service } = setup();
    let release: (value: HermesRun) => void = () => undefined;
    let started = 0;

    run.mockImplementation(() => {
      started += 1;
      return started === 1
        ? new Promise<HermesRun>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(hermesRun());
    });

    const first = service.run({ input: 'first', tools: ['get_order'] });
    const second = service.run({ input: 'second', tools: ['calculator'] });

    await vi.waitFor(() => expect(started).toBe(1));
    // selection.json holds one selection, and the MCP server reads it when the
    // first run's tool call arrives. A second run publishing now would silently
    // hand the first run the wrong tools.
    expect(selection(stateDir).allowed).toEqual(['get_order']);

    release(hermesRun());
    await expect(first).resolves.toMatchObject({
      toolsSelected: ['get_order'],
    });
    await expect(second).resolves.toMatchObject({
      toolsSelected: ['calculator'],
    });
    expect(selection(stateDir).allowed).toEqual(['calculator']);
  });

  it('does not start a queued run whose caller has already left', async () => {
    const { run, service } = setup();
    let release: (value: HermesRun) => void = () => undefined;
    run.mockImplementationOnce(
      () =>
        new Promise<HermesRun>((resolve) => {
          release = resolve;
        }),
    );

    const gone = new AbortController();
    const first = service.run({ input: 'first' });
    const second = service.run({ input: 'second' }, { signal: gone.signal });

    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    gone.abort();
    release(hermesRun());

    await first;
    await expect(second).rejects.toBeInstanceOf(RunAbortedError);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reports our tools by catalogue id and built-ins by their own name', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(
      hermesRun({
        toolEvents: [
          { tool: 'web_search', durationMs: 16, isError: false },
          { tool: 'mcp__eval_tools__get_order', durationMs: 5, isError: false },
          {
            tool: 'mcp__eval_tools__calculator',
            durationMs: 2,
            isError: false,
          },
        ],
      }),
    );

    const result = await service.run({ input: 'combined total?' });

    // `mustUse: ["get_order","calculator"]` matches on the ids, and the
    // built-in still counts so a noTools task fails on it.
    expect(result.toolsCalled).toEqual([
      'web_search',
      'get_order',
      'calculator',
    ]);
    expect(result.toolEvents).toEqual([
      { tool: 'web_search', builtIn: true, durationMs: 16, isError: false },
      { tool: 'get_order', builtIn: false, durationMs: 5, isError: false },
      { tool: 'calculator', builtIn: false, durationMs: 2, isError: false },
    ]);
  });

  it.each(['tool_search', 'tool_describe', 'tool_call'])(
    'refuses to score a run that went through %s',
    async (bridge) => {
      const { run, service } = setup();
      run.mockResolvedValue(
        hermesRun({
          toolEvents: [
            { tool: bridge, durationMs: 16, isError: false },
            {
              tool: 'mcp__eval_tools__get_order',
              durationMs: 5,
              isError: false,
            },
          ],
        }),
      );

      // Hermes defers MCP tools behind the bridge unless tool_search is off in
      // its config, and then the model's first attempt at our tool is rejected
      // before dispatch and retried. The answer can still look right, so
      // nothing but this check separates the two.
      await expect(
        service.run({ input: 'status of A100?' }),
      ).rejects.toMatchObject({
        status: 502,
        response: { bridgeTools: [bridge] },
      });
    },
  );

  it('surfaces a built-in tool call on a no-tool run', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(
      hermesRun({
        output: 'Paris',
        toolEvents: [{ tool: 'web_search', durationMs: 900, isError: false }],
      }),
    );

    // The MCP trajectory alone would have reported nothing here, so a noTools
    // task would have passed a run that actually searched the web.
    const result = await service.run({
      input: 'capital of France?',
      tools: [],
    });

    expect(result.toolsCalled).toEqual(['web_search']);
    expect(result.toolEvents[0].builtIn).toBe(true);
    expect(result.evalToolCalls).toEqual([]);
  });

  it('reports arguments and results for our tools from the MCP trajectory', async () => {
    const { run, stateDir, service } = setup();
    run.mockImplementation(() => {
      const { runId } = selection(stateDir);
      logCall(stateDir, runId, 'get_order');
      return Promise.resolve(
        hermesRun({
          toolEvents: [
            {
              tool: 'mcp__eval_tools__get_order',
              durationMs: 5,
              isError: false,
            },
          ],
        }),
      );
    });

    const result = await service.run({ input: 'status of A100?' });

    // The event stream leaves previews empty for MCP tools, so args and
    // results have to come from the MCP server's own log.
    expect(result.evalToolCalls).toHaveLength(1);
    expect(result.evalToolCalls[0]).toMatchObject({
      tool: 'get_order',
      args: { order_id: 'A100' },
      denied: false,
    });
  });

  it('ignores trajectory lines from other runs', async () => {
    const { run, stateDir, service } = setup();
    logCall(stateDir, 'some-other-run', 'calculator');
    run.mockResolvedValue(hermesRun());

    await expect(service.run({ input: 'hello' })).resolves.toMatchObject({
      evalToolCalls: [],
    });
  });

  it('rejects a model outside the catalogue with 400', async () => {
    const { run, service } = setup();

    await expect(
      service.run({ input: 'hello', model: 'gpt-4' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects a tool outside the catalogue with 400', async () => {
    const { run, service } = setup();

    await expect(
      service.run({ input: 'hello', tools: ['get_order', 'rm_rf'] }),
    ).rejects.toMatchObject({ status: 400 });
    expect(run).not.toHaveBeenCalled();
  });

  it('maps an empty answer to 502', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(hermesRun({ output: '' }));

    await expect(service.run({ input: 'hello' })).rejects.toMatchObject({
      status: 502,
    });
  });

  it('maps a failed run to 502 with the upstream detail', async () => {
    const { run, service } = setup();
    run.mockRejectedValue(
      new HermesRunFailure('run ended as run.failed', 'run.failed', 'run_abc'),
    );

    await expect(service.run({ input: 'hello' })).rejects.toMatchObject({
      status: 502,
      response: { detail: 'run ended as run.failed' },
    });
  });

  it('reports progress to onEvent with tool names normalized', async () => {
    const { run, service } = setup();
    run.mockImplementation(
      ({ onEvent }: { onEvent: (event: unknown) => void }) => {
        onEvent({ type: 'delta', text: 'One' });
        onEvent({ type: 'tool.started', tool: 'mcp__eval_tools__get_order' });
        onEvent({
          type: 'tool.completed',
          tool: 'mcp__eval_tools__get_order',
          durationMs: 5,
          isError: false,
        });
        onEvent({ type: 'tool.started', tool: 'execute_code' });
        return Promise.resolve(hermesRun({ output: 'One' }));
      },
    );

    const seen: unknown[] = [];
    const result = await service.run(
      { input: 'status of A100?' },
      { onEvent: (event) => seen.push(event) },
    );

    expect(seen[0]).toEqual({
      type: 'run.started',
      runId: result.runId,
      model: DEFAULT_MODEL,
      toolsSelected: ALL_TOOLS,
    });
    expect(seen.slice(1)).toEqual([
      { type: 'output.delta', text: 'One' },
      { type: 'tool.started', tool: 'get_order', builtIn: false },
      {
        type: 'tool.completed',
        tool: 'get_order',
        builtIn: false,
        durationMs: 5,
        isError: false,
      },
      { type: 'tool.started', tool: 'execute_code', builtIn: true },
    ]);
  });

  it('announces the run before any upstream call, so a slow run is visible', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(hermesRun());

    const seen: string[] = [];
    await service.run(
      { input: 'hello', tools: ['get_order'] },
      {
        onEvent: (event) => {
          seen.push(event.type);
          if (event.type === 'run.started') expect(run).not.toHaveBeenCalled();
        },
      },
    );

    expect(seen[0]).toBe('run.started');
  });

  it('aborts the upstream run when the caller goes away', async () => {
    const { run, service } = setup();
    const gone = new AbortController();
    run.mockImplementation(rejectsOnAbort);

    const pending = service.run(
      { input: 'never mind' },
      { signal: gone.signal },
    );
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    gone.abort();

    // Not a 502: nobody is listening, so there is no failure to report.
    await expect(pending).rejects.toBeInstanceOf(RunAbortedError);
  });

  it('gives up with 504 when Hermes runs past the deadline', async () => {
    const { run, service } = setup();

    // AbortSignal.timeout isn't affected by fake timers, so drive the deadline
    // from a controller this test owns.
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);

    run.mockImplementation(rejectsOnAbort);

    const pending = service.run({ input: 'take forever' });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    deadline.abort();

    await expect(pending).rejects.toMatchObject({ status: 504 });
    vi.restoreAllMocks();
  });
});
