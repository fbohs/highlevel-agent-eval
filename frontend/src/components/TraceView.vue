<script setup lang="ts">
import { computed } from 'vue'
import type { AgentRunResult } from '@/api/client'
import type { TraceSpan } from './trace'

const props = defineProps<{
  spans: TraceSpan[]
  model: string
  running: boolean
  result: AgentRunResult | null
}>()

const tokens = computed(() => {
  const usage = props.result?.usage
  if (!usage) return null
  return (usage.promptTokens + usage.completionTokens).toLocaleString()
})

const failed = computed(() => props.spans.some((span) => span.isError))

function duration(ms: number | null): string {
  if (ms === null) return '…'
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`
}

function status(span: TraceSpan): string {
  if (span.durationMs === null) return '◌'
  return span.isError ? '✗' : '✓'
}

function detail(span: TraceSpan): string | null {
  if (span.args === undefined && span.result === null) return null
  return JSON.stringify({ args: span.args, result: span.result }, null, 2)
}
</script>

<template>
  <section class="trace">
    <div class="row root">
      <span class="icon">▸</span>
      <span class="name">agent_run</span>
      <span class="meta">
        {{ model || '—' }}
        <template v-if="result"> · {{ duration(result.latencyMs) }}</template>
        <template v-if="tokens"> · {{ tokens }} tok</template>
      </span>
      <span class="status" :class="{ error: failed }">
        {{ running ? '◌' : failed ? '✗' : '✓' }}
      </span>
    </div>

    <ul class="children">
      <li v-for="(span, index) in spans" :key="`${span.tool}-${index}`">
        <details :open="span.isError">
          <summary>
            <span class="icon">{{ span.builtIn ? '⚙' : '🔧' }}</span>
            <span class="name">{{ span.tool }}</span>
            <span class="meta">
              {{ duration(span.durationMs) }}
              <template v-if="span.denied"> · denied</template>
            </span>
            <span class="status" :class="{ error: span.isError }">{{ status(span) }}</span>
          </summary>
          <pre v-if="detail(span)" class="payload">{{ detail(span) }}</pre>
          <p v-else class="payload empty">No payload captured for this span.</p>
        </details>
      </li>

      <li v-if="result">
        <div class="row">
          <span class="icon">💬</span>
          <span class="name">response</span>
          <span class="meta">{{ result.output.length }} chars</span>
          <span class="status">✓</span>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.trace {
  margin-top: 1.5rem;
  border: 1px solid #e4e4e7;
  border-radius: 0.375rem;
  font-size: 0.8125rem;
}

.row,
summary {
  display: grid;
  grid-template-columns: 1.25rem minmax(6rem, auto) 1fr 1.25rem;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.625rem;
}

summary {
  cursor: pointer;
  list-style: none;
}

summary::-webkit-details-marker {
  display: none;
}

summary:hover {
  background: #fafafa;
}

.root {
  border-bottom: 1px solid #e4e4e7;
  font-weight: 600;
}

.icon {
  text-align: center;
}

.name {
  font-family: ui-monospace, monospace;
}

.meta {
  color: #71717a;
  font-variant-numeric: tabular-nums;
}

.status {
  color: #16a34a;
  text-align: center;
}

.status.error {
  color: #b91c1c;
}

.children {
  list-style: none;
  margin: 0;
  padding: 0 0 0 1rem;
}

.children > li {
  border-left: 1px solid #e4e4e7;
}

.payload {
  margin: 0 0 0.5rem 1.75rem;
  padding: 0.5rem;
  background: #f4f4f5;
  border-radius: 0.25rem;
  overflow-x: auto;
  /* Same as the run's panes: pre-wrap alone breaks on spaces, and a tool
     argument or result can be one unbroken token. */
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.payload.empty {
  color: #71717a;
  font-style: italic;
}
</style>
