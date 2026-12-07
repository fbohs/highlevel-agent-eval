import { AgentRunResult } from '../agent/agent.service.js';
import { EvalConfig } from './configs.js';
import { CheckResult } from './score.js';

// `error` is not `failed`: an unscorable run (a bridged run, a timeout, an
// upstream fault) is evidence about the harness, not about the configuration,
// so it is shown but kept out of every denominator.
export type RunStatus = 'passed' | 'failed' | 'error';

export interface SuiteRun {
  configId: string;
  taskId: string;
  // 1-based, so a repeated task's runs stay distinguishable in the UI.
  rep: number;
  status: RunStatus;
  checks: CheckResult[];
  error: { statusCode: number; message: string } | null;
  // The whole run, so a cell in the matrix can be inspected without another
  // request: output, trace, tool arguments, usage, Hermes run id.
  result: AgentRunResult | null;
}

export interface Suite {
  id: string;
  createdAt: string;
  completedAt: string | null;
  // The arms in full, because they are built per request rather than picked
  // from a catalogue: without them a stored suite could not say what it ran.
  // Absent on suites written before the arms became ad hoc, so a reader has to
  // fall back to `configIds`.
  configs?: EvalConfig[];
  configIds: string[];
  taskIds: string[];
  repeats: number;
  // Runs planned. Fewer in `runs` means the suite was abandoned part way.
  total: number;
  runs: SuiteRun[];
}

export interface SuiteIndexEntry {
  id: string;
  createdAt: string;
  completedAt: string | null;
  configs?: EvalConfig[];
  configIds: string[];
  taskIds: string[];
  repeats: number;
  total: number;
  completed: number;
}

export function toIndexEntry(suite: Suite): SuiteIndexEntry {
  const { runs, ...rest } = suite;
  return { ...rest, completed: runs.length };
}
