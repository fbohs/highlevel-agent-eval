export interface RunAgentRequest {
  input: string
  model?: string
  tools?: string[]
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

export type AgentStreamEvent =
  | { type: 'run.started'; runId: string; model: string; toolsSelected: string[] }
  | { type: 'output.delta'; text: string }
  | { type: 'tool.started'; tool: string; builtIn: boolean }
  | ({ type: 'tool.completed' } & ToolEvent)
  | { type: 'run.completed'; data: AgentRunResult }
  | { type: 'run.failed'; statusCode: number; message: string }

// Resolves once the run reaches a terminal frame, which the caller sees through
// `onEvent`. Rejects only when the transport itself fails: a run that failed
// upstream arrives as a `run.failed` frame, because the status is already 200.
export async function streamAgent(
  request: RunAgentRequest,
  onEvent: (event: AgentStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response

  try {
    response = await fetch(`${import.meta.env.VITE_API_BASE_URL}/agent/run/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(request),
      signal,
    })
  } catch {
    throw new Error('Could not reach the API. Is the backend running?')
  }

  // Validation runs before the stream opens, so a rejection is still JSON.
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(formatError(body) ?? `Request failed with status ${response.status}`)
  }

  if (!response.body) throw new Error('The API returned no stream to read.')

  let terminal = false

  for await (const event of frames(response.body)) {
    onEvent(event)
    if (event.type === 'run.completed' || event.type === 'run.failed') terminal = true
  }

  if (!terminal) throw new Error('The stream ended before the run finished.')
}

// Frames are `data: {json}` separated by a blank line; `:` lines are keepalives.
async function* frames(body: ReadableStream<Uint8Array>): AsyncGenerator<AgentStreamEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })

      for (let cut = buffer.indexOf('\n\n'); cut !== -1; cut = buffer.indexOf('\n\n')) {
        const frame = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)

        const line = frame.split('\n').find((candidate) => candidate.startsWith('data:'))
        if (!line) continue

        try {
          yield JSON.parse(line.slice(5)) as AgentStreamEvent
        } catch {
          continue
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

async function send<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response

  try {
    response = await fetch(`${import.meta.env.VITE_API_BASE_URL}${path}`, init)
  } catch {
    throw new Error('Could not reach the API. Is the backend running?')
  }

  const body = await response.json().catch(() => null)

  if (!response.ok) {
    throw new Error(formatError(body) ?? `Request failed with status ${response.status}`)
  }

  return (body as { data: T }).data
}

function formatError(body: unknown): string | null {
  const message = (body as { message?: string | string[] } | null)?.message

  if (Array.isArray(message)) return message.join(', ')
  return message ?? null
}
