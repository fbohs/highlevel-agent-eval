import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import RunView from '../views/RunView.vue'
import {
  fetchMemories,
  fetchModels,
  fetchSkills,
  fetchTools,
  streamAgent,
  type AgentRunResult,
  type AgentStreamEvent,
} from '@/api/client'

vi.mock('@/api/client', () => ({
  fetchModels: vi.fn<typeof fetchModels>(),
  fetchTools: vi.fn<typeof fetchTools>(),
  fetchSkills: vi.fn<typeof fetchSkills>(),
  fetchMemories: vi.fn<typeof fetchMemories>(),
  streamAgent: vi.fn<typeof streamAgent>(),
}))

const fetchModelsMock = vi.mocked(fetchModels)
const fetchToolsMock = vi.mocked(fetchTools)
const fetchSkillsMock = vi.mocked(fetchSkills)
const fetchMemoriesMock = vi.mocked(fetchMemories)
const streamAgentMock = vi.mocked(streamAgent)

const MODELS = [
  { id: 'claude-opus-5', label: 'Claude Opus 5' },
  { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
]

const SKILLS = [{ id: 'order-ledger-conventions', label: 'Order ledger conventions' }]

const MEMORIES = [{ id: 'support-desk-policy', label: 'Support desk policy' }]

const TOOLS = [
  { id: 'get_order', label: 'Order lookup' },
  { id: 'calculator', label: 'Calculator' },
]

const RESULT: AgentRunResult = {
  output: 'Success',
  model: 'claude-sonnet-5',
  toolsSelected: ['get_order', 'calculator'],
  toolsCalled: [],
  toolEvents: [],
  evalToolCalls: [],
  runId: 'run-1',
  hermesRunId: 'run_abc123',
  createdAt: '2026-01-01T00:00:00.000Z',
  latencyMs: 1234,
  usage: null,
}

// Replays frames through the component's handler the way the real stream would.
const replay = (...events: AgentStreamEvent[]) =>
  streamAgentMock.mockImplementation(async (_request, onEvent) => {
    for (const event of events) {
      onEvent(event)
      await Promise.resolve()
    }
  })

const completes = () => replay({ type: 'run.completed', data: RESULT })

const ready = (wrapper: ReturnType<typeof mount>) =>
  vi.waitFor(() => {
    expect(wrapper.findAll('option')).toHaveLength(2)
    // Two tools, one skill and one memory.
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(4)
  })

describe('RunView', () => {
  beforeEach(() => {
    streamAgentMock.mockReset()
    fetchModelsMock.mockReset()
    fetchToolsMock.mockReset()
    fetchSkillsMock.mockReset()
    fetchMemoriesMock.mockReset()
    fetchModelsMock.mockResolvedValue(MODELS)
    fetchToolsMock.mockResolvedValue(TOOLS)
    fetchSkillsMock.mockResolvedValue(SKILLS)
    fetchMemoriesMock.mockResolvedValue(MEMORIES)
  })

  it('disables submit until there is input', async () => {
    const wrapper = mount(RunView)
    const button = wrapper.get('button')

    expect(button.attributes('disabled')).toBeDefined()

    await wrapper.get('textarea').setValue('hello')
    expect(button.attributes('disabled')).toBeUndefined()
  })

  it('offers the models the backend advertises and defaults to the first', async () => {
    const wrapper = mount(RunView)
    await ready(wrapper)

    expect(wrapper.findAll('option').map((o) => o.text())).toEqual([
      'Claude Opus 5',
      'Claude Sonnet 5',
    ])
    expect(wrapper.get('select').element.value).toBe('claude-opus-5')
  })

  it('offers the tools the backend advertises, all enabled by default', async () => {
    const wrapper = mount(RunView)
    await ready(wrapper)

    expect(wrapper.findAll('fieldset label').map((l) => l.text())).toEqual([
      'Order lookup',
      'Calculator',
      'Order ledger conventions',
      'Support desk policy',
    ])
    for (const box of wrapper.findAll<HTMLInputElement>(
      'input[value^="get_"], input[value="calculator"]',
    )) {
      expect(box.element.checked).toBe(true)
    }
    // Skills default off, the inverse of tools: turning the skills toolset on
    // changes the system prompt Hermes injects.
    expect(
      wrapper.get<HTMLInputElement>('input[value="order-ledger-conventions"]').element.checked,
    ).toBe(false)
    // Memory defaults off for a blunter reason: selecting none is what pins
    // Hermes' memory store empty, so the run cannot inherit the host's facts.
    expect(
      wrapper.get<HTMLInputElement>('input[value="support-desk-policy"]').element.checked,
    ).toBe(false)
  })

  it('sends the selected model and tools with the prompt', async () => {
    completes()

    const wrapper = mount(RunView)
    await ready(wrapper)

    await wrapper.get('textarea').setValue('hello')
    await wrapper.get('select').setValue('claude-sonnet-5')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.result').exists()).toBe(true))

    expect(streamAgentMock).toHaveBeenCalledWith(
      {
        input: 'hello',
        model: 'claude-sonnet-5',
        tools: ['get_order', 'calculator'],
        skills: [],
        memories: [],
      },
      expect.any(Function),
      expect.any(AbortSignal),
    )
    expect(wrapper.get('.result').text()).toContain('Success')
  })

  it('renders output deltas as they arrive, before the run finishes', async () => {
    let emit: (event: AgentStreamEvent) => void = () => undefined
    streamAgentMock.mockImplementation(
      (_request, onEvent) =>
        new Promise(() => {
          emit = onEvent
        }),
    )

    const wrapper = mount(RunView)
    await ready(wrapper)
    await wrapper.get('textarea').setValue('count to three')
    await wrapper.get('form').trigger('submit')

    emit({ type: 'output.delta', text: 'One, ' })
    emit({ type: 'output.delta', text: 'two, three.' })
    await vi.waitFor(() => expect(wrapper.get('.output').text()).toBe('One, two, three.'))

    // Still streaming: the final metadata is not there yet.
    expect(wrapper.find('.result').exists()).toBe(false)
    expect(wrapper.get('button').text()).toBe('Running…')
  })

  it('shows a tool call while it runs and its duration once it completes', async () => {
    replay(
      { type: 'tool.started', tool: 'get_order', builtIn: false },
      { type: 'tool.completed', tool: 'get_order', builtIn: false, durationMs: 12, isError: false },
      { type: 'run.completed', data: RESULT },
    )

    const wrapper = mount(RunView)
    await ready(wrapper)
    await wrapper.get('textarea').setValue('status of A100?')
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.get('.trace').text()).toContain('12ms'))
    expect(wrapper.get('.trace').text()).toContain('get_order')
  })

  it('fills the trace spans with the payloads the terminal frame carries', async () => {
    const call = {
      tool: 'get_order',
      args: { order_id: 'A100' },
      result: 'tool get_order is not enabled for this run',
      isError: true,
      denied: true,
      durationMs: 0,
    }

    replay(
      { type: 'tool.started', tool: 'get_order', builtIn: false },
      { type: 'tool.completed', tool: 'get_order', builtIn: false, durationMs: 0, isError: false },
      {
        type: 'run.completed',
        data: {
          ...RESULT,
          evalToolCalls: [call],
          usage: { promptTokens: 1000, completionTokens: 234 },
        },
      },
    )

    const wrapper = mount(RunView)
    await ready(wrapper)
    await wrapper.get('textarea').setValue('status of A100?')
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.find('.payload').exists()).toBe(true))

    const trace = wrapper.get('.trace').text()
    expect(wrapper.get('.payload').text()).toContain('A100')
    expect(trace).toContain('denied')
    expect(trace).toContain('1,234')
  })

  it('renders a failure frame, which arrives on an otherwise healthy stream', async () => {
    replay({ type: 'run.failed', statusCode: 502, message: 'Hermes could not complete the run.' })

    const wrapper = mount(RunView)
    await ready(wrapper)
    await wrapper.get('textarea').setValue('hello')
    await wrapper.get('form').trigger('submit')

    await vi.waitFor(() => expect(wrapper.find('.error').exists()).toBe(true))
    expect(wrapper.get('.error').text()).toBe('Hermes could not complete the run.')
  })

  it('sends only the tools left checked', async () => {
    completes()

    const wrapper = mount(RunView)
    await ready(wrapper)

    // Unchecking the calculator is how a task pins the agent to one tool.
    await wrapper.get('input[value="calculator"]').setValue(false)
    await wrapper.get('textarea').setValue('status of A100?')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.result').exists()).toBe(true))

    expect(streamAgentMock).toHaveBeenCalledWith(
      {
        input: 'status of A100?',
        model: 'claude-opus-5',
        tools: ['get_order'],
        skills: [],
        memories: [],
      },
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it('sends an empty selection when every tool is unchecked', async () => {
    completes()

    const wrapper = mount(RunView)
    await ready(wrapper)

    for (const box of wrapper.findAll('input[type="checkbox"]')) {
      await box.setValue(false)
    }

    await wrapper.get('textarea').setValue('capital of France?')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.result').exists()).toBe(true))

    expect(streamAgentMock).toHaveBeenCalledWith(
      { input: 'capital of France?', model: 'claude-opus-5', tools: [], skills: [], memories: [] },
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it('sends a skill selection, which turns the skills toolset on upstream', async () => {
    completes()

    const wrapper = mount(RunView)
    await ready(wrapper)

    await wrapper.get('input[value="order-ledger-conventions"]').setValue(true)
    await wrapper.get('textarea').setValue('ledger reference for A100?')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.result').exists()).toBe(true))

    expect(streamAgentMock).toHaveBeenCalledWith(
      {
        input: 'ledger reference for A100?',
        model: 'claude-opus-5',
        tools: ['get_order', 'calculator'],
        skills: ['order-ledger-conventions'],
        memories: [],
      },
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it('sends a memory selection, which pins the harness store for the run', async () => {
    completes()

    const wrapper = mount(RunView)
    await ready(wrapper)

    await wrapper.get('input[value="support-desk-policy"]').setValue(true)
    await wrapper.get('textarea').setValue('escalation code for a damaged shipment?')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.result').exists()).toBe(true))

    expect(streamAgentMock).toHaveBeenCalledWith(
      {
        input: 'escalation code for a damaged shipment?',
        model: 'claude-opus-5',
        tools: ['get_order', 'calculator'],
        skills: [],
        memories: ['support-desk-policy'],
      },
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it('renders the error message on a transport failure', async () => {
    streamAgentMock.mockRejectedValue(new Error('input should not be empty'))

    const wrapper = mount(RunView)
    await wrapper.get('textarea').setValue('hello')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.error').exists()).toBe(true))

    expect(wrapper.get('.error').text()).toBe('input should not be empty')
  })

  it('stays quiet when the user cancels the run', async () => {
    streamAgentMock.mockImplementation(
      (_request, _onEvent, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )

    const wrapper = mount(RunView)
    await ready(wrapper)
    await wrapper.get('textarea').setValue('loop forever')
    await wrapper.get('form').trigger('submit')

    await wrapper.get('button[type="button"]').trigger('click')
    await vi.waitFor(() => expect(wrapper.get('button').text()).toBe('Run agent'))

    expect(wrapper.find('.error').exists()).toBe(false)
  })

  it('surfaces a failure to load the catalogues', async () => {
    fetchToolsMock.mockRejectedValue(new Error('Could not reach the API.'))

    const wrapper = mount(RunView)
    await vi.waitFor(() => expect(wrapper.find('.error').exists()).toBe(true))

    expect(wrapper.get('.error').text()).toBe('Could not reach the API.')
    expect(wrapper.get('select').attributes('disabled')).toBeDefined()
    expect(wrapper.get('fieldset').attributes('disabled')).toBeDefined()
  })
})
