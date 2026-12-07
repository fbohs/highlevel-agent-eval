import type { AgentRunResult } from './client'
import { postStream, send } from './http'

export interface EvalExpectations {
  contains?: string[]
  notContains?: string[]
  mustUse?: string[]
  noTools?: boolean
}

export interface EvalTask {
  id: string
  label: string
  input: string
  expect: EvalExpectations
}

// An arm of a suite. Built per request rather than picked from a catalogue,
// so it arrives with the suite that ran it.
export interface EvalConfig {
  id: string
  label: string
  model: string
  tools: string[]
  skills: string[]
  memories: string[]
}

export type CheckKind = 'contains' | 'notContains' | 'mustUse' | 'noTools'

export interface CheckResult {
  kind: CheckKind
  expected: string
  observed: string
  pass: boolean
}

export type RunStatus = 'passed' | 'failed' | 'error'

export interface SuiteRun {
  configId: string
  taskId: string
  rep: number
  status: RunStatus
  checks: CheckResult[]
  error: { statusCode: number; message: string } | null
  result: AgentRunResult | null
}

export interface Suite {
  id: string
  createdAt: string
  completedAt: string | null
  // Absent on suites recorded before the arms became ad hoc; those only have
  // `configIds`, and their ids are catalogue names this build cannot resolve.
  configs?: EvalConfig[]
  configIds: string[]
  taskIds: string[]
  repeats: number
  total: number
  runs: SuiteRun[]
}

export interface Interval {
  low: number
  high: number
}

export interface ConfigStats {
  configId: string
  passed: number
  failed: number
  errors: number
  n: number
  passRate: number | null
  ci: Interval | null
  medianLatencyMs: number | null
  medianCompletionTokens: number | null
}

export interface Comparison {
  a: string
  b: string
  wins: number
  losses: number
  ties: number
  pValue: number | null
  floorP: number | null
  verdict: 'a' | 'b' | 'inconclusive'
  note: string
}

export interface SuiteSummary {
  configs: ConfigStats[]
  comparisons: Comparison[]
}

export interface ScoredSuite {
  suite: Suite
  summary: SuiteSummary
}

export interface SuiteIndexEntry {
  id: string
  createdAt: string
  completedAt: string | null
  configs?: EvalConfig[]
  configIds: string[]
  taskIds: string[]
  repeats: number
  total: number
  completed: number
}

// One arm per model; tools, skills and memory are shared by every arm, so a
// head-to-head differs in the model alone.
export interface RunSuiteRequest {
  models?: string[]
  tasks?: string[]
  tools?: string[]
  skills?: string[]
  memories?: string[]
  repeats?: number
}

export type SuiteStreamEvent =
  | { type: 'suite.started'; suite: Suite }
  | { type: 'run.scored'; run: SuiteRun; completed: number; total: number }
  | ({ type: 'suite.completed' } & ScoredSuite)
  | { type: 'suite.failed'; statusCode: number; message: string }

export function fetchEvalTasks(): Promise<EvalTask[]> {
  return send<EvalTask[]>('/eval/tasks')
}

export function fetchSuites(): Promise<SuiteIndexEntry[]> {
  return send<SuiteIndexEntry[]>('/eval/suites')
}

export function fetchSuite(id: string): Promise<ScoredSuite> {
  return send<ScoredSuite>(`/eval/suites/${id}`)
}

// Runs are sequential upstream, so a suite takes minutes. There is no
// non-streaming variant: the result has to be watchable while it builds.
export function streamSuite(
  request: RunSuiteRequest,
  onEvent: (event: SuiteStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return postStream<SuiteStreamEvent>(
    '/eval/suites/stream',
    request,
    onEvent,
    (event) => event.type === 'suite.completed' || event.type === 'suite.failed',
    signal,
  )
}
