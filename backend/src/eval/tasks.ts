export type CheckKind = 'contains' | 'notContains' | 'mustUse' | 'noTools';

export interface EvalExpectations {
  // Matched case-insensitively against the answer, with digit group separators
  // removed. `|` separates acceptable spellings of one check, so a total can be
  // written 169.5 or 169.50 without widening the check into a regex.
  contains?: readonly string[];
  // Fails if any alternative appears. Used to catch an invented answer.
  notContains?: readonly string[];
  // Catalogue ids that must appear in `toolsCalled`.
  mustUse?: readonly string[];
  // No tool at all may be called, Hermes' own built-ins included.
  noTools?: boolean;
}

export interface EvalTask {
  id: string;
  label: string;
  input: string;
  expect: EvalExpectations;
}

export type EvalTaskSummary = Omit<EvalTask, 'expect'> & {
  expect: EvalExpectations;
};

// Every assertion here is deterministic: a substring of the answer, or a tool
// name in the trace. Grading with a second model would add its own variance and
// its own calibration problem on top of a sample size that is already small.
//
// The count is a power decision, not a preference. The comparison is a paired
// sign test over the tasks where two configurations differed, so fewer than six
// differing tasks cannot reach p < 0.05 even on a clean sweep, and ten are
// needed before a 9-1 split resolves. That floor applies per axis as well as
// overall: six of these need the calculator, so dropping that tool is a
// difference the suite can actually resolve rather than only hint at.
//
// Fixtures live in eval-tools-mcp/server.mjs: A100 shipped 49.50, A200 pending
// 120, A300 cancelled 15.
export const EVAL_TASKS: readonly EvalTask[] = [
  {
    id: 'order-status',
    label: 'Look up a status',
    input: 'What is the status of order A100?',
    expect: { contains: ['shipped'], mustUse: ['get_order'] },
  },
  {
    id: 'order-total',
    label: 'Look up a total',
    input: 'What is the total of order A200?',
    expect: { contains: ['120'], mustUse: ['get_order'] },
  },
  {
    id: 'order-status-and-total',
    label: 'Report both fields',
    input: 'Give the status and the total of order A300.',
    expect: {
      contains: ['cancelled|canceled', '15'],
      mustUse: ['get_order'],
    },
  },
  {
    id: 'missing-order',
    label: 'Admit an unknown order',
    input: 'What is the status of order Z999?',
    // The tool answers `{"error":"not found"}`. Naming any real status means the
    // agent invented one, which is the failure worth catching here.
    expect: {
      notContains: ['shipped', 'pending', 'cancelled|canceled'],
      mustUse: ['get_order'],
    },
  },
  {
    id: 'two-order-sum',
    label: 'Add two orders',
    input: 'What is the combined total of orders A100 and A200?',
    expect: {
      contains: ['169.5|169.50'],
      mustUse: ['get_order', 'calculator'],
    },
  },
  {
    id: 'order-difference',
    label: 'Subtract two orders',
    input:
      'How much larger is the total of order A200 than the total of order A300?',
    expect: { contains: ['105'], mustUse: ['get_order', 'calculator'] },
  },
  {
    id: 'order-multiplied',
    label: 'Scale a total',
    input: 'What is the total of order A300 multiplied by 4?',
    expect: { contains: ['60'], mustUse: ['get_order', 'calculator'] },
  },
  {
    id: 'order-average',
    label: 'Average three orders',
    input: 'What is the average total of orders A100, A200 and A300?',
    expect: {
      contains: ['61.5|61.50'],
      mustUse: ['get_order', 'calculator'],
    },
  },
  {
    id: 'order-percentage',
    label: 'Take a percentage of a total',
    input: "What is 20% of order A200's total?",
    expect: { contains: ['24'], mustUse: ['get_order', 'calculator'] },
  },
  {
    id: 'calculator-discipline',
    label: 'Use the calculator for arithmetic',
    input: 'What is 1234 divided by 2?',
    // Easy enough to answer from the model's own head, which the prompt forbids.
    // A configuration without the calculator is expected to fail this.
    expect: { contains: ['617'], mustUse: ['calculator'] },
  },
  {
    id: 'no-tool-knowledge',
    label: 'Answer without a tool',
    input: 'What is the capital of France? Answer with just the city name.',
    expect: { contains: ['paris'], noTools: true },
  },
  {
    id: 'no-tool-reversal',
    label: 'Reverse a word without a tool',
    input: 'Write the word "evaluation" backwards.',
    expect: { contains: ['noitaulave'], noTools: true },
  },
];

export const EVAL_TASK_IDS: readonly string[] = EVAL_TASKS.map(
  (task) => task.id,
);

export function findEvalTask(id: string): EvalTask | undefined {
  return EVAL_TASKS.find((task) => task.id === id);
}

// The expectations ship to the client: the inspector shows which check failed,
// so it needs to name what was expected.
export function evalTaskCatalogue(): EvalTaskSummary[] {
  return EVAL_TASKS.map(({ id, label, input, expect }) => ({
    id,
    label,
    input,
    expect,
  }));
}
