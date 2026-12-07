<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { fetchSkills, type AgentTool } from '@/api/client'
import {
  fetchEvalConfigs,
  fetchEvalTasks,
  fetchSuite,
  fetchSuites,
  streamSuite,
  type EvalConfig,
  type EvalTask,
  type Suite,
  type SuiteIndexEntry,
  type SuiteRun,
  type SuiteSummary,
} from '@/api/eval'
import ComparisonPanel from '@/components/ComparisonPanel.vue'
import RunInspector from '@/components/RunInspector.vue'
import SuiteMatrix from '@/components/SuiteMatrix.vue'

const tasks = ref<EvalTask[]>([])
const configs = ref<EvalConfig[]>([])
const selectedConfigs = ref<string[]>([])
const skills = ref<AgentTool[]>([])
// All of them: an arm declares whether it has skills, and this only narrows
// what "has skills" means. Unchecking one takes it out of every arm, which is
// how you see what that skill was worth.
const selectedSkills = ref<string[]>([])
const repeats = ref(1)

const loading = ref(false)
const suite = ref<Suite | null>(null)
const runs = ref<SuiteRun[]>([])
const summary = ref<SuiteSummary | null>(null)
const progress = ref({ completed: 0, total: 0 })
const selectedRun = ref<SuiteRun | null>(null)
const past = ref<SuiteIndexEntry[]>([])
const error = ref<string | null>(null)

let inFlight: AbortController | null = null

onMounted(async () => {
  try {
    const [loadedTasks, loadedConfigs, loadedSkills] = await Promise.all([
      fetchEvalTasks(),
      fetchEvalConfigs(),
      fetchSkills(),
    ])

    tasks.value = loadedTasks
    configs.value = loadedConfigs
    selectedConfigs.value = loadedConfigs.map((config) => config.id)
    skills.value = loadedSkills
    selectedSkills.value = loadedSkills.map((skill) => skill.id)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not load the eval catalogues'
  }

  await refreshPast()
})

async function refreshPast() {
  try {
    past.value = await fetchSuites()
  } catch {
    // A missing history is not worth an error banner over the suite itself.
    past.value = []
  }
}

const planned = computed(() => selectedConfigs.value.length * tasks.value.length * repeats.value)

// A suite pins what it ran, so the matrix follows the suite once there is one
// and the form only governs the next one.
const shownTasks = computed(() =>
  suite.value
    ? suite.value.taskIds.flatMap((id) => tasks.value.filter((task) => task.id === id))
    : tasks.value,
)

const shownConfigs = computed(() => {
  const ids = suite.value ? suite.value.configIds : selectedConfigs.value
  const shown = ids.flatMap((id) => configs.value.filter((config) => config.id === id))

  // A suite may have narrowed an arm's skills, and only the runs know which
  // ones it actually got. Reporting the catalogue's declaration instead would
  // caption a comparison with a skill that was never in play.
  return suite.value
    ? shown.map((config) => ({ ...config, skills: ranWith(config.id) ?? config.skills }))
    : shown
})

function ranWith(configId: string): string[] | null {
  const run = runs.value.find((item) => item.configId === configId && item.result)
  return run?.result?.skillsSelected ?? null
}

const taskOf = (run: SuiteRun) => tasks.value.find((task) => task.id === run.taskId) ?? null
const configOf = (run: SuiteRun) =>
  configs.value.find((config) => config.id === run.configId) ?? null

async function start() {
  loading.value = true
  suite.value = null
  runs.value = []
  summary.value = null
  selectedRun.value = null
  error.value = null
  progress.value = { completed: 0, total: planned.value }

  inFlight = new AbortController()

  try {
    await streamSuite(
      {
        configs: selectedConfigs.value,
        skills: selectedSkills.value,
        repeats: repeats.value,
      },
      (event) => {
        switch (event.type) {
          case 'suite.started':
            suite.value = event.suite
            progress.value = { completed: 0, total: event.suite.total }
            break
          case 'run.scored':
            runs.value.push(event.run)
            progress.value = { completed: event.completed, total: event.total }
            break
          case 'suite.completed':
            // The terminal frame is authoritative; the scored runs were a
            // preview of it.
            suite.value = event.suite
            runs.value = event.suite.runs
            summary.value = event.summary
            break
          case 'suite.failed':
            error.value = event.message
            break
        }
      },
      inFlight.signal,
    )
  } catch (e) {
    if (!inFlight.signal.aborted) {
      error.value = e instanceof Error ? e.message : 'Unknown error'
    }
  } finally {
    inFlight = null
    loading.value = false
    await refreshPast()
  }
}

function cancel() {
  inFlight?.abort()
}

async function open(id: string) {
  if (!id) return

  error.value = null
  selectedRun.value = null

  try {
    const scored = await fetchSuite(id)
    suite.value = scored.suite
    runs.value = scored.suite.runs
    summary.value = scored.summary
    progress.value = { completed: scored.suite.runs.length, total: scored.suite.total }
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not open that suite'
  }
}
</script>

<template>
  <section class="suite">
    <h2>Suite</h2>

    <form @submit.prevent="start">
      <fieldset :disabled="!configs.length || loading">
        <legend>Configurations</legend>
        <label v-for="config in configs" :key="config.id" class="config">
          <input v-model="selectedConfigs" type="checkbox" :value="config.id" />
          {{ config.label }}
          <!-- The three axes spelled out: paired arms differ in one of them,
               and a label alone does not say which. -->
          <span class="axes">
            {{ config.model }} · tools: {{ config.tools.join(', ') || 'none' }} · skills:
            {{ config.skills.join(', ') || 'none' }}
          </span>
        </label>
      </fieldset>

      <fieldset :disabled="!skills.length || loading">
        <legend>Skills</legend>
        <label v-for="skill in skills" :key="skill.id" class="config">
          <input v-model="selectedSkills" type="checkbox" :value="skill.id" />
          {{ skill.label }}
        </label>
        <p class="aside">
          Which skills a skills-on arm exposes. Arms without skills stay off either way, so the
          paired comparison keeps its one difference. Unchecking every skill makes each pair
          identical, and the statistics will say nothing separated them.
        </p>
      </fieldset>

      <label class="repeats">
        Repeats per task
        <input v-model.number="repeats" type="number" min="1" max="10" :disabled="loading" />
      </label>

      <div class="actions">
        <button type="submit" :disabled="loading || !selectedConfigs.length || !tasks.length">
          {{ loading ? 'Running…' : `Run ${planned} runs` }}
        </button>
        <button v-if="loading" type="button" @click="cancel">Cancel</button>

        <label v-if="past.length && !loading" class="history">
          Earlier suite
          <select @change="open(($event.target as HTMLSelectElement).value)">
            <option value="">—</option>
            <option v-for="entry in past" :key="entry.id" :value="entry.id">
              {{ new Date(entry.createdAt).toLocaleString() }} · {{ entry.completed }}/{{
                entry.total
              }}
              runs
            </option>
          </select>
        </label>
      </div>

      <p class="plan">
        Runs go through the harness one at a time — the tool selection it reads is a single slot —
        so a suite of {{ planned }} takes roughly {{ Math.round((planned * 8) / 60) }} minutes. All
        {{ tasks.length }} tasks run.
      </p>
    </form>

    <p v-if="error" class="error">{{ error }}</p>

    <template v-if="suite">
      <div class="progress">
        <div class="bar">
          <div
            class="fill"
            :style="{ width: `${(progress.completed / Math.max(progress.total, 1)) * 100}%` }"
          />
        </div>
        <span class="count">{{ progress.completed }} / {{ progress.total }} runs</span>
      </div>

      <SuiteMatrix
        :tasks="shownTasks"
        :configs="shownConfigs"
        :repeats="suite.repeats"
        :runs="runs"
        :selected="selectedRun"
        @select="selectedRun = $event"
      />

      <p class="hint">Select any cell to see why that run passed or failed.</p>

      <ComparisonPanel v-if="summary" :summary="summary" :configs="shownConfigs" />

      <RunInspector
        v-if="selectedRun"
        :run="selectedRun"
        :task="taskOf(selectedRun)"
        :config="configOf(selectedRun)"
      />
    </template>
  </section>
</template>

<style scoped>
h2 {
  font-size: 1rem;
  margin: 0 0 1rem;
}

form {
  display: grid;
  gap: 1rem;
  justify-items: start;
}

fieldset {
  display: grid;
  gap: 0.25rem;
  border: 1px solid #d4d4d8;
  padding: 0.5rem 0.75rem 0.75rem;
}

legend {
  font-size: 0.875rem;
  padding: 0 0.25rem;
}

label {
  display: grid;
  gap: 0.25rem;
  font-size: 0.875rem;
}

.config {
  grid-auto-flow: column;
  justify-content: start;
  align-items: center;
  gap: 0.5rem;
}

.axes {
  font-size: 0.75rem;
  color: #71717a;
  font-family: ui-monospace, monospace;
}

.aside {
  margin: 0.375rem 0 0;
  font-size: 0.75rem;
  color: #71717a;
  max-width: 34rem;
}

input,
select,
button {
  font: inherit;
  padding: 0.5rem;
}

.repeats input {
  width: 5rem;
}

button {
  cursor: pointer;
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.actions {
  display: flex;
  align-items: end;
  gap: 0.75rem;
}

.history {
  font-size: 0.8125rem;
}

.history select {
  padding: 0.375rem;
  max-width: 18rem;
}

.plan {
  margin: 0;
  font-size: 0.75rem;
  color: #71717a;
  max-width: 44rem;
}

.progress {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin: 1.5rem 0 0.75rem;
}

.bar {
  flex: 1;
  height: 0.375rem;
  background: #f4f4f5;
  border-radius: 0.1875rem;
  overflow: hidden;
}

.fill {
  height: 100%;
  background: #18181b;
  transition: width 0.2s;
}

.count {
  font-size: 0.75rem;
  color: #71717a;
  font-variant-numeric: tabular-nums;
}

.hint {
  margin: 0.5rem 0 0;
  font-size: 0.75rem;
  color: #71717a;
}

.error {
  color: #b91c1c;
  font-size: 0.875rem;
}
</style>
