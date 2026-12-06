<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  fetchModels,
  fetchTools,
  streamAgent,
  type AgentModel,
  type AgentRunResult,
  type AgentTool,
} from '@/api/client'

interface Activity {
  tool: string
  builtIn: boolean
  durationMs: number | null
  isError: boolean
}

const input = ref('')
const model = ref('')
const models = ref<AgentModel[]>([])

const tools = ref<AgentTool[]>([])
const selectedTools = ref<string[]>([])

const loading = ref(false)
const output = ref('')
const activity = ref<Activity[]>([])
const result = ref<AgentRunResult | null>(null)
const error = ref<string | null>(null)

let inFlight: AbortController | null = null

// The backend owns both catalogues, so the pickers are populated from it
// rather than from hardcoded lists that could drift out of sync.
onMounted(async () => {
  try {
    const [loadedModels, loadedTools] = await Promise.all([fetchModels(), fetchTools()])

    models.value = loadedModels
    model.value = loadedModels[0]?.id ?? ''
    tools.value = loadedTools
    selectedTools.value = loadedTools.map((tool) => tool.id)
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not load catalogues'
  }
})

async function submit() {
  loading.value = true
  output.value = ''
  activity.value = []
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
      },
      (event) => {
        switch (event.type) {
          case 'output.delta':
            output.value += event.text
            break
          case 'tool.started':
            activity.value.push({
              tool: event.tool,
              builtIn: event.builtIn,
              durationMs: null,
              isError: false,
            })
            break
          case 'tool.completed':
            finish(event.tool, event.durationMs, event.isError)
            break
          case 'run.completed':
            result.value = event.data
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
  const entry = activity.value.find((item) => item.tool === tool && item.durationMs === null)
  if (entry) Object.assign(entry, { durationMs, isError })
}

function cancel() {
  inFlight?.abort()
}
</script>

<template>
  <main>
    <h1>Agent Run</h1>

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

      <div class="actions">
        <button type="submit" :disabled="loading || !input.trim()">
          {{ loading ? 'Running…' : 'Run agent' }}
        </button>
        <button v-if="loading" type="button" @click="cancel">Cancel</button>
      </div>
    </form>

    <ul v-if="activity.length" class="activity">
      <li v-for="(item, index) in activity" :key="`${item.tool}-${index}`">
        {{ item.tool }}<span v-if="item.builtIn"> (built-in)</span>
        <span v-if="item.durationMs === null">…</span>
        <span v-else :class="{ error: item.isError }"> {{ item.durationMs }}ms</span>
      </li>
    </ul>

    <pre v-if="output" class="output">{{ output }}<span v-if="loading" class="caret" /></pre>
    <pre v-if="result" class="result">{{ result }}</pre>
    <p v-if="error" class="error">{{ error }}</p>
  </main>
</template>

<style scoped>
main {
  max-width: 32rem;
  margin: 3rem auto;
  padding: 0 1rem;
  font-family: system-ui, sans-serif;
}

form {
  display: grid;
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

.actions {
  display: grid;
  grid-auto-flow: column;
  justify-content: start;
  gap: 0.5rem;
}

.activity {
  margin: 1.5rem 0 0;
  padding-left: 1.25rem;
  font-size: 0.875rem;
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
