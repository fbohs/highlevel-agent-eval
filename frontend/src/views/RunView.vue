<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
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

const loading = ref(false)
const output = ref('')
const spans = ref<TraceSpan[]>([])
const result = ref<AgentRunResult | null>(null)
const error = ref<string | null>(null)

let inFlight: AbortController | null = null

// The backend owns both catalogues, so the pickers are populated from it
// rather than from hardcoded lists that could drift out of sync.
onMounted(async () => {
  try {
    const [loadedModels, loadedTools, loadedSkills] = await Promise.all([
      fetchModels(),
      fetchTools(),
      fetchSkills(),
    ])

    models.value = loadedModels
    model.value = loadedModels[0]?.id ?? ''
    tools.value = loadedTools
    selectedTools.value = loadedTools.map((tool) => tool.id)
    skills.value = loadedSkills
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
          Selecting any skill turns on Hermes' skills toolset for the run, which rewrites one key
          in its config. The suite's own arms set this themselves — it is part of the configuration
          being compared, not a choice there.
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

form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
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
}

summary {
  cursor: pointer;
  color: #52525b;
}

.output,
.result {
  background: #f4f4f5;
  padding: 1rem;
  overflow-x: auto;
}

.output {
  white-space: pre-wrap;
  /* pre-wrap breaks on spaces only, and an answer can carry a long unbroken
     token — a url, an id. */
  overflow-wrap: anywhere;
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
