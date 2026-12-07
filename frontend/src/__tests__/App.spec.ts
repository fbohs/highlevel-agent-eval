import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import App from '../App.vue'
import { fetchModels, fetchTools, streamAgent } from '@/api/client'
import { fetchEvalConfigs, fetchEvalTasks, fetchSuites, streamSuite } from '@/api/eval'

vi.mock('@/api/client', () => ({
  fetchModels: vi.fn<typeof fetchModels>(),
  fetchTools: vi.fn<typeof fetchTools>(),
  streamAgent: vi.fn<typeof streamAgent>(),
}))

vi.mock('@/api/eval', () => ({
  fetchEvalTasks: vi.fn<typeof fetchEvalTasks>(),
  fetchEvalConfigs: vi.fn<typeof fetchEvalConfigs>(),
  fetchSuites: vi.fn<typeof fetchSuites>(),
  streamSuite: vi.fn<typeof streamSuite>(),
}))

const hidden = (wrapper: ReturnType<typeof mount>, selector: string) =>
  wrapper.get(selector).attributes('style')?.includes('display: none') === true

describe('App', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(fetchModels).mockResolvedValue([])
    vi.mocked(fetchTools).mockResolvedValue([])
    vi.mocked(fetchEvalTasks).mockResolvedValue([])
    vi.mocked(fetchEvalConfigs).mockResolvedValue([])
    vi.mocked(fetchSuites).mockResolvedValue([])
  })

  it('opens on the single-run view', () => {
    const wrapper = mount(App)

    expect(hidden(wrapper, '.run')).toBe(false)
    expect(hidden(wrapper, '.suite')).toBe(true)
  })

  it('switches to the suite view', async () => {
    const wrapper = mount(App)

    await wrapper.get('nav button:nth-of-type(2)').trigger('click')

    expect(hidden(wrapper, '.suite')).toBe(false)
    expect(hidden(wrapper, '.run')).toBe(true)
  })

  // A suite takes minutes; losing it to a tab click would be its own bug.
  it('keeps both views mounted, so a running suite survives a tab switch', async () => {
    const wrapper = mount(App)

    await wrapper.get('nav button:nth-of-type(2)').trigger('click')
    await wrapper.get('nav button:nth-of-type(1)').trigger('click')

    expect(wrapper.find('.suite').exists()).toBe(true)
    expect(vi.mocked(fetchEvalTasks)).toHaveBeenCalledTimes(1)
  })
})
