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
// overall: six of these need the calculator, and six need the skill, so
// dropping either is a difference the suite can actually resolve rather than
// only hint at. Two skill tasks would have had a floor of p = 0.5.
//
// Fixtures live in eval-tools-mcp/server.mjs: A100 shipped 49.50, A200 pending
// 120, A300 cancelled 15. The ledger and refund conventions the last six tasks
// turn on live in eval-skills/order-ledger-conventions/SKILL.md.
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
  // The six skills tasks. Every answer below depends on a convention stated
  // only in the fixture skill — the reference layout and status letters, the
  // 6.40 restocking fee, the 10% retained handling share. None of it is
  // derivable from an order record, so a configuration without the skill
  // cannot reason its way to a pass: that is what makes the axis measure the
  // skill rather than the model.
  {
    id: 'ledger-ref-shipped',
    label: 'Ledger reference, shipped',
    input: 'What is the ledger reference for order A100?',
    expect: { contains: ['HL-S-100-4950'], mustUse: ['get_order'] },
  },
  {
    id: 'ledger-ref-pending',
    label: 'Ledger reference, pending',
    input: 'Give me the ledger reference for order A200.',
    expect: { contains: ['HL-P-200-12000'], mustUse: ['get_order'] },
  },
  {
    id: 'ledger-ref-cancelled',
    label: 'Ledger reference, cancelled',
    input: 'What ledger reference does order A300 have?',
    expect: { contains: ['HL-X-300-1500'], mustUse: ['get_order'] },
  },
  {
    id: 'refund-shipped',
    label: 'Refund on a shipped order',
    // 49.50 - 6.40 = 43.10, then x0.9. A configuration without the skill
    // answers the order total, which no `contains` alternative accepts. There
    // is deliberately no `notContains` on the total: a correct answer may well
    // show its working.
    input: 'How much do we refund on order A100?',
    expect: { contains: ['38.79'], mustUse: ['get_order', 'calculator'] },
  },
  {
    id: 'refund-pending',
    label: 'Refund on a pending order',
    input: 'How much do we refund on order A200?',
    expect: { contains: ['102.24'], mustUse: ['get_order', 'calculator'] },
  },
  {
    id: 'refund-combined',
    label: 'Combined refund on two orders',
    input: 'What is the combined refund on orders A100 and A200 together?',
    expect: { contains: ['141.03'], mustUse: ['get_order', 'calculator'] },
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
