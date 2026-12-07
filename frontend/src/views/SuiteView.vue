<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  fetchMemories,
  fetchModels,
  fetchSkills,
  fetchTools,
  type AgentModel,
  type AgentTool,
} from '@/api/client'
import {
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

// The arms. Every other selection below is shared by all of them, so a
// head-to-head differs in the model and nothing else.
const models = ref<AgentModel[]>([])
const selectedModels = ref<string[]>([])

// The three context axes, selected exactly as a single run selects them —
// including the defaults, which are not symmetrical: tools start on, skills
// and memory start off.
const tools = ref<AgentTool[]>([])
const selectedTools = ref<string[]>([])
const skills = ref<AgentTool[]>([])
const selectedSkills = ref<string[]>([])
const memories = ref<AgentTool[]>([])
const selectedMemories = ref<string[]>([])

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
    const [loadedTasks, loadedModels, loadedTools, loadedSkills, loadedMemories] =
      await Promise.all([
        fetchEvalTasks(),
        fetchModels(),
        fetchTools(),
        fetchSkills(),
        fetchMemories(),
      ])

    tasks.value = loadedTasks
    models.value = loadedModels
    // Every model, because a comparison of one arm is not a comparison.
    selectedModels.value = loadedModels.map((model) => model.id)
    tools.value = loadedTools
    selectedTools.value = loadedTools.map((tool) => tool.id)
    skills.value = loadedSkills
    memories.value = loadedMemories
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

const planned = computed(() => selectedModels.value.length * tasks.value.length * repeats.value)

// What the next suite would run, so the matrix has its shape before the first
// result arrives. The same objects the backend builds, derived from the form.
const plannedConfigs = computed<EvalConfig[]>(() =>
  selectedModels.value.flatMap((id) => {
    const model = models.value.find((option) => option.id === id)
    return model
      ? [
          {
            id: model.id,
            label: model.label,
            model: model.id,
            tools: [...selectedTools.value],
            skills: [...selectedSkills.value],
            memories: [...selectedMemories.value],
          },
        ]
      : []
  }),
)

// A suite pins what it ran, so the matrix follows the suite once there is one
// and the form only governs the next one.
const shownTasks = computed(() =>
  suite.value
    ? suite.value.taskIds.flatMap((id) => tasks.value.filter((task) => task.id === id))
    : tasks.value,
)

// A suite carries its own arms: they were built from the request, not picked
// from a catalogue this view could look them up in. Suites recorded before
// that have only ids, and showing the id alone is the honest fallback — the
// arm it names no longer exists here.
const shownConfigs = computed<EvalConfig[]>(() => {
  if (!suite.value) return plannedConfigs.value

  return (
    suite.value.configs ??
    suite.value.configIds.map((id) => ({
      id,
      label: id,
      model: id,
      tools: [],
      skills: [],
      memories: [],
    }))
  )
})

const taskOf = (run: SuiteRun) => tasks.value.find((task) => task.id === run.taskId) ?? null
const configOf = (run: SuiteRun) =>
  shownConfigs.value.find((config) => config.id === run.configId) ?? null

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
        models: selectedModels.value,
        // Always sent, all three: an empty selection is meaningful, so it must
        // not be confused with "omitted", which enables every tool.
        tools: selectedTools.value,
        skills: selectedSkills.value,
        memories: selectedMemories.value,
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
      <fieldset :disabled="!models.length || loading">
        <legend>Models</legend>
        <label v-for="option in models" :key="option.id" class="config">
          <input v-model="selectedModels" type="checkbox" :value="option.id" />
          {{ option.label }}
          <span class="axes">{{ option.id }}</span>
        </label>
        <p class="aside">
          One arm per model. Everything below is shared by every arm, so a head-to-head differs in
          the model and nothing else — which is what lets the sign test attribute a verdict. Asking
          what a skill or a memory is worth takes two suites, one with it on and one with it off.
        </p>
      </fieldset>

      <fieldset :disabled="!tools.length || loading">
        <legend>Tools</legend>
        <label v-for="tool in tools" :key="tool.id" class="config">
          <input v-model="selectedTools" type="checkbox" :value="tool.id" />
          {{ tool.label }}
        </label>
        <p class="aside">
          The two tasks that forbid tools still run with these enabled — what they measure is the
          agent choosing not to reach for one.
        </p>
      </fieldset>

      <fieldset :disabled="!skills.length || loading">
        <legend>Skills</legend>
        <label v-for="skill in skills" :key="skill.id" class="config">
          <input v-model="selectedSkills" type="checkbox" :value="skill.id" />
          {{ skill.label }}
        </label>
        <p class="aside">
          Selecting any skill turns on Hermes' skills toolset for every arm, which rewrites one key
          in its config. Six of the tasks turn on a convention stated only in the fixture skill, so
          with this off no arm can pass them.
        </p>
      </fieldset>

      <fieldset :disabled="!memories.length || loading">
        <legend>Memory</legend>
        <label v-for="memory in memories" :key="memory.id" class="config">
          <input v-model="selectedMemories" type="checkbox" :value="memory.id" />
          {{ memory.label }}
        </label>
        <p class="aside">
          Read-only: the agent is given these notes and has no tool to write one. Selecting none
          pins Hermes' memory store empty for every run, which is what keeps an arm from inheriting
          the host's own saved facts. Six of the tasks turn on a fact stated only here.
        </p>
      </fieldset>

      <label class="repeats">
        Repeats per task
        <input v-model.number="repeats" type="number" min="1" max="10" :disabled="loading" />
      </label>

      <div class="actions">
        <button type="submit" :disabled="loading || !selectedModels.length || !tasks.length">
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
