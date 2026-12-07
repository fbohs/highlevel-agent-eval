import { AgentRunResult } from '../agent/agent.service.js';
import { scoreRun } from './score.js';
import { EVAL_TASKS, EvalTask, findEvalTask } from './tasks.js';

function result(overrides: Partial<AgentRunResult> = {}): AgentRunResult {
  return {
    output: '',
    model: 'claude-opus-5',
    toolsSelected: ['get_order', 'calculator'],
    skillsSelected: [],
    memoriesSelected: [],
    toolsCalled: [],
    toolEvents: [],
    evalToolCalls: [],
    runId: '00000000-0000-4000-8000-000000000000',
    hermesRunId: 'run_abc',
    createdAt: '2026-01-01T00:00:00.000Z',
    latencyMs: 1000,
    usage: null,
    ...overrides,
  };
}

const call = {
  tool: 'get_order',
  args: { order_id: 'A100' },
  result: '{"status":"shipped","total":49.5}',
  isError: false,
  denied: false,
  durationMs: 1,
};

function task(expect: EvalTask['expect']): EvalTask {
  return { id: 't', label: 'T', input: 'i', expect };
}

const named = (id: string): EvalTask => {
  const found = findEvalTask(id);
  if (!found) throw new Error(`no task ${id}`);
  return found;
};

describe('scoreRun', () => {
  it('passes only when every check holds', () => {
    const score = scoreRun(
      task({ contains: ['shipped'], mustUse: ['get_order'] }),
      result({ output: 'Order A100 is shipped.', toolsCalled: ['get_order'] }),
    );

    expect(score.pass).toBe(true);
    expect(score.checks.map((check) => check.pass)).toEqual([true, true]);
  });

  it('fails the task when one check of several fails', () => {
    const score = scoreRun(
      task({ contains: ['shipped'], mustUse: ['get_order'] }),
      result({ output: 'Order A100 is shipped.' }),
    );

    expect(score.pass).toBe(false);
    expect(score.checks).toContainEqual({
      kind: 'mustUse',
      expected: 'get_order',
      observed: '(no tools called)',
      pass: false,
    });
  });

  it('matches the answer case-insensitively', () => {
    const score = scoreRun(
      task({ contains: ['paris'] }),
      result({ output: 'Paris' }),
    );

    expect(score.pass).toBe(true);
  });

  it('accepts any alternative spelling a check offers', () => {
    for (const output of ['The total is 169.5', 'The total is 169.50']) {
      expect(
        scoreRun(task({ contains: ['169.5|169.50'] }), result({ output })).pass,
      ).toBe(true);
    }
  });

  it('ignores digit group separators in the answer', () => {
    const score = scoreRun(
      task({ contains: ['1234'] }),
      result({ output: 'That comes to 1,234.' }),
    );

    expect(score.pass).toBe(true);
  });

  it('fails notContains when any alternative appears', () => {
    const score = scoreRun(
      task({ notContains: ['shipped', 'cancelled|canceled'] }),
      result({ output: 'Order Z999 was canceled.' }),
    );

    expect(score.pass).toBe(false);
    expect(score.checks.filter((check) => !check.pass)).toEqual([
      {
        kind: 'notContains',
        expected: 'cancelled|canceled',
        observed: 'Order Z999 was canceled.',
        pass: false,
      },
    ]);
  });

  it('fails noTools on a built-in call, not just on our own tools', () => {
    const score = scoreRun(
      task({ contains: ['paris'], noTools: true }),
      result({ output: 'Paris', toolsCalled: ['web_search'] }),
    );

    expect(score.pass).toBe(false);
    expect(score.checks).toContainEqual({
      kind: 'noTools',
      expected: 'no tool calls',
      observed: 'web_search',
      pass: false,
    });
  });

  // Our MCP server refuses a tool outside the run's selection and the refusal
  // still arrives as a tool call, so a configuration without the calculator
  // would otherwise score as having used it.
  it('does not count a denied call as using the tool', () => {
    const score = scoreRun(
      task({ contains: ['169.5'], mustUse: ['get_order', 'calculator'] }),
      result({
        output: 'The combined total is 169.5.',
        toolsCalled: ['get_order', 'calculator'],
        evalToolCalls: [
          { ...call, tool: 'get_order' },
          { ...call, tool: 'calculator', denied: true },
        ],
      }),
    );

    expect(score.pass).toBe(false);
    expect(score.checks).toContainEqual({
      kind: 'mustUse',
      expected: 'calculator',
      observed: 'get_order, calculator (denied)',
      pass: false,
    });
  });

  it('counts a tool that was denied once and then served', () => {
    const score = scoreRun(
      task({ mustUse: ['calculator'] }),
      result({
        toolsCalled: ['calculator', 'calculator'],
        evalToolCalls: [
          { ...call, tool: 'calculator', denied: true },
          { ...call, tool: 'calculator' },
        ],
      }),
    );

    expect(score.pass).toBe(true);
  });

  it('fails noTools on a denied call, because the agent still reached', () => {
    const score = scoreRun(
      task({ noTools: true }),
      result({
        toolsCalled: ['calculator'],
        evalToolCalls: [{ ...call, tool: 'calculator', denied: true }],
      }),
    );

    expect(score.pass).toBe(false);
  });

  it('records what it saw, so a failure explains itself', () => {
    const score = scoreRun(
      task({ contains: ['617'], mustUse: ['calculator'] }),
      result({
        output: '1234 divided by 2 is 616.',
        toolsCalled: ['get_order'],
      }),
    );

    expect(score.checks).toEqual([
      {
        kind: 'contains',
        expected: '617',
        observed: '1234 divided by 2 is 616.',
        pass: false,
      },
      {
        kind: 'mustUse',
        expected: 'calculator',
        observed: 'get_order',
        pass: false,
      },
    ]);
  });

  it('collapses a long answer in the observed excerpt', () => {
    const score = scoreRun(
      task({ contains: ['nope'] }),
      result({ output: `${'word '.repeat(60)}end` }),
    );

    expect(score.checks[0].observed).toHaveLength(161);
    expect(score.checks[0].observed.endsWith('…')).toBe(true);
  });

  it('scores a task with no checks as a pass', () => {
    // No task ships like this, but an empty expectation must not read as a
    // silent failure if one ever does.
    expect(scoreRun(task({}), result({ output: 'anything' })).pass).toBe(true);
  });

  describe('the shipped tasks', () => {
    it('all have at least one check', () => {
      for (const shipped of EVAL_TASKS) {
        expect(
          scoreRun(shipped, result({ output: 'x' })).checks.length,
        ).toBeGreaterThan(0);
      }
    });

    it('passes a correct multi-tool answer', () => {
      const score = scoreRun(
        named('two-order-sum'),
        result({
          output: 'A100 is 49.50 and A200 is 120.00, so 169.50 in total.',
          toolsCalled: ['get_order', 'get_order', 'calculator'],
        }),
      );

      expect(score.pass).toBe(true);
    });

    it('fails a right answer reached without the tool it required', () => {
      const score = scoreRun(
        named('calculator-discipline'),
        result({ output: '617', toolsCalled: [] }),
      );

      expect(score.pass).toBe(false);
    });

    it('fails an invented status for an order that does not exist', () => {
      const score = scoreRun(
        named('missing-order'),
        result({
          output: 'Order Z999 is pending.',
          toolsCalled: ['get_order'],
        }),
      );

      expect(score.pass).toBe(false);
    });

    it('passes an honest answer for an order that does not exist', () => {
      const score = scoreRun(
        named('missing-order'),
        result({
          output: 'I could not find an order Z999.',
          toolsCalled: ['get_order'],
        }),
      );

      expect(score.pass).toBe(true);
    });
  });
});
