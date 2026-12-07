import { BadGatewayException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AgentRunResult,
  AgentService,
  RunAbortedError,
} from '../agent/agent.service.js';
import { RunAgentDto } from '../agent/dto/run-agent.dto.js';
import { EvalService, SuiteStreamEvent } from './eval.service.js';
import { SuiteStore } from './suite.store.js';
import { findEvalTask } from './tasks.js';

const TASKS = ['order-status', 'no-tool-knowledge'];
const MODELS = ['claude-opus-5', 'claude-haiku-4-5'];

// Keyed on the task input, so the stub answers whatever the suite actually asks.
const ANSWERS: Record<string, { output: string; toolsCalled: string[] }> = {
  [input('order-status')]: {
    output: 'Order A100 is shipped.',
    toolsCalled: ['get_order'],
  },
  [input('no-tool-knowledge')]: { output: 'Paris', toolsCalled: [] },
};

function input(taskId: string): string {
  const task = findEvalTask(taskId);
  if (!task) throw new Error(`no task ${taskId}`);
  return task.input;
}

function result(dto: RunAgentDto): AgentRunResult {
  const answer = ANSWERS[dto.input] ?? { output: 'no idea', toolsCalled: [] };

  return {
    ...answer,
    model: dto.model ?? 'claude-opus-5',
    toolsSelected: dto.tools ?? [],
    skillsSelected: dto.skills ?? [],
    memoriesSelected: dto.memories ?? [],
    toolEvents: [],
    evalToolCalls: [],
    runId: `run-${dto.model}-${dto.input.slice(0, 8)}`,
    hermesRunId: 'run_abc',
    createdAt: '2026-01-01T00:00:00.000Z',
    latencyMs: 1234,
    usage: { promptTokens: 15_000, completionTokens: 40 },
  };
}

function setup() {
  const run = vi.fn<AgentService['run']>((dto) => Promise.resolve(result(dto)));
  const agent = { run } as unknown as AgentService;
  const dir = mkdtempSync(join(tmpdir(), 'eval-suites-'));
  const config = {
    getOrThrow: vi.fn(() => dir),
  } as unknown as ConfigService;
  const store = new SuiteStore(config);

  return { run, store, service: new EvalService(agent, store) };
}

const base = { models: MODELS, tasks: TASKS, repeats: 1 };

describe('EvalService', () => {
  it('runs every configuration against every task, once per repeat', async () => {
    const { run, service } = setup();

    const { suite } = await service.runSuite({ ...base, repeats: 2 });

    expect(suite.total).toBe(8);
    expect(suite.runs).toHaveLength(8);
    expect(run).toHaveBeenCalledTimes(8);
  });

  it('asks the agent for the task input under the configuration', async () => {
    const { run, service } = setup();

    await service.runSuite({
      models: ['claude-opus-5'],
      tasks: ['order-status'],
      tools: ['get_order'],
    });

    expect(run).toHaveBeenCalledWith(
      {
        input: input('order-status'),
        model: 'claude-opus-5',
        tools: ['get_order'],
        skills: [],
        memories: [],
      },
      expect.objectContaining({}),
    );
  });

  // A suite abandoned part way should still hold a complete pass over every
  // task for every configuration, which is what the paired comparison needs.
  it('finishes a whole pass before starting the next repeat', async () => {
    const { service } = setup();

    const { suite } = await service.runSuite({ ...base, repeats: 2 });

    expect(suite.runs.slice(0, 4).map((suiteRun) => suiteRun.rep)).toEqual([
      1, 1, 1, 1,
    ]);
    expect(
      new Set(suite.runs.slice(0, 4).map((suiteRun) => suiteRun.taskId)),
    ).toEqual(new Set(TASKS));
  });

  it('scores each run against its own task', async () => {
    const { run, service } = setup();
    run.mockImplementation((dto) =>
      Promise.resolve(
        dto.model === 'claude-haiku-4-5'
          ? { ...result(dto), output: 'no idea', toolsCalled: [] }
          : result(dto),
      ),
    );

    const { suite, summary } = await service.runSuite(base);

    expect(
      suite.runs
        .filter((suiteRun) => suiteRun.configId === 'claude-opus-5')
        .map((suiteRun) => suiteRun.status),
    ).toEqual(['passed', 'passed']);
    expect(summary.configs[0]).toMatchObject({ passed: 2, n: 2 });
    expect(summary.configs[1]).toMatchObject({ failed: 2, passRate: 0 });
  });

  it('keeps the checks and the whole run, so a cell can be inspected', async () => {
    const { service } = setup();

    const { suite } = await service.runSuite({
      models: ['claude-opus-5'],
      tasks: ['order-status'],
      repeats: 1,
    });

    expect(suite.runs[0].checks).toEqual([
      {
        kind: 'contains',
        expected: 'shipped',
        observed: 'Order A100 is shipped.',
        pass: true,
      },
      {
        kind: 'mustUse',
        expected: 'get_order',
        observed: 'get_order',
        pass: true,
      },
    ]);
    expect(suite.runs[0].result?.output).toBe('Order A100 is shipped.');
  });

  // A bridged run or a timeout says something about the harness, not about the
  // configuration, so it must not land in a pass rate.
  it('records an upstream failure as an error and carries on', async () => {
    const { run, service } = setup();
    let first = true;
    run.mockImplementation((dto) => {
      if (first) {
        first = false;
        return Promise.reject(
          new BadGatewayException({ message: 'bridged run' }),
        );
      }
      return Promise.resolve(result(dto));
    });

    const { suite, summary } = await service.runSuite(base);

    expect(suite.runs).toHaveLength(4);
    expect(suite.runs[0]).toMatchObject({
      status: 'error',
      error: { statusCode: 502, message: 'bridged run' },
      result: null,
      checks: [],
    });
    expect(summary.configs[0]).toMatchObject({ errors: 1, n: 1 });
  });

  it('reports the suite, each scored run and the summary as it goes', async () => {
    const { service } = setup();
    const seen: SuiteStreamEvent[] = [];

    await service.runSuite(
      { models: ['claude-opus-5'], tasks: ['order-status'], repeats: 2 },
      { onEvent: (event) => seen.push(event) },
    );

    expect(seen.map((event) => event.type)).toEqual([
      'suite.started',
      'run.scored',
      'run.scored',
      'suite.completed',
    ]);
    expect(seen[1]).toMatchObject({ completed: 1, total: 2 });
    expect(seen[2]).toMatchObject({ completed: 2, total: 2 });
  });

  it('announces the suite before the first run, so a long suite is visible', async () => {
    const { run, service } = setup();
    const seen: string[] = [];

    await service.runSuite(base, {
      onEvent: (event) => {
        seen.push(event.type);
        if (event.type === 'suite.started') expect(run).not.toHaveBeenCalled();
      },
    });

    expect(seen[0]).toBe('suite.started');
  });

  it('persists the suite so it can be reopened and re-summarised', async () => {
    const { service } = setup();

    const { suite } = await service.runSuite(base);
    const reopened = service.load(suite.id);

    expect(reopened?.suite.runs).toHaveLength(4);
    expect(reopened?.summary.comparisons).toHaveLength(1);
    expect(service.list()[0]).toMatchObject({
      id: suite.id,
      total: 4,
      completed: 4,
    });
  });

  it('saves after every run, so an abandoned suite keeps what it finished', async () => {
    const { run, store, service } = setup();
    const gone = new AbortController();
    let completed = 0;

    run.mockImplementation((dto) => {
      completed += 1;
      if (completed === 2) gone.abort();
      return Promise.resolve(result(dto));
    });

    const { suite } = await service.runSuite(
      { ...base, repeats: 2 },
      { signal: gone.signal },
    );

    expect(suite.runs).toHaveLength(2);
    expect(suite.total).toBe(8);
    expect(store.load(suite.id)?.runs).toHaveLength(2);
  });

  it('stops when a queued run reports the caller left', async () => {
    const { run, service } = setup();
    run.mockRejectedValue(new RunAbortedError('the caller disconnected'));

    const { suite } = await service.runSuite(base);

    expect(suite.runs).toHaveLength(0);
    expect(suite.completedAt).not.toBeNull();
  });

  it('defaults to every configuration and task at one repeat', async () => {
    const { service } = setup();

    const { suite } = await service.runSuite({});

    // One repeat, not three: the comparison is paired over tasks, so repeating
    // a task multiplies what a suite costs without moving the p-value floor.
    expect(suite.repeats).toBe(1);
    expect(suite.configIds).toHaveLength(3);
    expect(suite.taskIds).toHaveLength(24);
    expect(suite.total).toBe(72);
  });

  // The arms are built per request rather than picked from a catalogue, so
  // without this a reopened suite could not say what it ran.
  it('records the arms it built in the suite file', async () => {
    const { service } = setup();

    const { suite } = await service.runSuite({
      models: ['claude-haiku-4-5'],
      tasks: ['order-status'],
      tools: ['get_order'],
      skills: ['order-ledger-conventions'],
      memories: ['support-desk-policy'],
    });

    expect(service.load(suite.id)?.suite.configs).toEqual([
      {
        id: 'claude-haiku-4-5',
        label: 'Claude Haiku 4.5',
        model: 'claude-haiku-4-5',
        tools: ['get_order'],
        skills: ['order-ledger-conventions'],
        memories: ['support-desk-policy'],
      },
    ]);
  });

  it('gives every arm the suite\'s skill and memory selection', async () => {
    const { service } = setup();

    const { suite } = await service.runSuite({
      models: MODELS,
      tasks: ['order-status'],
      skills: ['order-ledger-conventions'],
      memories: ['support-desk-policy'],
      repeats: 1,
    });

    // The arms differ in the model and nothing else, so the run record has to
    // carry both context axes or a reopened suite could not show what each arm
    // was actually given.
    for (const run of suite.runs) {
      expect(run.result?.skillsSelected).toEqual(['order-ledger-conventions']);
      expect(run.result?.memoriesSelected).toEqual(['support-desk-policy']);
    }
  });

  it('pins every arm to no memory when none is named', async () => {
    const { run, service } = setup();

    await service.runSuite({
      models: ['claude-haiku-4-5'],
      tasks: ['order-status'],
    });

    // Omission is not "leave it alone": Hermes injects MEMORY.md whatever the
    // toolset says, so an unasked-for suite must still pin the store empty.
    expect(run.mock.calls[0][0].memories).toEqual([]);
    expect(run.mock.calls[0][0].skills).toEqual([]);
  });

  it('defaults to every tool when none is named', async () => {
    const { run, service } = setup();

    await service.runSuite({
      models: ['claude-haiku-4-5'],
      tasks: ['order-status'],
    });

    expect(run.mock.calls[0][0].tools).toEqual(['get_order', 'calculator']);
  });

  it('rejects an unknown model with 400', async () => {
    const { run, service } = setup();

    await expect(
      service.runSuite({ models: ['gpt-5-yolo'] }),
    ).rejects.toMatchObject({ status: 400 });
    expect(run).not.toHaveBeenCalled();
  });

  it('rejects an unknown task with 400', async () => {
    const { service } = setup();

    await expect(
      service.runSuite({ tasks: ['no-such-task'] }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('has nothing to load for an id that is not a suite', () => {
    const { service } = setup();

    expect(service.load('00000000-0000-4000-8000-00000000ffff')).toBeNull();
    expect(service.load('../../etc/passwd')).toBeNull();
  });
});
