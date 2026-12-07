<script setup lang="ts">
import { ref } from 'vue'
import RunView from '@/views/RunView.vue'
import SuiteView from '@/views/SuiteView.vue'

const tab = ref<'run' | 'suite'>('run')
</script>

<template>
  <main :class="tab">
    <h1>Agent Evaluation</h1>

    <nav>
      <button type="button" :class="{ active: tab === 'run' }" @click="tab = 'run'">
        Single run
      </button>
      <button type="button" :class="{ active: tab === 'suite' }" @click="tab = 'suite'">
        Suite
      </button>
    </nav>

    <!-- Kept mounted rather than swapped: a suite takes minutes, and switching
         tabs must not abort one that is still running. -->
    <RunView v-show="tab === 'run'" />
    <SuiteView v-show="tab === 'suite'" />
  </main>
</template>

<style scoped>
main {
  margin: 3rem auto;
  padding: 0 1rem;
  font-family: system-ui, sans-serif;
}

main.run {
  max-width: 32rem;
}

main.suite {
  max-width: 72rem;
}

h1 {
  font-size: 1.25rem;
  margin: 0 0 1rem;
}

nav {
  display: flex;
  gap: 0.25rem;
  border-bottom: 1px solid #e4e4e7;
  margin-bottom: 1.5rem;
}

nav button {
  font: inherit;
  font-size: 0.875rem;
  padding: 0.5rem 0.875rem;
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 0.25rem 0.25rem 0 0;
  background: none;
  color: #52525b;
  cursor: pointer;
  margin-bottom: -1px;
}

nav button.active {
  border-color: #e4e4e7;
  background: #fff;
  color: #18181b;
  font-weight: 600;
}
</style>
