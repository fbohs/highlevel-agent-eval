<script setup lang="ts">
import { computed } from 'vue'
import type { Comparison, EvalConfig, SuiteSummary } from '@/api/eval'

const props = defineProps<{
  summary: SuiteSummary
  configs: EvalConfig[]
}>()

const label = (id: string) => props.configs.find((config) => config.id === id)?.label ?? id

// Stated once rather than as three columns repeating the same values: every
// arm shares them, and a reader still cannot infer them from a model name.
const context = computed(() => {
  const [first] = props.configs
  if (!first) return null

  return {
    tools: first.tools.join(', ') || 'none',
    skills: first.skills.join(', ') || 'off',
    memory: first.memories.join(', ') || 'off',
  }
})

const percent = (rate: number | null) => (rate === null ? '—' : `${Math.round(rate * 100)}%`)

const interval = (stats: SuiteSummary['configs'][number]) =>
  stats.ci ? `${percent(stats.ci.low)} – ${percent(stats.ci.high)}` : '—'

const milliseconds = (ms: number | null) =>
  ms === null ? '—' : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`

const probability = (p: number | null) => (p === null ? '—' : p < 0.001 ? '<0.001' : p.toFixed(3))

function headline(comparison: Comparison): string {
  if (comparison.verdict === 'inconclusive') return 'No verdict'
  const winner = comparison.verdict === 'a' ? comparison.a : comparison.b

  return `${label(winner)} is better`
}
</script>

<template>
  <section class="comparison">
    <h3>Pass rates</h3>

    <p v-if="context" class="context">
      Every arm ran with tools: <b>{{ context.tools }}</b> · skills: <b>{{ context.skills }}</b> ·
      memory: <b>{{ context.memory }}</b>. Only the model differs.
    </p>

    <div class="scroll">
      <table>
        <thead>
          <tr>
            <th class="name">Model</th>
            <th>Pass rate</th>
            <th>95% interval</th>
            <th>Scored</th>
            <th>Errors</th>
            <th>Median latency</th>
            <th>Median output tokens</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="stats in summary.configs" :key="stats.configId">
            <th class="name">{{ label(stats.configId) }}</th>
            <td class="rate">{{ percent(stats.passRate) }}</td>
            <td>{{ interval(stats) }}</td>
            <td>{{ stats.passed }}/{{ stats.n }}</td>
            <td :class="{ warn: stats.errors > 0 }">{{ stats.errors }}</td>
            <td>{{ milliseconds(stats.medianLatencyMs) }}</td>
            <td>{{ stats.medianCompletionTokens ?? '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <p class="caveat">
      The interval is a 95% Wilson score interval on the pass rate: with this many runs it is wide,
      and that is the point. Latency and output tokens are descriptive only — they are not tested,
      and prompt tokens are not comparable across models at all, because Hermes injects a different
      system prompt per model.
    </p>

    <h3>Head to head</h3>

    <ul class="pairs">
      <li v-for="comparison in summary.comparisons" :key="`${comparison.a}-${comparison.b}`">
        <div class="pair">
          <span class="verdict" :class="comparison.verdict">{{ headline(comparison) }}</span>
          <span class="names">{{ label(comparison.a) }} vs {{ label(comparison.b) }}</span>
          <span class="tally">
            {{ comparison.wins }}W · {{ comparison.losses }}L · {{ comparison.ties }}T · p =
            {{ probability(comparison.pValue) }}
          </span>
        </div>
        <p class="note">{{ comparison.note }}</p>
      </li>
    </ul>

    <p class="caveat">
      Each task counts once, won by whichever configuration passed it more often, and the p-value is
      an exact two-sided sign test over the tasks that separated the two. Repeats make a single
      task's outcome steadier; only more tasks make the comparison sharper.
    </p>
  </section>
</template>

<style scoped>
.comparison {
  margin-top: 2rem;
}

/* Seven columns: a narrow window scrolls the table, not the page. */
.scroll {
  overflow-x: auto;
}

h3 {
  font-size: 0.9375rem;
  margin: 1.5rem 0 0.5rem;
}

table {
  border-collapse: collapse;
  font-size: 0.8125rem;
  width: 100%;
}

th,
td {
  border: 1px solid #e4e4e7;
  padding: 0.3125rem 0.5rem;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

thead th {
  background: #fafafa;
  text-align: right;
  font-weight: 600;
}

.name {
  text-align: left;
  font-weight: 400;
}

thead .name {
  font-weight: 600;
}

.rate {
  font-weight: 600;
}

.warn {
  color: #a16207;
}

.context {
  margin: 0 0 0.5rem;
  font-size: 0.8125rem;
  color: #52525b;
}

.pairs {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.5rem;
}

.pairs > li {
  border: 1px solid #e4e4e7;
  border-radius: 0.25rem;
  padding: 0.5rem 0.75rem;
}

.pair {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.75rem;
  font-size: 0.8125rem;
}

.verdict {
  font-weight: 600;
}

.verdict.inconclusive {
  color: #71717a;
}

.names {
  color: #52525b;
}

.tally {
  margin-left: auto;
  color: #71717a;
  font-variant-numeric: tabular-nums;
}

.note {
  margin: 0.25rem 0 0;
  font-size: 0.8125rem;
  color: #52525b;
}

.caveat {
  margin: 0.5rem 0 0;
  font-size: 0.75rem;
  color: #71717a;
  max-width: 60rem;
}
</style>
