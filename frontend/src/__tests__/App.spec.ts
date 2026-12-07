import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import App from '../App.vue'
import {
  fetchMemories,
  fetchModels,
  fetchSkills,
  fetchTools,
  streamAgent,
} from '@/api/client'
import { fetchEvalTasks, fetchSuites, streamSuite } from '@/api/eval'

vi.mock('@/api/client', () => ({
  fetchModels: vi.fn<typeof fetchModels>(),
  fetchTools: vi.fn<typeof fetchTools>(),
  fetchSkills: vi.fn<typeof fetchSkills>(),
  fetchMemories: vi.fn<typeof fetchMemories>(),
  streamAgent: vi.fn<typeof streamAgent>(),
}))

vi.mock('@/api/eval', () => ({
  fetchEvalTasks: vi.fn<typeof fetchEvalTasks>(),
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
    vi.mocked(fetchSkills).mockResolvedValue([])
    vi.mocked(fetchMemories).mockResolvedValue([])
    vi.mocked(fetchEvalTasks).mockResolvedValue([])
    vi.mocked(fetchSuites).mockResolvedValue([])
  })

  // The comparison is the point of the app; a single run is the debugging
  // view for one cell of it.
  it('opens on the suite view', () => {
    const wrapper = mount(App)

    expect(hidden(wrapper, '.suite')).toBe(false)
    expect(hidden(wrapper, '.run')).toBe(true)
  })

  it('switches to the single-run view', async () => {
    const wrapper = mount(App)

    await wrapper.get('nav button:nth-of-type(2)').trigger('click')

    expect(hidden(wrapper, '.run')).toBe(false)
    expect(hidden(wrapper, '.suite')).toBe(true)
  })

  // A suite takes minutes; losing it to a tab click would be its own bug.
  it('keeps both views mounted, so a running suite survives a tab switch', async () => {
    const wrapper = mount(App)

    await wrapper.get('nav button:nth-of-type(2)').trigger('click')
    await wrapper.get('nav button:nth-of-type(1)').trigger('click')

    expect(wrapper.find('.run').exists()).toBe(true)
    expect(vi.mocked(fetchEvalTasks)).toHaveBeenCalledTimes(1)
  })
})
