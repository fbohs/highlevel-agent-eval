<script setup lang="ts">
import { computed } from 'vue'
import type { CheckKind, EvalConfig, EvalTask, SuiteRun } from '@/api/eval'
import TraceView from './TraceView.vue'
import { hydrateSpans } from './trace'

const props = defineProps<{
  run: SuiteRun
  task: EvalTask | null
  config: EvalConfig | null
}>()

// What the check was asking for, in words. The expected value alone does not
// say whether it had to be present, absent, or called.
const PHRASING: Record<CheckKind, string> = {
  contains: 'answer contains',
  notContains: 'answer avoids',
  mustUse: 'called the tool',
  noTools: 'called no tool',
}

// The run is finished, so the trace is derived from the result rather than
// collected frame by frame.
const spans = computed(() => (props.run.result ? hydrateSpans([], props.run.result) : []))

const tokens = computed(() => {
  const usage = props.run.result?.usage
  return usage ? `${usage.completionTokens.toLocaleString()} out` : '—'
})
</script>

<template>
  <section class="inspector">
    <header>
      <h3>{{ task?.label ?? run.taskId }}</h3>
      <span class="status" :class="run.status">{{ run.status }}</span>
      <span class="meta">{{ config?.label ?? run.configId }} · run {{ run.rep }}</span>
    </header>

    <p v-if="task" class="prompt">{{ task.input }}</p>

    <p v-if="run.error" class="failure">{{ run.error.statusCode }} · {{ run.error.message }}</p>

    <!-- The checks are the answer to "why did this pass or fail"; the trace
         below answers "what did the agent actually do". -->
    <table v-if="run.checks.length" class="checks">
      <thead>
        <tr>
          <th>Check</th>
          <th>Expected</th>
          <th>Observed</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(check, index) in run.checks" :key="index" :class="{ failed: !check.pass }">
          <td class="kind">
            <span class="mark">{{ check.pass ? '✓' : '✗' }}</span>
            {{ PHRASING[check.kind] }}
          </td>
          <td class="expected">{{ check.expected }}</td>
          <td class="observed">{{ check.observed }}</td>
        </tr>
      </tbody>
    </table>

    <template v-if="run.result">
      <TraceView :spans="spans" :model="run.result.model" :running="false" :result="run.result" />

      <pre class="answer">{{ run.result.output }}</pre>

      <dl class="facts">
        <div>
          <dt>Tools offered</dt>
          <dd>{{ run.result.toolsSelected.join(', ') || 'none' }}</dd>
        </div>
        <div>
          <dt>Tools called</dt>
          <dd>{{ run.result.toolsCalled.join(', ') || 'none' }}</dd>
        </div>
        <div>
          <dt>Skills offered</dt>
          <dd>{{ run.result.skillsSelected?.join(', ') || 'none' }}</dd>
        </div>
        <div>
          <dt>Memory given</dt>
          <dd>{{ run.result.memoriesSelected?.join(', ') || 'none' }}</dd>
        </div>
        <div>
          <dt>Latency</dt>
          <dd>{{ (run.result.latencyMs / 1000).toFixed(2) }}s</dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd>{{ tokens }}</dd>
        </div>
        <div>
          <dt>Hermes run</dt>
          <dd class="id">{{ run.result.hermesRunId }}</dd>
        </div>
      </dl>
    </template>
  </section>
</template>

<style scoped>
.inspector {
  margin-top: 2rem;
  border: 1px solid #e4e4e7;
  border-radius: 0.375rem;
  padding: 0.875rem 1rem 1rem;
}

header {
  display: flex;
  align-items: baseline;
  gap: 0.625rem;
}

h3 {
  font-size: 0.9375rem;
  margin: 0;
}

.status {
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  padding: 0.0625rem 0.375rem;
  border-radius: 0.1875rem;
}

.status.passed {
  background: #dcfce7;
  color: #15803d;
}

.status.failed {
  background: #fee2e2;
  color: #b91c1c;
}

.status.error {
  background: #fef3c7;
  color: #a16207;
}

.meta {
  margin-left: auto;
  font-size: 0.8125rem;
  color: #71717a;
}

.prompt {
  margin: 0.625rem 0 0;
  font-size: 0.8125rem;
  color: #52525b;
  font-style: italic;
}

.failure {
  margin: 0.625rem 0 0;
  font-size: 0.8125rem;
  color: #a16207;
}

.checks {
  border-collapse: collapse;
  width: 100%;
  margin-top: 0.875rem;
  font-size: 0.8125rem;
}

.checks th,
.checks td {
  border: 1px solid #e4e4e7;
  padding: 0.25rem 0.5rem;
  text-align: left;
  vertical-align: top;
}

.checks thead th {
  background: #fafafa;
  font-weight: 600;
}

.checks tr.failed {
  background: #fff5f5;
}

.kind {
  white-space: nowrap;
}

.mark {
  color: #15803d;
}

tr.failed .mark {
  color: #b91c1c;
}

.expected,
.observed {
  font-family: ui-monospace, monospace;
  overflow-wrap: anywhere;
}

.answer {
  margin: 1rem 0 0;
  padding: 0.75rem;
  background: #f4f4f5;
  border-radius: 0.25rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 0.8125rem;
}

.facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: 0.5rem 1rem;
  margin: 1rem 0 0;
  font-size: 0.8125rem;
}

/* The Hermes run id is one 40-character token with nothing to break on, and a
   grid item sized on its content would push it past the card. */
.facts > div {
  min-width: 0;
}

dt {
  color: #71717a;
  font-size: 0.75rem;
}

dd {
  margin: 0.125rem 0 0;
  overflow-wrap: anywhere;
}

dd.id {
  font-family: ui-monospace, monospace;
  font-size: 0.75rem;
}
</style>
