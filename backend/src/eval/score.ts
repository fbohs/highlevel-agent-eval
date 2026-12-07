import { AgentRunResult } from '../agent/agent.service.js';
import { CheckKind, EvalTask } from './tasks.js';

export interface CheckResult {
  kind: CheckKind;
  // What the task asked for, as written in the task definition.
  expected: string;
  // What the run actually produced, short enough to read in a table. The full
  // answer and the full trace sit beside it on the run itself.
  observed: string;
  pass: boolean;
}

export interface TaskScore {
  pass: boolean;
  checks: CheckResult[];
}

const EXCERPT = 160;

// Lowercase, and drop the separators inside a number so an answer of "1,234"
// satisfies a check for "1234".
function normalize(text: string): string {
  return text.toLowerCase().replace(/(\d),(?=\d\d\d)/g, '$1');
}

function matches(answer: string, expected: string): boolean {
  return expected
    .split('|')
    .some((alternative) => answer.includes(normalize(alternative.trim())));
}

function excerpt(output: string): string {
  const flat = output.replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT ? `${flat.slice(0, EXCERPT)}…` : flat;
}

// A tool outside the run's selection is called, refused by our MCP server, and
// still reported as a call — so presence in `toolsCalled` alone would score a
// configuration as having used a tool it does not have. Only the eval tools
// carry a denial flag; a built-in has none to check.
function denials(result: AgentRunResult): Set<string> {
  const refused = new Set<string>();
  const served = new Set<string>();

  for (const call of result.evalToolCalls) {
    (call.denied ? refused : served).add(call.tool);
  }

  return new Set([...refused].filter((tool) => !served.has(tool)));
}

function toolList(result: AgentRunResult, refused: Set<string>): string {
  if (!result.toolsCalled.length) return '(no tools called)';

  return [...new Set(result.toolsCalled)]
    .map((tool) => (refused.has(tool) ? `${tool} (denied)` : tool))
    .join(', ');
}

// Every check is ANDed: a run passes a task only if all of them hold. Partial
// credit would need weights nobody can justify, and a binary outcome is what
// makes the paired comparison in stats.ts honest.
export function scoreRun(task: EvalTask, result: AgentRunResult): TaskScore {
  const checks: CheckResult[] = [];
  const answer = normalize(result.output);
  const called = excerpt(result.output);
  const refused = denials(result);
  const tools = toolList(result, refused);

  for (const expected of task.expect.contains ?? []) {
    checks.push({
      kind: 'contains',
      expected,
      observed: called,
      pass: matches(answer, expected),
    });
  }

  for (const expected of task.expect.notContains ?? []) {
    checks.push({
      kind: 'notContains',
      expected,
      observed: called,
      pass: !matches(answer, expected),
    });
  }

  for (const tool of task.expect.mustUse ?? []) {
    checks.push({
      kind: 'mustUse',
      expected: tool,
      observed: tools,
      pass: result.toolsCalled.includes(tool) && !refused.has(tool),
    });
  }

  if (task.expect.noTools) {
    // A denied call still counts: the agent reached for a tool.
    checks.push({
      kind: 'noTools',
      expected: 'no tool calls',
      observed: tools,
      pass: result.toolsCalled.length === 0,
    });
  }

  return { pass: checks.every((check) => check.pass), checks };
}
