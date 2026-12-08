import type { ConfigService } from '@nestjs/config';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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

// Stands in for ~/.hermes/config.yaml: the one key the backend rewrites per
// arm, plus comments and unrelated keys the rewrite has to leave alone.
const HERMES_CONFIG = `# Hermes Agent CLI Configuration
_config_version: 56

skills:
  # Nudge the agent to create skills after complex tasks.
  creation_nudge_interval: 15

model:
  default: "claude-sonnet-5"

platform_toolsets:
  cli: []
  telegram: [hermes-telegram]
  api_server:
    - eval_tools
  # Plugin platforms need no row.

mcp_servers:
  eval_tools:
    command: "node"
    supports_parallel_tool_calls: true
`;

function setup() {
  const run = vi.fn<(...args: never[]) => Promise<HermesRun>>();
  const client = { run } as unknown as HermesRunsClient;
  const stateDir = mkdtempSync(join(tmpdir(), 'eval-tools-'));
  const hermesHome = mkdtempSync(join(tmpdir(), 'hermes-home-'));
  const configPath = join(hermesHome, 'config.yaml');
  writeFileSync(configPath, HERMES_CONFIG);
  // Two local skills, one nested under a category, as the real dir is: the
  // rewrite has to find both to keep them out of the eval's skill index.
  for (const relative of ['own-skill', 'category/nested-skill']) {
    mkdirSync(join(hermesHome, 'skills', relative), { recursive: true });
    writeFileSync(join(hermesHome, 'skills', relative, 'SKILL.md'), '# x\n');
  }
  const config = {
    getOrThrow: vi.fn((key: string) => {
      if (key === 'EVAL_TOOLS_STATE_DIR') return stateDir;
      if (key === 'HERMES_CONFIG_PATH') return configPath;
      return PROVIDER;
    }),
  } as unknown as ConfigService;

  return {
    run,
    stateDir,
    configPath,
    // Where Hermes keeps MEMORY.md and USER.md: get_memory_dir() is
    // HERMES_HOME/memories with no config key, so it is derived, not set.
    memoryDir: join(hermesHome, 'memories'),
    service: new AgentService(client, config),
  };
}

function hermesConfig(configPath: string) {
  return readFileSync(configPath, 'utf8');
}

// A host that has used Hermes normally, which is the state the pinning exists
// for. Entries are §-delimited, as MemoryStore writes them.
function seedMemory(memoryDir: string, memory: string, user: string) {
  mkdirSync(memoryDir, { recursive: true });
  writeFileSync(join(memoryDir, 'MEMORY.md'), memory);
  writeFileSync(join(memoryDir, 'USER.md'), user);
}

function memoryFile(memoryDir: string, name: string): string | null {
  const path = join(memoryDir, name);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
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
      skillsSelected: [],
      memoriesSelected: [],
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
  it('leaves the skills toolset off for a run that did not ask for it', async () => {
    const { run, service, configPath } = setup();
    run.mockResolvedValue(hermesRun());

    const result = await service.run({ input: 'hello' });

    // The inverse of `tools`, where omitting means all of them: the skills
    // toolset changes the system prompt Hermes injects, so an unasked-for run
    // has to behave as it did before this axis existed.
    expect(result.skillsSelected).toEqual([]);
    expect(hermesConfig(configPath)).toContain(
      'api_server:\n    - eval_tools\n',
    );
    expect(hermesConfig(configPath)).not.toContain('external_dirs');
    expect(requestAt(run, 0).instructions).not.toContain('skills_list');
  });

  it('turns the skills toolset on in the harness config for a skills run', async () => {
    const { run, service, configPath } = setup();
    run.mockResolvedValue(hermesRun());

    const result = await service.run({
      input: 'ledger reference for A100?',
      skills: ['order-ledger-conventions'],
    });

    expect(result.skillsSelected).toEqual(['order-ledger-conventions']);

    const patched = hermesConfig(configPath);
    // An explicit list means named keys only — no composite expansion — so the
    // skills toolset has to be named alongside eval_tools or the skill index
    // in Hermes' own system prompt comes back empty.
    expect(patched).toContain('api_server:\n    - eval_tools\n    - skills\n');
    expect(patched).toContain('eval-skills');
    expect(patched).toContain('creation_nudge_interval: 0');
    // Prompt text that varies with the iteration count is not something a
    // comparison can carry, and the host's own skills are not part of the arm.
    expect(patched).toMatch(
      /platform_disabled:\s*\n\s+api_server:\s*\n\s+- nested-skill\s*\n\s+- own-skill/,
    );
    expect(requestAt(run, 0).instructions).toContain('skills_list');
    expect(requestAt(run, 0).instructions).toContain('Never call skill_manage');
  });

  it('patches the harness config without disturbing the rest of it', async () => {
    const { run, service, configPath } = setup();
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'x', skills: ['order-ledger-conventions'] });
    await service.run({ input: 'x' });

    // It is the user's global config: a rewrite that dropped a comment or an
    // unrelated key would be hostile, and the damage would only show up as
    // some other Hermes feature quietly changing behaviour.
    const patched = hermesConfig(configPath);
    expect(patched).toContain('# Hermes Agent CLI Configuration');
    expect(patched).toContain('# Nudge the agent to create skills');
    expect(patched).toContain('_config_version: 56');
    expect(patched).toContain('default: "claude-sonnet-5"');
    expect(patched).toContain('supports_parallel_tool_calls: true');
    expect(patched).toContain('telegram: [hermes-telegram]');
    // Off again: only the toolset list goes back, because the remaining keys
    // are inert without the skills tools and were not ours to delete.
    expect(patched).toContain('api_server:\n    - eval_tools\n  #');
  });

  it('keeps the original config as a backup, taken once', async () => {
    const { run, service, configPath } = setup();
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'x', skills: ['order-ledger-conventions'] });
    const backup = readFileSync(`${configPath}.eval-backup`, 'utf8');
    await service.run({ input: 'x' });

    // Refreshed per write it would be a copy of our own last patch rather
    // than the file as the user left it.
    expect(backup).toBe(HERMES_CONFIG);
    expect(readFileSync(`${configPath}.eval-backup`, 'utf8')).toBe(
      HERMES_CONFIG,
    );
  });

  it('leaves the config untouched when the arm needs no change', async () => {
    const { run, service, configPath } = setup();
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'x' });
    const first = statSync(configPath).mtimeMs;
    await service.run({ input: 'x' });

    // A suite is dozens of runs on one arm; rewriting an identical file each
    // time is only a chance for the harness to read a torn one.
    expect(statSync(configPath).mtimeMs).toBe(first);
  });

  it('disables a fixture skill the run did not select, by name', async () => {
    const { run, service, configPath } = setup();
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'x', skills: [] });
    // Verified against the live harness: a name in platform_disabled is absent
    // from skills_list whichever tier it came from, external dirs included.
    // That is what makes a narrower-than-the-whole-directory selection real
    // rather than claimed, because Hermes indexes an external dir whole.
    expect(hermesConfig(configPath)).not.toContain('order-ledger-conventions');

    await service.run({ input: 'x', skills: ['order-ledger-conventions'] });
    const on = hermesConfig(configPath);
    expect(on).toContain('external_dirs');
    expect(on).not.toMatch(/- order-ledger-conventions/);
  });

  it('refuses to score a run that called skill_manage', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(
      hermesRun({
        toolEvents: [
          { tool: 'skills_list', durationMs: 4, isError: false },
          { tool: 'skill_manage', durationMs: 9, isError: false },
        ],
      }),
    );

    // Hermes' skills toolset is indivisible, so skill_manage cannot be
    // withheld. A skill it created lands in ~/.hermes/skills, where every
    // later skills-on run would find it: cross-run state, and a run that is
    // no more comparable than a bridged one.
    await expect(
      service.run({
        input: 'ledger reference for A100?',
        skills: ['order-ledger-conventions'],
      }),
    ).rejects.toMatchObject({
      status: 502,
      response: { skillWriteTools: ['skill_manage'] },
    });
  });

  it('rejects a skill outside the catalogue', async () => {
    const { service } = setup();

    await expect(
      service.run({ input: 'hello', skills: ['make-me-a-sandwich'] }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("empties the host's memory for a run that did not ask for any", async () => {
    const { run, service, memoryDir } = setup();
    seedMemory(
      memoryDir,
      'The escalation code for damaged shipments is PLUM-8831.',
      'The user prefers terse answers.',
    );
    run.mockResolvedValue(hermesRun());

    const result = await service.run({ input: 'hello' });

    // This is the correctness fix, not a convenience. Naming only eval_tools in
    // platform_toolsets withholds the memory *tool*; it does not stop Hermes
    // injecting the *text*. api_server builds its agent without skip_memory, so
    // the store is always loaded and system_prompt.py gates the block on the
    // store existing rather than on the toolset. Unpinned, a host's own
    // memories would join every arm of every suite.
    expect(result.memoriesSelected).toEqual([]);
    expect(memoryFile(memoryDir, 'MEMORY.md')).toBe('');
    // USER.md is a second store with its own prompt block, so emptying only
    // MEMORY.md would leave half the contamination in place.
    expect(memoryFile(memoryDir, 'USER.md')).toBe('');
  });

  it('pins the selected fixture into the harness memory store', async () => {
    const { run, service, memoryDir } = setup();
    run.mockResolvedValue(hermesRun());

    const result = await service.run({
      input: 'escalation code for a damaged shipment?',
      memories: ['support-desk-policy'],
    });

    expect(result.memoriesSelected).toEqual(['support-desk-policy']);
    const pinned = memoryFile(memoryDir, 'MEMORY.md') ?? '';
    expect(pinned).toContain('PLUM-8831');
    // Entries have to be §-delimited or the store parses the lot as one
    // oversized entry, which then blocks every later write with no visible
    // cause (memory_tool_store.py, #10877).
    expect(pinned).toContain('\n§\n');
    expect(pinned.length).toBeLessThan(2_200);
  });

  it('adds no prompt text for a memory run, so only the memory differs', async () => {
    const { run, service } = setup();
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'x' });
    await service.run({ input: 'x', memories: ['support-desk-policy'] });

    // Unlike skills, which needed a line telling the model to go and look,
    // Hermes injects the memory block itself. Identical instructions keep the
    // paired comparison about the memory and nothing else.
    expect(requestAt(run, 1).instructions).toBe(requestAt(run, 0).instructions);
  });

  it("overwrites the host's memory with no backup, by design", async () => {
    const { run, service, memoryDir } = setup();
    seedMemory(memoryDir, 'A host fact.', 'A host preference.');
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'x', memories: ['support-desk-policy'] });
    await service.run({ input: 'x' });

    // Every run derives these two files from the request, so there is nothing
    // worth preserving between runs. The cost is real and stated in LIMITS.md
    // §4: a store the user filled themselves is gone. An earlier version did
    // take a backup and got it wrong — it recorded its own fixture as the
    // user's memory, because a memory file may not pre-exist the way
    // config.yaml does, so a backup's existence cannot mean "already taken".
    expect(memoryFile(memoryDir, 'MEMORY.md')).toBe('');
    expect(memoryFile(memoryDir, 'MEMORY.md.eval-backup')).toBeNull();
    expect(memoryFile(memoryDir, 'USER.md.eval-backup')).toBeNull();
  });

  it('creates nothing in a memory store that is already empty', async () => {
    const { run, service, memoryDir } = setup();
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'x' });

    // Pinning an absent file to empty is a no-op: an empty MEMORY.md injects
    // nothing either way, and writing one would only leave litter in the
    // user's home.
    expect(memoryFile(memoryDir, 'MEMORY.md')).toBeNull();
    expect(memoryFile(memoryDir, 'USER.md')).toBeNull();
  });

  it('leaves the memory store untouched when the arm needs no change', async () => {
    const { run, service, memoryDir } = setup();
    run.mockResolvedValue(hermesRun());

    await service.run({ input: 'x', memories: ['support-desk-policy'] });
    const first = statSync(join(memoryDir, 'MEMORY.md')).mtimeMs;
    await service.run({ input: 'x', memories: ['support-desk-policy'] });

    // A suite is dozens of runs on one arm, and Hermes reads this file from
    // another process; rewriting an identical one is only a chance for it to
    // read a torn one.
    expect(statSync(join(memoryDir, 'MEMORY.md')).mtimeMs).toBe(first);
  });

  it('rejects a memory outside the catalogue', async () => {
    const { service } = setup();

    await expect(
      service.run({ input: 'hello', memories: ['the-launch-codes'] }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
