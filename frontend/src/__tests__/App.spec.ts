import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import App from '../App.vue'
import { runAgent } from '@/api/client'

vi.mock('@/api/client', () => ({ runAgent: vi.fn<typeof runAgent>() }))

const runAgentMock = vi.mocked(runAgent)

describe('App', () => {
  beforeEach(() => {
    runAgentMock.mockReset()
  })

  it('disables submit until there is input', async () => {
    const wrapper = mount(App)
    const button = wrapper.get('button')

    expect(button.attributes('disabled')).toBeDefined()

    await wrapper.get('textarea').setValue('hello')
    expect(button.attributes('disabled')).toBeUndefined()
  })

  it('renders the agent output on success', async () => {
    runAgentMock.mockResolvedValue({
      output: 'Success',
      runId: 'run-1',
      createdAt: '2026-01-01T00:00:00.000Z',
    })

    const wrapper = mount(App)
    await wrapper.get('textarea').setValue('hello')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.result').exists()).toBe(true))

    expect(runAgentMock).toHaveBeenCalledWith({
      input: 'hello',
      config: { memory: false },
    })
    expect(wrapper.get('.result').text()).toContain('Success')
  })

  it('renders the error message on failure', async () => {
    runAgentMock.mockRejectedValue(new Error('input should not be empty'))

    const wrapper = mount(App)
    await wrapper.get('textarea').setValue('hello')
    await wrapper.get('form').trigger('submit')
    await vi.waitFor(() => expect(wrapper.find('.error').exists()).toBe(true))

    expect(wrapper.get('.error').text()).toBe('input should not be empty')
  })
})
