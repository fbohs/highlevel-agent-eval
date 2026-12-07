import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import SuiteView from '../views/SuiteView.vue'
import {
  fetchMemories,
  fetchModels,
  fetchSkills,
  fetchTools,
  type AgentRunResult,
} from '@/api/client'
import {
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
  fetchModels: vi.fn<typeof fetchModels>(() =>
    Promise.resolve([
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
      { id: 'claude-opus-5', label: 'Claude Opus 5' },
    ]),
  ),
  fetchTools: vi.fn<typeof fetchTools>(() =>
    Promise.resolve([
      { id: 'get_order', label: 'Order lookup' },
      { id: 'calculator', label: 'Calculator' },
    ]),
  ),
  fetchSkills: vi.fn<typeof fetchSkills>(() =>
    Promise.resolve([{ id: 'order-ledger-conventions', label: 'Order ledger conventions' }]),
  ),
  fetchMemories: vi.fn<typeof fetchMemories>(() =>
    Promise.resolve([{ id: 'support-desk-policy', label: 'Support desk policy' }]),
  ),
}))

vi.mock('@/api/eval', () => ({
  fetchEvalTasks: vi.fn<typeof fetchEvalTasks>(),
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

// One arm per model, every arm carrying the same context. This is the shape
// the backend builds, and the shape that makes a head-to-head attributable.
const arm = (model: string, label: string): EvalConfig => ({
  id: model,
  label,
  model,
  tools: ['get_order', 'calculator'],
  skills: ['order-ledger-conventions'],
  memories: ['support-desk-policy'],
})

const CONFIGS: EvalConfig[] = [
  arm('claude-haiku-4-5', 'Claude Haiku 4.5'),
  arm('claude-sonnet-5', 'Claude Sonnet 5'),
  arm('claude-opus-5', 'Claude Opus 5'),
]

const result = (overrides: Partial<AgentRunResult> = {}): AgentRunResult => ({
  output: 'Order A100 is shipped.',
  model: 'claude-opus-5',
  toolsSelected: ['get_order', 'calculator'],
  skillsSelected: ['order-ledger-conventions'],
  memoriesSelected: ['support-desk-policy'],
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
  result: result({ model: configId }),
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
    model: configId,
    output: 'I am not sure.',
    toolsCalled: ['web_search'],
  }),
})

const SUITE: Suite = {
  id: 'suite-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  completedAt: null,
  configs: CONFIGS,
  configIds: CONFIGS.map((config) => config.id),
  taskIds: TASKS.map((task) => task.id),
  repeats: 1,
  total: 6,
  runs: [],
}

const FIRST = passed('order-status', 'claude-haiku-4-5')
const LAST = failed('no-tool-knowledge', 'claude-sonnet-5')

const RUNS: SuiteRun[] = [
  FIRST,
  passed('order-status', 'claude-sonnet-5'),
  passed('order-status', 'claude-opus-5'),
  passed('no-tool-knowledge', 'claude-haiku-4-5'),
  LAST,
  passed('no-tool-knowledge', 'claude-opus-5'),
]

const SUMMARY: SuiteSummary = {
  configs: [
    {
      configId: 'claude-haiku-4-5',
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
      configId: 'claude-sonnet-5',
      passed: 1,
      failed: 1,
      errors: 0,
      n: 2,
      passRate: 0.5,
      ci: { low: 0.0946, high: 0.9054 },
      medianLatencyMs: 2100,
      medianCompletionTokens: 51,
    },
    {
      configId: 'claude-opus-5',
      passed: 2,
      failed: 0,
      errors: 0,
      n: 2,
      passRate: 1,
      ci: { low: 0.3424, high: 1 },
      medianLatencyMs: 2050,
      medianCompletionTokens: 18,
    },
  ],
  comparisons: [
    {
      a: 'claude-haiku-4-5',
      b: 'claude-sonnet-5',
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

// Three models, two tools, one skill and one memory.
const ready = (wrapper: ReturnType<typeof mount>) =>
  vi.waitFor(() => expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(7))

const checked = (wrapper: ReturnType<typeof mount>, value: string) =>
  wrapper.get<HTMLInputElement>(`input[value="${value}"]`).element.checked

describe('SuiteView', () => {
  beforeEach(() => {
    vi.mocked(streamSuite).mockReset()
    vi.mocked(fetchEvalTasks).mockResolvedValue(TASKS)
    vi.mocked(fetchSuites).mockResolvedValue([])
    vi.mocked(fetchSuite).mockResolvedValue(completed)
  })

  it('offers one arm per model, all of them enabled', async () => {
    const wrapper = mount(SuiteView)
    await ready(wrapper)

    const labels = wrapper.get('fieldset').findAll('label')

    expect(labels.map((label) => label.text())).toEqual([
      expect.stringContaining('Claude Haiku 4.5'),
      expect.stringContaining('Claude Sonnet 5'),
      expect.stringContaining('Claude Opus 5'),
    ])
    // A comparison of one arm is not a comparison.
    expect(checked(wrapper, 'claude-haiku-4-5')).toBe(true)
    expect(checked(wrapper, 'claude-opus-5')).toBe(true)
  })

  it('starts with every tool on and both context axes off', async () => {
    const wrapper = mount(SuiteView)
    await ready(wrapper)

    // The asymmetry is deliberate and matches a single run: skills rewrite a
    // key in the host's Hermes config, and memory is pinned rather than
    // inherited, so neither is given unasked.
    expect(checked(wrapper, 'get_order')).toBe(true)
    expect(checked(wrapper, 'calculator')).toBe(true)
    expect(checked(wrapper, 'order-ledger-conventions')).toBe(false)
    expect(checked(wrapper, 'support-desk-policy')).toBe(false)
  })

  it('shows how many runs the current selection would cost', async () => {
    const wrapper = mount(SuiteView)
    await ready(wrapper)

    // Three models, two tasks, one repeat. Repeats default to one: the
    // comparison is paired over tasks, so repeating a task cannot sharpen it.
    expect(wrapper.get('button[type="submit"]').text()).toBe('Run 6 runs')

    await wrapper.get('input[value="claude-sonnet-5"]').setValue(false)
    expect(wrapper.get('button[type="submit"]').text()).toBe('Run 4 runs')

    await wrapper.get('input[type="number"]').setValue(3)
    expect(wrapper.get('button[type="submit"]').text()).toBe('Run 12 runs')
  })

  it('sends the models, the shared context and the repeat count', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)

    await wrapper.get('input[value="claude-sonnet-5"]').setValue(false)
    await wrapper.get('input[value="calculator"]').setValue(false)
    await wrapper.get('input[value="support-desk-policy"]').setValue(true)
    await wrapper.get('input[type="number"]').setValue(2)
    await wrapper.get('form').trigger('submit')

    expect(vi.mocked(streamSuite)).toHaveBeenCalledWith(
      {
        models: ['claude-haiku-4-5', 'claude-opus-5'],
        tools: ['get_order'],
        skills: [],
        memories: ['support-desk-policy'],
        repeats: 2,
      },
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it('sends an empty selection rather than omitting it', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)

    // Omission means "every tool" upstream, so unchecking both has to arrive
    // as `[]` or a no-tool suite would silently run with everything.
    await wrapper.get('input[value="get_order"]').setValue(false)
    await wrapper.get('input[value="calculator"]').setValue(false)
    await wrapper.get('form').trigger('submit')

    expect(vi.mocked(streamSuite)).toHaveBeenCalledWith(
      expect.objectContaining({ tools: [], skills: [], memories: [] }),
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it('captions the comparison with the context every arm shared', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.find('.comparison').exists()).toBe(true))

    // Read off the suite, not off the form: the form may have been changed
    // since, and a stale caption would credit a skill that was never in play.
    const context = wrapper.get('.comparison .context').text()
    expect(context).toContain('get_order, calculator')
    expect(context).toContain('order-ledger-conventions')
    expect(context).toContain('support-desk-policy')
  })

  it('shows the whole matrix as soon as the suite starts, before any result', async () => {
    replay({ type: 'suite.started', suite: SUITE })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.find('.matrix').exists()).toBe(true))
    expect(wrapper.findAll('.slot')).toHaveLength(6)
    expect(wrapper.findAll('.slot.pending')).toHaveLength(6)
    expect(wrapper.get('.count').text()).toBe('0 / 6 runs')
  })

  it('fills each cell as its run is scored', async () => {
    replay(
      { type: 'suite.started', suite: SUITE },
      { type: 'run.scored', run: FIRST, completed: 1, total: 6 },
      { type: 'run.scored', run: LAST, completed: 2, total: 6 },
    )

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.findAll('.slot.passed')).toHaveLength(1))
    expect(wrapper.findAll('.slot.failed')).toHaveLength(1)
    expect(wrapper.findAll('.slot.pending')).toHaveLength(4)
    expect(wrapper.get('.count').text()).toBe('2 / 6 runs')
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
    expect(panel).toContain('Claude Haiku 4.5 vs Claude Sonnet 5')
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
    expect(inspector.text()).toContain('Memory given')
  })

  it('shows the tool arguments the MCP server saw for the opened run', async () => {
    replay({ type: 'suite.completed', ...completed })

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.findAll('.slot.passed')).toHaveLength(5))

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
        configs: CONFIGS,
        configIds: CONFIGS.map((config) => config.id),
        taskIds: TASKS.map((task) => task.id),
        repeats: 1,
        total: 6,
        completed: 6,
      },
    ])

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await vi.waitFor(() => expect(wrapper.find('.history select').exists()).toBe(true))

    await wrapper.get('.history select').setValue('suite-1')

    await vi.waitFor(() => expect(wrapper.find('.comparison').exists()).toBe(true))
    expect(vi.mocked(fetchSuite)).toHaveBeenCalledWith('suite-1')
    expect(wrapper.findAll('.slot.passed')).toHaveLength(5)
  })

  // Suites written before the arms became ad hoc carry ids this build cannot
  // resolve. Showing the id is the honest fallback; dropping the column would
  // lose the runs entirely.
  it('still renders a suite recorded without its arms', async () => {
    const legacy: Suite = {
      ...completed.suite,
      configs: undefined,
      configIds: ['haiku-both-tools', 'claude-sonnet-5', 'claude-opus-5'],
    }
    vi.mocked(fetchSuite).mockResolvedValue({ suite: legacy, summary: SUMMARY })
    vi.mocked(fetchSuites).mockResolvedValue([
      {
        id: 'suite-1',
        createdAt: '2026-01-01T00:00:00.000Z',
        completedAt: '2026-01-01T00:08:00.000Z',
        configIds: legacy.configIds,
        taskIds: TASKS.map((task) => task.id),
        repeats: 1,
        total: 6,
        completed: 6,
      },
    ])

    const wrapper = mount(SuiteView)
    await ready(wrapper)
    await vi.waitFor(() => expect(wrapper.find('.history select').exists()).toBe(true))
    await wrapper.get('.history select').setValue('suite-1')

    await vi.waitFor(() => expect(wrapper.find('.matrix').exists()).toBe(true))
    expect(wrapper.get('.matrix thead').text()).toContain('haiku-both-tools')
  })

  it('surfaces a failure to load the catalogues', async () => {
    vi.mocked(fetchEvalTasks).mockRejectedValue(new Error('Could not reach the API.'))

    const wrapper = mount(SuiteView)

    await vi.waitFor(() => expect(wrapper.find('.error').exists()).toBe(true))
    expect(wrapper.get('.error').text()).toBe('Could not reach the API.')
    expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
  })
})
