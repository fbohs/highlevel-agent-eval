import { postStream, send } from './http'

export interface RunAgentRequest {
  input: string
  model?: string
  tools?: string[]
  skills?: string[]
  memories?: string[]
}

export interface ToolCall {
  tool: string
  args: unknown
  result: string
  isError: boolean
  denied: boolean
  durationMs: number
}

export interface ToolEvent {
  tool: string
  builtIn: boolean
  durationMs: number
  isError: boolean
}

export interface AgentRunResult {
  output: string
  model: string
  toolsSelected: string[]
  // Absent on suites recorded before the skills axis existed, so every reader
  // has to treat a missing value as "no skills".
  skillsSelected?: string[]
  // Same again for the memory axis: a missing value is "no memory", not
  // unknown. It is the honest reading either way — before the axis existed no
  // run asked for memory, even though one could silently have been given some.
  memoriesSelected?: string[]
  // Every tool the run called, built-ins included.
  toolsCalled: string[]
  toolEvents: ToolEvent[]
  // Our tools only, with the arguments and results the MCP server saw.
  evalToolCalls: ToolCall[]
  runId: string
  hermesRunId: string
  createdAt: string
  latencyMs: number
  usage: { promptTokens: number; completionTokens: number } | null
}

export interface AgentModel {
  id: string
  label: string
}

export type AgentTool = AgentModel

export function fetchModels(): Promise<AgentModel[]> {
  return send<AgentModel[]>('/agent/models')
}

export function fetchTools(): Promise<AgentTool[]> {
  return send<AgentTool[]>('/agent/tools')
}

export function fetchSkills(): Promise<AgentTool[]> {
  return send<AgentTool[]>('/agent/skills')
}

export function fetchMemories(): Promise<AgentTool[]> {
  return send<AgentTool[]>('/agent/memories')
}

// A run as it was asked for. The result carries the resolved selection, but a
// failed run has no result and still has to say what it was asked to do.
export interface StoredRunRequest {
  input: string
  model?: string
  tools?: string[]
  skills?: string[]
  memories?: string[]
}

export interface StoredRun {
  id: string
  createdAt: string
  request: StoredRunRequest
  result: AgentRunResult | null
  error: { statusCode: number; message: string } | null
}

export interface StoredRunIndexEntry {
  id: string
  createdAt: string
  // Truncated by the backend — enough to recognise a run in the picker.
  input: string
  model: string | null
  status: 'completed' | 'failed'
  latencyMs: number | null
  usage: AgentRunResult['usage']
}

// Only runs driven from the single-run surface are recorded here; a suite
// stores its own.
export function fetchRuns(): Promise<StoredRunIndexEntry[]> {
  return send<StoredRunIndexEntry[]>('/agent/runs')
}

export function fetchRun(id: string): Promise<StoredRun> {
  return send<StoredRun>(`/agent/runs/${id}`)
}

export type AgentStreamEvent =
  | {
      type: 'run.started'
      runId: string
      model: string
      toolsSelected: string[]
      skillsSelected: string[]
      memoriesSelected: string[]
    }
  | { type: 'output.delta'; text: string }
  | { type: 'tool.started'; tool: string; builtIn: boolean }
  | ({ type: 'tool.completed' } & ToolEvent)
  | { type: 'run.completed'; data: AgentRunResult }
  | { type: 'run.failed'; statusCode: number; message: string }

// Streaming is a POST rather than EventSource: EventSource is GET-only and the
// prompt does not belong in a query string.
export function streamAgent(
  request: RunAgentRequest,
  onEvent: (event: AgentStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return postStream<AgentStreamEvent>(
    '/agent/run/stream',
    request,
    onEvent,
    (event) => event.type === 'run.completed' || event.type === 'run.failed',
    signal,
  )
}
