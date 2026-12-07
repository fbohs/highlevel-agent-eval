<script setup lang="ts">
import { computed } from 'vue'
import type { EvalConfig, EvalTask, RunStatus, SuiteRun } from '@/api/eval'

const props = defineProps<{
  tasks: EvalTask[]
  configs: EvalConfig[]
  repeats: number
  runs: SuiteRun[]
  selected: SuiteRun | null
}>()

const emit = defineEmits<{ select: [run: SuiteRun] }>()

const GLYPH: Record<RunStatus, string> = { passed: '✓', failed: '✗', error: '!' }

const byCell = computed(() => {
  const index = new Map<string, SuiteRun[]>()

  for (const run of props.runs) {
    const key = `${run.taskId}|${run.configId}`
    const cell = index.get(key)

    if (cell) cell.push(run)
    else index.set(key, [run])
  }

  return index
})

// A slot per repeat, filled as runs arrive, so the shape of the suite is
// visible from the start instead of growing a column at a time.
function slots(taskId: string, configId: string): (SuiteRun | null)[] {
  const done = byCell.value.get(`${taskId}|${configId}`) ?? []
  const length = Math.max(props.repeats, done.length)

  return Array.from({ length }, (_unused, index) => done[index] ?? null)
}

function title(run: SuiteRun): string {
  if (run.status === 'error') return `error: ${run.error?.message ?? 'unknown'}`

  const failed = run.checks.filter((check) => !check.pass)
  return failed.length ? `failed: ${failed.map((check) => check.kind).join(', ')}` : 'passed'
}

const isSelected = (run: SuiteRun) =>
  props.selected?.taskId === run.taskId &&
  props.selected?.configId === run.configId &&
  props.selected?.rep === run.rep
</script>

<template>
  <div class="scroll">
    <table class="matrix">
      <thead>
        <tr>
          <th class="task">Task</th>
          <th v-for="config in configs" :key="config.id">{{ config.label }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="task in tasks" :key="task.id">
          <th class="task">{{ task.label }}</th>
          <td v-for="config in configs" :key="config.id">
            <button
              v-for="(run, index) in slots(task.id, config.id)"
              :key="index"
              type="button"
              class="slot"
              :class="run ? [run.status, { selected: isSelected(run) }] : 'pending'"
              :disabled="!run"
              :title="run ? title(run) : 'not run yet'"
              @click="run && emit('select', run)"
            >
              {{ run ? GLYPH[run.status] : '·' }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
/* Task names do not wrap, so a narrow window scrolls the table rather than the
   page. */
.scroll {
  overflow-x: auto;
}

.matrix {
  border-collapse: collapse;
  font-size: 0.8125rem;
  width: 100%;
}

th,
td {
  border: 1px solid #e4e4e7;
  padding: 0.25rem 0.5rem;
  text-align: center;
}

thead th {
  background: #fafafa;
  font-weight: 600;
}

th.task {
  text-align: left;
  font-weight: 400;
  white-space: nowrap;
}

.slot {
  font: inherit;
  width: 1.5rem;
  height: 1.5rem;
  margin: 0 0.0625rem;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 0.1875rem;
  cursor: pointer;
  background: #f4f4f5;
  color: #a1a1aa;
}

.slot:disabled {
  cursor: default;
}

.slot.passed {
  background: #dcfce7;
  color: #15803d;
}

.slot.failed {
  background: #fee2e2;
  color: #b91c1c;
}

.slot.error {
  background: #fef3c7;
  color: #a16207;
}

.slot.selected {
  border-color: #18181b;
}
</style>
