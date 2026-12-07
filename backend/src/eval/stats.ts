import { Suite, SuiteRun } from './suite.js';

export interface Interval {
  low: number;
  high: number;
}

export interface ConfigStats {
  configId: string;
  passed: number;
  failed: number;
  errors: number;
  // Scorable runs — `passed + failed`. Errors are excluded.
  n: number;
  passRate: number | null;
  // 95% Wilson score interval on the pass rate.
  ci: Interval | null;
  // Descriptive only. Latency is wall clock on a shared harness, and prompt
  // tokens are not comparable across models at all, so neither is tested.
  medianLatencyMs: number | null;
  medianCompletionTokens: number | null;
}

export interface Comparison {
  a: string;
  b: string;
  wins: number;
  losses: number;
  ties: number;
  // Two-sided exact p from a sign test over the tasks where the two differed.
  pValue: number | null;
  // The smallest p this comparison could have produced — 2^(1-m) for m
  // differing tasks. Above 0.05 the design cannot resolve a winner at all,
  // however lopsided the result looks.
  floorP: number | null;
  verdict: 'a' | 'b' | 'inconclusive';
  note: string;
}

export interface SuiteSummary {
  configs: ConfigStats[];
  comparisons: Comparison[];
}

const Z = 1.959_963_984_540_054;
const ALPHA = 0.05;

export function wilson(passed: number, n: number): Interval | null {
  if (n <= 0) return null;

  const denominator = n + Z * Z;
  const center = (passed + (Z * Z) / 2) / denominator;
  const half =
    (Z / denominator) * Math.sqrt((passed * (n - passed)) / n + (Z * Z) / 4);

  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

// P(X >= k) for X ~ Binomial(m, 0.5). Exact: m is the task count, so the
// coefficients stay well inside integer precision.
function upperTail(m: number, k: number): number {
  let sum = 0;
  let coefficient = 1;

  for (let i = 0; i <= m; i += 1) {
    if (i >= k) sum += coefficient;
    coefficient = Math.round((coefficient * (m - i)) / (i + 1));
  }

  return sum / 2 ** m;
}

// Two-sided exact sign test. The design is paired — every configuration runs
// the same tasks — so the tasks where they agreed carry no information and are
// dropped. Treating the individual runs as independent trials instead would
// overstate confidence: tasks differ in difficulty, and repeats of one task are
// correlated.
export function signTest(wins: number, losses: number): number | null {
  const m = wins + losses;
  if (m === 0) return null;

  return Math.min(1, 2 * upperTail(m, Math.max(wins, losses)));
}

function median(values: number[]): number | null {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Null when the configuration has no scorable run for the task, which counts as
// a tie rather than a loss: an unscorable run is not evidence either way.
function passRate(runs: SuiteRun[]): number | null {
  const scorable = runs.filter((run) => run.status !== 'error');
  if (!scorable.length) return null;

  return (
    scorable.filter((run) => run.status === 'passed').length / scorable.length
  );
}

function statsFor(configId: string, runs: SuiteRun[]): ConfigStats {
  const mine = runs.filter((run) => run.configId === configId);
  const passed = mine.filter((run) => run.status === 'passed').length;
  const failed = mine.filter((run) => run.status === 'failed').length;
  const errors = mine.filter((run) => run.status === 'error').length;
  const n = passed + failed;
  const results = mine.flatMap((run) => (run.result ? [run.result] : []));

  return {
    configId,
    passed,
    failed,
    errors,
    n,
    passRate: n ? passed / n : null,
    ci: wilson(passed, n),
    medianLatencyMs: median(results.map((result) => result.latencyMs)),
    medianCompletionTokens: median(
      results.flatMap((result) =>
        result.usage ? [result.usage.completionTokens] : [],
      ),
    ),
  };
}

function compare(
  a: string,
  b: string,
  taskIds: readonly string[],
  runs: SuiteRun[],
): Comparison {
  let wins = 0;
  let losses = 0;
  let ties = 0;

  for (const taskId of taskIds) {
    const forTask = runs.filter((run) => run.taskId === taskId);
    const rateA = passRate(forTask.filter((run) => run.configId === a));
    const rateB = passRate(forTask.filter((run) => run.configId === b));

    if (rateA === null || rateB === null || rateA === rateB) ties += 1;
    else if (rateA > rateB) wins += 1;
    else losses += 1;
  }

  const pValue = signTest(wins, losses);
  const floorP = pValue === null ? null : 2 ** (1 - (wins + losses));
  const decided = pValue !== null && pValue < ALPHA;

  return {
    a,
    b,
    wins,
    losses,
    ties,
    pValue,
    floorP,
    verdict: decided ? (wins > losses ? 'a' : 'b') : 'inconclusive',
    note: note(wins, losses, pValue, floorP),
  };
}

function note(
  wins: number,
  losses: number,
  pValue: number | null,
  floorP: number | null,
): string {
  if (pValue === null || floorP === null) {
    return 'The two configurations scored identically on every task, so there is nothing to test.';
  }

  if (pValue < ALPHA) {
    return `${wins + losses} tasks separated them, ${Math.max(wins, losses)} in one direction. A split this lopsided happens by chance with probability ${pValue.toFixed(3)}.`;
  }

  if (floorP >= ALPHA) {
    return `Only ${wins + losses} tasks separated them. Even a clean sweep of that many could not beat p = ${floorP.toFixed(3)}, so this suite cannot resolve a winner — add tasks rather than repeats.`;
  }

  return `${wins} wins to ${losses} over ${wins + losses} differing tasks gives p = ${pValue.toFixed(3)}, which does not clear ${ALPHA}.`;
}

export function summarise(suite: Suite): SuiteSummary {
  const comparisons: Comparison[] = [];

  for (const [index, a] of suite.configIds.entries()) {
    for (const b of suite.configIds.slice(index + 1)) {
      comparisons.push(compare(a, b, suite.taskIds, suite.runs));
    }
  }

  return {
    configs: suite.configIds.map((id) => statsFor(id, suite.runs)),
    comparisons,
  };
}
