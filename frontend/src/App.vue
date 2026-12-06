<script setup lang="ts">
import { ref } from 'vue'
import { runAgent, type AgentRunResult } from '@/api/client'

const input = ref('')
const model = ref('')
const skills = ref('')
const memory = ref(false)

const loading = ref(false)
const result = ref<AgentRunResult | null>(null)
const error = ref<string | null>(null)

async function submit() {
  loading.value = true
  result.value = null
  error.value = null

  try {
    result.value = await runAgent({
      input: input.value,
      config: {
        ...(model.value ? { model: model.value } : {}),
        ...(skills.value ? { skills: skills.value.split(',').map((s) => s.trim()) } : {}),
        memory: memory.value,
      },
    })
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Unknown error'
  } finally {
    loading.value = false
  }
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
        <input v-model="model" placeholder="claude-opus-5" />
      </label>

      <label>
        Skills
        <input v-model="skills" placeholder="search, calculator" />
      </label>

      <label class="inline">
        <input v-model="memory" type="checkbox" />
        Memory enabled
      </label>

      <button type="submit" :disabled="loading || !input.trim()">
        {{ loading ? 'Running…' : 'Run agent' }}
      </button>
    </form>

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

label.inline {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

input,
textarea,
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

.result {
  background: #f4f4f5;
  padding: 1rem;
  overflow-x: auto;
}

.error {
  color: #b91c1c;
}
</style>
