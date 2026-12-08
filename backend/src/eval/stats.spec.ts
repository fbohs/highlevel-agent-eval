import { AgentRunResult } from '../agent/agent.service.js';
import { signTest, summarise, wilson } from './stats.js';
import { RunStatus, Suite, SuiteRun } from './suite.js';

// `a|b|c` per task, one letter per configuration: p pass, f fail, e error.
const CODES: Record<string, RunStatus> = {
  p: 'passed',
  f: 'failed',
  e: 'error',
};

function result(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    output: 'ok',
    model: 'claude-opus-5',
    toolsSelected: [],
    skillsSelected: [],
    memoriesSelected: [],
    toolsCalled: [],
    toolEvents: [],
    evalToolCalls: [],
    runId: '00000000-0000-4000-8000-000000000000',
    hermesRunId: 'run_abc',
    createdAt: '2026-01-01T00:00:00.000Z',
    latencyMs: 1000,
    usage: { promptTokens: 15_000, completionTokens: 100 },
    ...overrides,
  };
}

// Each row is one task, each column one configuration, each character one rep.
function suiteOf(configIds: string[], rows: string[]): Suite {
  const runs: SuiteRun[] = [];
  const taskIds = rows.map((_row, index) => `task-${index}`);

  rows.forEach((row, taskIndex) => {
    row.split('|').forEach((cell, configIndex) => {
      cell.split('').forEach((code, rep) => {
        const status = CODES[code];
        runs.push({
          configId: configIds[configIndex],
          taskId: taskIds[taskIndex],
          rep: rep + 1,
          status,
          checks: [],
          error: status === 'error' ? { statusCode: 502, message: 'x' } : null,
          result: status === 'error' ? null : result(),
        });
      });
    });
  });

  return {
    id: '00000000-0000-4000-8000-000000000000',
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:10:00.000Z',
    configIds,
    taskIds,
    repeats: 1,
    total: runs.length,
    runs,
  };
}

describe('wilson', () => {
  it('matches the published interval for a mid sample', () => {
    const interval = wilson(5, 10);

    expect(interval?.low).toBeCloseTo(0.2366, 4);
    expect(interval?.high).toBeCloseTo(0.7634, 4);
  });

  // The interval is the whole point of using Wilson: ten out of ten is not
  // evidence of a perfect configuration.
  it('keeps a wide interval on a perfect score', () => {
    const interval = wilson(10, 10);

    expect(interval?.low).toBeCloseTo(0.7225, 4);
    expect(interval?.high).toBeLessThanOrEqual(1);
  });

  it('stays inside [0, 1] at the extremes', () => {
    expect(wilson(0, 3)?.low).toBeCloseTo(0, 12);
    expect(wilson(3, 3)?.high).toBeLessThanOrEqual(1);
  });

  it('has no interval without a scorable run', () => {
    expect(wilson(0, 0)).toBeNull();
  });
});

describe('signTest', () => {
  it.each([
    [10, 0, 0.001_953_125],
    [9, 1, 0.021_484_375],
    [8, 2, 0.109_375],
    [3, 0, 0.25],
    [1, 0, 1],
  ])('gives the exact two-sided p for %i–%i', (wins, losses, expected) => {
    expect(signTest(wins, losses)).toBeCloseTo(expected, 9);
  });

  it('is symmetric in the direction of the difference', () => {
    expect(signTest(2, 7)).toBe(signTest(7, 2));
  });

  it('never exceeds 1 on an even split', () => {
    expect(signTest(5, 5)).toBe(1);
  });

  it('has no p when nothing separated the two', () => {
    expect(signTest(0, 0)).toBeNull();
  });
});

describe('summarise', () => {
  it('counts a configuration and excludes errors from its denominator', () => {
    const summary = summarise(suiteOf(['a', 'b'], ['ppf|fff', 'pee|fff']));

    expect(summary.configs[0]).toMatchObject({
      configId: 'a',
      passed: 3,
      failed: 1,
      errors: 2,
      n: 4,
      passRate: 0.75,
    });
  });

  it('calls a clean sweep over ten tasks significant', () => {
    const summary = summarise(
      suiteOf(
        ['a', 'b'],
        Array.from({ length: 10 }, () => 'p|f'),
      ),
    );

    expect(summary.comparisons).toHaveLength(1);
    expect(summary.comparisons[0]).toMatchObject({
      a: 'a',
      b: 'b',
      wins: 10,
      losses: 0,
      ties: 0,
      verdict: 'a',
    });
    expect(summary.comparisons[0].pValue).toBeCloseTo(0.001_953_125, 9);
  });

  // The honest result for a small suite: five differing tasks cannot clear 0.05
  // even swept clean, so the verdict has to say so rather than crown a winner.
  // Six is the smallest suite that can resolve anything at all, and only on a
  // sweep.
  it('refuses a verdict the design cannot support', () => {
    const summary = summarise(
      suiteOf(
        ['a', 'b'],
        Array.from({ length: 5 }, () => 'p|f'),
      ),
    );

    expect(summary.comparisons[0]).toMatchObject({
      wins: 5,
      losses: 0,
      verdict: 'inconclusive',
    });
    expect(summary.comparisons[0].floorP).toBeCloseTo(0.062_5, 6);
    expect(summary.comparisons[0].note).toContain('add tasks');
  });

  it('resolves the smallest sweep that the test can support', () => {
    const summary = summarise(
      suiteOf(
        ['a', 'b'],
        Array.from({ length: 6 }, () => 'p|f'),
      ),
    );

    expect(summary.comparisons[0].pValue).toBeCloseTo(0.031_25, 6);
    expect(summary.comparisons[0].verdict).toBe('a');
  });

  it('reports the losing direction when the second configuration wins', () => {
    const summary = summarise(
      suiteOf(
        ['a', 'b'],
        Array.from({ length: 10 }, () => 'f|p'),
      ),
    );

    expect(summary.comparisons[0]).toMatchObject({
      losses: 10,
      wins: 0,
      verdict: 'b',
    });
  });

  it('ties a task where neither configuration has a scorable run', () => {
    const summary = summarise(suiteOf(['a', 'b'], ['e|e', 'p|f']));

    expect(summary.comparisons[0]).toMatchObject({ ties: 1, wins: 1 });
  });

  it('ties a task where only one configuration has a scorable run', () => {
    // An unscorable run is not evidence against the configuration that
    // happened to hit the harness fault.
    const summary = summarise(suiteOf(['a', 'b'], ['p|e']));

    expect(summary.comparisons[0]).toMatchObject({
      ties: 1,
      wins: 0,
      losses: 0,
      pValue: null,
    });
  });

  it('breaks a task on the pass rate across repeats, not on one run', () => {
    const summary = summarise(suiteOf(['a', 'b'], ['ppf|pff']));

    expect(summary.comparisons[0]).toMatchObject({ wins: 1, ties: 0 });
  });

  it('compares every pair of configurations once', () => {
    const summary = summarise(suiteOf(['a', 'b', 'c'], ['p|f|p']));

    expect(
      summary.comparisons.map((comparison) => [comparison.a, comparison.b]),
    ).toEqual([
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'c'],
    ]);
  });

  it('reports medians as descriptive numbers, errors left out', () => {
    const suite = suiteOf(['a'], ['ppe']);
    suite.runs[0].result = result({ latencyMs: 1000 });
    suite.runs[1].result = result({
      latencyMs: 3000,
      usage: { promptTokens: 1, completionTokens: 250 },
    });

    expect(summarise(suite).configs[0]).toMatchObject({
      medianLatencyMs: 2000,
      medianCompletionTokens: 175,
    });
  });

  it('has no rate or interval for a configuration whose every run errored', () => {
    expect(summarise(suiteOf(['a'], ['e', 'e'])).configs[0]).toMatchObject({
      n: 0,
      passRate: null,
      ci: null,
    });
  });
});
