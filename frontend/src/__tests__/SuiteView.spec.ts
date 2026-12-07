import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import SuiteView from '../views/SuiteView.vue'
import { fetchSkills, type AgentRunResult } from '@/api/client'
import {
  fetchEvalConfigs,
  fetchEvalTasks,
  fetchSuite,
  fetchSuites,
  streamSuite,
  type EvalConfig,
  type EvalTask,
  type ScoredSuite,
  type Suite,
  type SuiteRun,
  type SuiteStreamEvent,
  type SuiteSummary,
} from '@/api/eval'

vi.mock('@/api/client', () => ({
  fetchSkills: vi.fn<typeof fetchSkills>(() =>
    Promise.resolve([{ id: 'order-ledger-conventions', label: 'Order ledger conventions' }]),
  ),
}))

vi.mock('@/api/eval', () => ({
  fetchEvalTasks: vi.fn<typeof fetchEvalTasks>(),
  fetchEvalConfigs: vi.fn<typeof fetchEvalConfigs>(),
  fetchSuites: vi.fn<typeof fetchSuites>(),
  fetchSuite: vi.fn<typeof fetchSuite>(),
  streamSuite: vi.fn<typeof streamSuite>(),
}))

const TASKS: EvalTask[] = [
  {
    id: 'order-status',
    label: 'Look up a status',
    input: 'What is the status of order A100?',
    expect: { contains: ['shipped'], mustUse: ['get_order'] },
  },
  {
    id: 'no-tool-knowledge',
    label: 'Answer without a tool',
    input: 'What is the capital of France?',
    expect: { contains: ['paris'], noTools: true },
  },
]

const CONFIGS: EvalConfig[] = [
  {
    id: 'opus-both-tools',
    label: 'Opus 5 · both tools',
    model: 'claude-opus-5',
    tools: ['get_order', 'calculator'],
    skills: [],
  },
  {
    id: 'haiku-both-tools-skills',
    label: 'Haiku 4.5 · both tools · skills',
    model: 'claude-haiku-4-5',
    tools: ['get_order', 'calculator'],
    skills: ['order-ledger-conventions'],
  },
]

const result = (overrides: Partial<AgentRunResult> = {}): AgentRunResult => ({
  output: 'Order A100 is shipped.',
  model: 'claude-opus-5',
  toolsSelected: ['get_order', 'calculator'],
  skillsSelected: [],
  toolsCalled: ['get_order'],
  toolEvents: [{ tool: 'get_order', builtIn: false, durationMs: 12, isError: false }],
  evalToolCalls: [
    {
      tool: 'get_order',
      args: { order_id: 'A100' },
      result: '{"status":"shipped","total":49.5}',
      isError: false,
      denied: false,
      durationMs: 1,
    },
  ],
  runId: 'run-1',
  hermesRunId: 'run_abc123',
  createdAt: '2026-01-01T00:00:00.000Z',
  latencyMs: 4213,
  usage: { promptTokens: 15000, completionTokens: 42 },
  ...overrides,
})

const skillsOf = (configId: string) =>
  CONFIGS.find((config) => config.id === configId)?.skills ?? []

const passed = (taskId: string, configId: string): SuiteRun => ({
  configId,
  taskId,
  rep: 1,
  status: 'passed',
  checks: [
    { kind: 'contains', expected: 'shipped', observed: 'Order A100 is shipped.', pass: true },
    { kind: 'mustUse', expected: 'get_order', observed: 'get_order', pass: true },
  ],
  error: null,
  result: result({ skillsSelected: [...skillsOf(configId)] }),
})

const failed = (taskId: string, configId: string): SuiteRun => ({
  configId,
  taskId,
  rep: 1,
  status: 'failed',
  checks: [
    { kind: 'contains', expected: 'paris', observed: 'I am not sure.', pass: false },
    { kind: 'noTools', expected: 'no tool calls', observed: 'web_search', pass: false },
  ],
  error: null,
  result: result({
    output: 'I am not sure.',
    toolsCalled: ['web_search'],
    skillsSelected: [...skillsOf(configId)],
  }),
})

const SUITE: Suite = {
  id: 'suite-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  completedAt: null,
  configIds: CONFIGS.map((config) => config.id),
  taskIds: TASKS.map((task) => task.id),
  repeats: 1,
  total: 4,
  runs: [],
}

const FIRST = passed('order-status', 'opus-both-tools')
const LAST = failed('no-tool-knowledge', 'haiku-both-tools-skills')

const RUNS: SuiteRun[] = [
  FIRST,
  passed('order-status', 'haiku-both-tools-skills'),
  passed('no-tool-knowledge', 'opus-both-tools'),
  LAST,
]

const SUMMARY: SuiteSummary = {
  configs: [
    {
      configId: 'opus-both-tools',
      passed: 2,
      failed: 0,
      errors: 0,
      n: 2,
      passRate: 1,
      ci: { low: 0.3424, high: 1 },
      medianLatencyMs: 4213,
      medianCompletionTokens: 42,
    },
    {
      configId: 'haiku-both-tools-skills',
      passed: 1,
      failed: 1,
      errors: 0,
      n: 2,
      passRate: 0.5,
      ci: { low: 0.0946, high: 0.9054 },
      medianLatencyMs: 2100,
      medianCompletionTokens: 51,
    },
  ],
  comparisons: [
    {
      a: 'opus-both-tools',
      b: 'haiku-both-tools-skills',
      wins: 1,
      losses: 0,
      ties: 1,
      pValue: 1,
      floorP: 1,
      verdict: 'inconclusive',
      note: 'Only 1 tasks separated them.',
    },
  ],
}

const completed: ScoredSuite = {
  suite: { ...SUITE, completedAt: '2026-01-01T00:08:00.000Z', runs: RUNS },
  summary: SUMMARY,
}

// Replays frames through the component's handler the way the real stream would.
const replay = (...events: SuiteStreamEvent[]) =>
  vi.mocked(streamSuite).mockImplementation(async (_request, onEvent) => {
    for (const event of events) {
      onEvent(event)
      await Promise.resolve()
    }
  })

// Two configurations and one skill.
const ready = (wrapper: ReturnType<typeof mount>) =>
  vi.waitFor(() => expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(3))

describe('SuiteView', () => {
  beforeEach(() => {
    vi.mocked(streamSuite).mockReset()
    vi.mocked(fetchEvalTasks).mockResolvedValue(TASKS)
    vi.mocked(fetchEvalConfigs).mockResolvedValue(CONFIGS)
    vi.mocked(fetchSuites).mockResolvedValue([])
    vi.mocked(fetchSuite).mockResolvedValue(completed)
  })

  it('offers every configuration the backend advertises, all enabled', async () => {
    const wrapper = mount(SuiteView)
    await ready(wrapper)

    const labels = wrapper.findAll('fieldset label').map((label) => label.text())

    expect(labels[0]).toContain('Opus 5 · both tools')
    expect(labels[1]).toContain('Haiku 4.5 · both tools · skills')
    // Paired arms differ in one axis, and which one is not readable off a
    // label, so the picker spells all three out.
    expect(labels[0]).toContain('tools: get_order, calculator · skills: none')
    expect(labels[1]).toContain('skills: order-ledger-conventions')

    for (const box of wrapper.findAll<HTMLInputElement>('input[type="checkbox"]')) {
      expect(box.element.checked).toBe(true)
    }
  })

  it('narrows which skills a skills-on arm exposes', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)

    // Taking the skill out of every arm is how you see what it was worth: the
    // pair becomes identical and the statistics say nothing separated them.
    await wrapper.get('input[value="order-ledger-conventions"]').setValue(false)
    await wrapper.get('form').trigger('submit')

    expect(vi.mocked(streamSuite)).toHaveBeenCalledWith(
      expect.objectContaining({ skills: [] }),
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it('shows how many runs the current selection would cost', async () => {
    const wrapper = mount(SuiteView)
    await ready(wrapper)

    // Two configurations, two tasks, one repeat. Repeats default to one: the
    // comparison is paired over tasks, so repeating a task cannot sharpen it.
    expect(wrapper.get('button[type="submit"]').text()).toBe('Run 4 runs')

    await wrapper.get('input[type="number"]').setValue(3)
    expect(wrapper.get('button[type="submit"]').text()).toBe('Run 12 runs')
  })

  it('sends the selected configurations and repeat count', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)

    await wrapper.get('input[value="haiku-both-tools-skills"]').setValue(false)
    await wrapper.get('input[type="number"]').setValue(2)
    await wrapper.get('form').trigger('submit')

    expect(vi.mocked(streamSuite)).toHaveBeenCalledWith(
      {
        configs: ['opus-both-tools'],
        skills: ['order-ledger-conventions'],
        repeats: 2,
      },
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it('shows the whole matrix as soon as the suite starts, before any result', async () => {
    replay({ type: 'suite.started', suite: SUITE })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.find('.matrix').exists()).toBe(true))
    expect(wrapper.findAll('.slot')).toHaveLength(4)
    expect(wrapper.findAll('.slot.pending')).toHaveLength(4)
    expect(wrapper.get('.count').text()).toBe('0 / 4 runs')
  })

  it('fills each cell as its run is scored', async () => {
    replay(
      { type: 'suite.started', suite: SUITE },
      { type: 'run.scored', run: FIRST, completed: 1, total: 4 },
      { type: 'run.scored', run: LAST, completed: 2, total: 4 },
    )

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.findAll('.slot.passed')).toHaveLength(1))
    expect(wrapper.findAll('.slot.failed')).toHaveLength(1)
    expect(wrapper.findAll('.slot.pending')).toHaveLength(2)
    expect(wrapper.get('.count').text()).toBe('2 / 4 runs')
  })

  it('reports the comparison and its confidence once the suite finishes', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.find('.comparison').exists()).toBe(true))

    const panel = wrapper.get('.comparison').text()
    expect(panel).toContain('100%')
    expect(panel).toContain('34% – 100%')
    expect(panel).toContain('No verdict')
    expect(panel).toContain('Only 1 tasks separated them.')
    // Which arm had skills is the whole point of a paired skills comparison,
    // and the arm labels are not a contract.
    expect(panel).toContain('order-ledger-conventions')
    expect(panel).toContain('off')
  })

  it('opens a failing run and names the check that failed', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.findAll('.slot.failed')).toHaveLength(1))

    await wrapper.get('.slot.failed').trigger('click')

    const inspector = wrapper.get('.inspector')
    expect(inspector.text()).toContain('Answer without a tool')
    expect(inspector.text()).toContain('What is the capital of France?')
    // The check that failed, what it wanted, and what the run actually did.
    expect(inspector.get('tr.failed').text()).toContain('paris')
    expect(inspector.text()).toContain('web_search')
    // And the trace underneath, so "what did it do" is answerable too.
    expect(inspector.find('.trace').exists()).toBe(true)
    expect(inspector.text()).toContain('Skills offered')
  })

  it('shows the tool arguments the MCP server saw for the opened run', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.findAll('.slot.passed')).toHaveLength(3))

    await wrapper.get('.slot.passed').trigger('click')

    expect(wrapper.get('.inspector .payload').text()).toContain('A100')
    expect(wrapper.get('.inspector').text()).toContain('run_abc123')
  })

  it('leaves a pending cell unselectable', async () => {
    replay({ type: 'suite.started', suite: SUITE })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.matrix').exists()).toBe(true))

    await wrapper.get('.slot.pending').trigger('click')

    expect(wrapper.find('.inspector').exists()).toBe(false)
  })

  it('renders a failure frame, which arrives on an otherwise healthy stream', async () => {
    replay({ type: 'suite.failed', statusCode: 502, message: 'Hermes is down.' })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.find('.error').exists()).toBe(true))
    expect(wrapper.get('.error').text()).toBe('Hermes is down.')
  })

  it('stays quiet when the user cancels the suite', async () => {
    vi.mocked(streamSuite).mockImplementation(
      (_request, _onEvent, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')

    await wrapper.get('button[type="button"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.get('button[type="submit"]').text()).toContain('Run'))

    expect(wrapper.find('.error').exists()).toBe(false)
  })

  it('reopens an earlier suite from the history', async () => {
    vi.mocked(fetchSuites).mockResolvedValue([
      {
        id: 'suite-1',
        createdAt: '2026-01-01T00:00:00.000Z',
        completedAt: '2026-01-01T00:08:00.000Z',
        configIds: CONFIGS.map((config) => config.id),
        taskIds: TASKS.map((task) => task.id),
        repeats: 1,
        total: 4,
        completed: 4,
      },
    ])

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await vi.waitFor(() => expect(wrapper.find('.history select').exists()).toBe(true))

    await wrapper.get('.history select').setValue('suite-1')

    await vi.waitFor(() => expect(wrapper.find('.comparison').exists()).toBe(true))
    expect(vi.mocked(fetchSuite)).toHaveBeenCalledWith('suite-1')
    expect(wrapper.findAll('.slot.passed')).toHaveLength(3)
  })

  it('surfaces a failure to load the catalogues', async () => {
    vi.mocked(fetchEvalConfigs).mockRejectedValue(new Error('Could not reach the API.'))

    const wrapper = mount(SuiteView)

    await vi.waitFor(() => expect(wrapper.find('.error').exists()).toBe(true))
    expect(wrapper.get('.error').text()).toBe('Could not reach the API.')
    expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
  })
})
