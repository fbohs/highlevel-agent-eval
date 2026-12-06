export interface RunAgentRequest {
  input: string
  config?: {
    model?: string
    skills?: string[]
    memory?: boolean
  }
}

export interface AgentRunResult {
  output: string
  runId: string
  createdAt: string
}

export async function runAgent(request: RunAgentRequest): Promise<AgentRunResult> {
  let response: Response

  try {
    response = await fetch(`${import.meta.env.VITE_API_BASE_URL}/agent/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    })
  } catch {
    throw new Error('Could not reach the API. Is the backend running?')
  }

  const body = await response.json().catch(() => null)

  if (!response.ok) {
    throw new Error(formatError(body) ?? `Request failed with status ${response.status}`)
  }

  return body.data
}

function formatError(body: unknown): string | null {
  const message = (body as { message?: string | string[] } | null)?.message

  if (Array.isArray(message)) return message.join(', ')
  return message ?? null
}
