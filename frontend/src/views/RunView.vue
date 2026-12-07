<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  fetchMemories,
  fetchModels,
  fetchSkills,
  fetchTools,
  streamAgent,
  type AgentModel,
  type AgentRunResult,
  type AgentTool,
} from '@/api/client'
import TraceView from '@/components/TraceView.vue'
import { hydrateSpans, startSpan, type TraceSpan } from '@/components/trace'

const input = ref('')
const model = ref('')
const models = ref<AgentModel[]>([])

const tools = ref<AgentTool[]>([])
const selectedTools = ref<string[]>([])

const skills = ref<AgentTool[]>([])
// Unselected by default, the inverse of tools: enabling the skills toolset
// changes the system prompt Hermes injects, so a plain run should not get it
// without asking.
const selectedSkills = ref<string[]>([])

const memories = ref<AgentTool[]>([])
// Unselected by default for a blunter reason than skills: selecting nothing
// pins Hermes' memory store empty, and that is what keeps a run from quietly
// inheriting whatever the host has saved there.
const selectedMemories = ref<string[]>([])

const loading = ref(false)
const output = ref('')
const spans = ref<TraceSpan[]>([])
const result = ref<AgentRunResult | null>(null)
const error = ref<string | null>(null)

let inFlight: AbortController | null = null

// The backend owns every catalogue, so the pickers are populated from it
// rather than from hardcoded lists that could drift out of sync.
onMounted(async () => {
  try {
    const [loadedModels, loadedTools, loadedSkills, loadedMemories] = await Promise.all([
      fetchModels(),
      fetchTools(),
      fetchSkills(),
      fetchMemories(),
    ])

    models.value = loadedModels
    model.value = loadedModels[0]?.id ?? ''
    tools.value = loadedTools
    selectedTools.value = loadedTools.map((tool) => tool.id)
    skills.value = loadedSkills
    memories.value = loadedMemories
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not load catalogues'
  }
})

async function submit() {
  loading.value = true
  output.value = ''
  spans.value = []
  result.value = null
  error.value = null

  inFlight = new AbortController()

  try {
    await streamAgent(
      {
        input: input.value,
        ...(model.value ? { model: model.value } : {}),
        // Always sent: an empty selection is meaningful, so it must not be
        // confused with "omitted", which enables every tool.
        tools: selectedTools.value,
        skills: selectedSkills.value,
        memories: selectedMemories.value,
      },
      (event) => {
        switch (event.type) {
          case 'output.delta':
            output.value += event.text
            break
          case 'tool.started':
            spans.value.push(startSpan(event.tool, event.builtIn))
            break
          case 'tool.completed':
            finish(event.tool, event.durationMs, event.isError)
            break
          case 'run.completed':
            result.value = event.data
            spans.value = hydrateSpans(spans.value, event.data)
            // The terminal frame is authoritative; deltas are a preview of it.
            output.value = event.data.output
            break
          case 'run.failed':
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
  }
}

function finish(tool: string, durationMs: number, isError: boolean) {
  const span = spans.value.find((item) => item.tool === tool && item.durationMs === null)
  if (span) Object.assign(span, { durationMs, isError })
}

function cancel() {
  inFlight?.abort()
}
</script>

<template>
  <section class="run">
    <h2>Single run</h2>

    <form @submit.prevent="submit">
      <label>
        Input
        <textarea v-model="input" rows="4" required placeholder="Ask the agent something" />
      </label>

      <label>
        Model
        <select v-model="model" :disabled="!models.length">
          <option v-for="option in models" :key="option.id" :value="option.id">
            {{ option.label }}
          </option>
        </select>
      </label>

      <fieldset :disabled="!tools.length">
        <legend>Tools</legend>
        <label v-for="tool in tools" :key="tool.id" class="tool">
          <input v-model="selectedTools" type="checkbox" :value="tool.id" />
          {{ tool.label }}
        </label>
      </fieldset>

      <fieldset :disabled="!skills.length">
        <legend>Skills</legend>
        <label v-for="skill in skills" :key="skill.id" class="tool">
          <input v-model="selectedSkills" type="checkbox" :value="skill.id" />
          {{ skill.label }}
        </label>
        <p class="aside">
          Selecting any skill turns on Hermes' skills toolset for the run, which rewrites one key in
          its config.
        </p>
      </fieldset>

      <fieldset :disabled="!memories.length">
        <legend>Memory</legend>
        <label v-for="memory in memories" :key="memory.id" class="tool">
          <input v-model="selectedMemories" type="checkbox" :value="memory.id" />
          {{ memory.label }}
        </label>
        <p class="aside">
          Read-only: the agent is given these notes, and has no tool to write one. Selecting none
          pins Hermes' memory store empty for the run — Hermes injects whatever is in it whether or
          not the memory toolset is on, so leaving it alone would hand the run the host's own saved
          facts.
        </p>
      </fieldset>

      <div class="actions">
        <button type="submit" :disabled="loading || !input.trim()">
          {{ loading ? 'Running…' : 'Run agent' }}
        </button>
        <button v-if="loading" type="button" @click="cancel">Cancel</button>
      </div>
    </form>

    <TraceView
      v-if="spans.length || result"
      :spans="spans"
      :model="result?.model ?? model"
      :running="loading"
      :result="result"
    />

    <pre v-if="output" class="output">{{ output }}<span v-if="loading" class="caret" /></pre>

    <details v-if="result">
      <summary>Raw run</summary>
      <pre class="result">{{ result }}</pre>
    </details>
    <p v-if="error" class="error">{{ error }}</p>
  </section>
</template>

<style scoped>
/* A grid item defaults to min-width: auto, so one long unbroken line — the raw
   run's JSON — would size the track to its content and stretch the whole view
   past the viewport. minmax(0, 1fr) caps the track so the overflow stays inside
   the element that has it. */
.run {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
}

/* The page is as wide as the suite's, so the form is capped rather than
   stretched: a text field the width of a comparison matrix is unreadable. */
form {
  display: grid;
  grid-template-columns: minmax(0, 34rem);
  gap: 1rem;
}

label {
  display: grid;
  gap: 0.25rem;
  font-size: 0.875rem;
}

input,
textarea,
select,
button {
  font: inherit;
  padding: 0.5rem;
}

button {
  cursor: pointer;
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.6;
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

.tool {
  grid-auto-flow: column;
  justify-content: start;
  align-items: center;
  gap: 0.5rem;
}

.aside {
  margin: 0.375rem 0 0;
  font-size: 0.75rem;
  color: #71717a;
  max-width: 32rem;
}

.actions {
  display: grid;
  grid-auto-flow: column;
  justify-content: start;
  gap: 0.5rem;
}

details {
  margin-top: 1rem;
  font-size: 0.875rem;
  /* The raw run's JSON is one long unbroken line. minmax(0, 1fr) caps the
     track, but a grid item still floors at its own min-content width unless
     told otherwise, and <details> is the item here — the <pre> that scrolls is
     a level below it. Without this the item outgrows the track and the page
     scrolls sideways instead of the <pre>. */
  min-width: 0;
}

summary {
  cursor: pointer;
  color: #52525b;
}

.output,
.result {
  background: #f4f4f5;
  padding: 1rem;
  /* Both wrap rather than scroll. pre-wrap breaks on spaces only, and both of
     these carry long unbroken tokens — a url or an id in an answer, a single
     JSON line in the raw run — so anywhere is what actually keeps them inside
     the column. */
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow-x: auto;
}

.caret {
  display: inline-block;
  width: 0.5rem;
  height: 1em;
  vertical-align: text-bottom;
  background: #52525b;
  animation: blink 1s step-end infinite;
}

@keyframes blink {
  50% {
    opacity: 0;
  }
}

.error {
  color: #b91c1c;
}
</style>
