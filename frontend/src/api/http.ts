export async function send<T>(path: string, init?: RequestInit): Promise<T> {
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

// Resolves once a terminal frame has been handed to `onEvent`. Rejects only
// when the transport itself fails: work that failed on the server arrives as a
// frame, because the status is already 200 by then.
export async function postStream<E>(
  path: string,
  body: unknown,
  onEvent: (event: E) => void,
  isTerminal: (event: E) => boolean,
  signal?: AbortSignal,
): Promise<void> {
  let response: Response

  try {
    response = await fetch(`${import.meta.env.VITE_API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal,
    })
  } catch {
    throw new Error('Could not reach the API. Is the backend running?')
  }

  // Validation runs before the stream opens, so a rejection is still JSON.
  if (!response.ok) {
    const failure = await response.json().catch(() => null)
    throw new Error(formatError(failure) ?? `Request failed with status ${response.status}`)
  }

  if (!response.body) throw new Error('The API returned no stream to read.')

  let terminal = false

  for await (const event of frames<E>(response.body)) {
    onEvent(event)
    if (isTerminal(event)) terminal = true
  }

  if (!terminal) throw new Error('The stream ended before the work finished.')
}

// Frames are `data: {json}` separated by a blank line; `:` lines are keepalives.
async function* frames<E>(body: ReadableStream<Uint8Array>): AsyncGenerator<E> {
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
          yield JSON.parse(line.slice(5)) as E
        } catch {
          continue
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

function formatError(body: unknown): string | null {
  const message = (body as { message?: string | string[] } | null)?.message

  if (Array.isArray(message)) return message.join(', ')
  return message ?? null
}
