import type { AgentRunResult } from '@/api/client'

export interface TraceSpan {
  tool: string
  builtIn: boolean
  durationMs: number | null
  isError: boolean
  denied: boolean
  args: unknown
  result: string | null
}

export function startSpan(tool: string, builtIn: boolean): TraceSpan {
  return {
    tool,
    builtIn,
    durationMs: null,
    isError: false,
    denied: false,
    args: undefined,
    result: null,
  }
}

// The stream reports names and timings but never payloads for MCP tools, so the
// terminal frame is what fills the spans in. Our tools arrive in call order, so
// they line up with the non-built-in spans positionally.
export function hydrateSpans(spans: TraceSpan[], data: AgentRunResult): TraceSpan[] {
  const hydrated = spans.length
    ? spans
    : data.toolEvents.map((event) => ({ ...startSpan(event.tool, event.builtIn), ...event }))

  const ours = hydrated.filter((span) => !span.builtIn)

  data.evalToolCalls.forEach((call, index) => {
    const span = ours[index]
    if (!span || span.tool !== call.tool) return

    Object.assign(span, {
      args: call.args,
      result: call.result,
      denied: call.denied,
      isError: call.isError,
    })
  })

  return hydrated
}
