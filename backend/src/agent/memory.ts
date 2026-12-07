import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

export interface AgentMemory {
  id: string;
  label: string;
}

export type AgentMemorySummary = AgentMemory;

// The fourth axis of a configuration, after the model, the tool selection and
// the skill selection. Each id is a file under `backend/eval-memories` holding
// §-delimited entries, which are pinned into the harness' MEMORY.md before a
// run — see publishMemory.
export const AGENT_MEMORIES: readonly AgentMemory[] = [
  { id: 'support-desk-policy', label: 'Support desk policy' },
];

export const AGENT_MEMORY_IDS: readonly string[] = AGENT_MEMORIES.map(
  (memory) => memory.id,
);

export function agentMemoryCatalogue(): AgentMemorySummary[] {
  return AGENT_MEMORIES.map(({ id, label }) => ({ id, label }));
}

// tools/memory_tool_store.py:26. Entries are one store joined by this, not a
// list of lines: prose written without it parses as a single oversized entry,
// which the store then refuses to add to for the rest of its life (#10877).
const ENTRY_DELIMITER = '\n§\n';

// MemoryStore's constructor defaults (memory_tool_store.py:188). Over the cap
// the file still loads and only logs, so a fixture that outgrew it would ride
// in the prompt with nothing to show it had.
const MEMORY_CHAR_LIMIT = 2_200;
const USER_CHAR_LIMIT = 1_375;

// Both inject, each through its own block (system_prompt.py:553 loops over
// memory_enabled/user_profile_enabled). The axis owns MEMORY.md; USER.md is
// pinned empty because an arm that does not ask for memory must not get the
// host's profile either.
const MEMORY_FILE = 'MEMORY.md';
const USER_FILE = 'USER.md';

const LIMITS: Record<string, number> = {
  [MEMORY_FILE]: MEMORY_CHAR_LIMIT,
  [USER_FILE]: USER_CHAR_LIMIT,
};

// ~/.hermes/memories is not relocatable: get_memory_dir() is
// get_hermes_home()/"memories" with no config key (tools/memory_tool.py:38),
// the same trap as get_skills_dir(). So this is the user's own memory store,
// and it is derived from the config path rather than configured separately.
export interface HermesMemoryTarget {
  memoryDir: string;
}

// Written before every run, so the arm's memory is enforced rather than
// assumed. Unlike publishSkills this touches no config key at all: the
// `memory` toolset stays off for every arm, which is what makes the axis
// read-only.
//
// Leaving the toolset off is not enough on its own, and that is the whole
// reason this exists. api_server builds its AIAgent without `skip_memory`
// (gateway/platforms/api_server.py:2228), so the store is always built and
// load_from_disk always runs; injection is gated on the store existing, not on
// the toolset (system_prompt.py:553). Whatever is in these two files joins
// every arm of every suite otherwise.
export function publishMemory(
  target: HermesMemoryTarget,
  memories: readonly string[],
): void {
  pin(target, MEMORY_FILE, entriesFor(memories));
  pin(target, USER_FILE, '');
}

// The snapshot is frozen at load, not read live (format_for_system_prompt), so
// this has to land before the run starts — the ordering runExclusive already
// has. Safe to write between runs because api_server builds a fresh agent per
// request and the backend sends no session_id, so there is no checked-out
// agent still holding an older snapshot.
//
// No backup, deliberately, unlike publishSkills' treatment of config.yaml.
// Every run derives this file from the request, so there is nothing here worth
// preserving between runs — and the one thing a backup could protect, a store
// the user filled themselves, it protected badly: see LIMITS.md §4. An
// earlier version recorded its own fixture as the user's memory, because
// "already backed up" cannot be inferred from a backup existing when the file
// may not have existed either.
function pin(target: HermesMemoryTarget, name: string, content: string): void {
  const path = join(target.memoryDir, name);
  const exists = existsSync(path);

  // Nothing to neutralise and nothing to add: leave the user's directory as we
  // found it rather than creating an empty file in it.
  if (!exists && !content) return;
  if (exists && readFileSync(path, 'utf8') === content) return;

  if (content.length > LIMITS[name]) {
    throw new Error(
      `${name} fixture is ${content.length} chars, over the store's ${LIMITS[name]} limit`,
    );
  }

  mkdirSync(target.memoryDir, { recursive: true });
  // Hermes reads this file from another process. It locks a separate .lock
  // file precisely so the file itself can be replaced atomically, so the swap
  // is a rename: a torn read would be a run scored against half a fixture.
  const temporary = `${path}.eval-tmp`;
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

export function fixtureDir(): string {
  // dist/agent/memory.js and src/agent/memory.ts are both two levels under the
  // package root, so the fixtures resolve the same built or from source.
  return join(import.meta.dirname, '..', '..', 'eval-memories');
}

export function defaultMemoryDir(configPath: string): string {
  return join(dirname(configPath), 'memories');
}

// Selected fixtures as one store. Ordered by the catalogue rather than by the
// request, so two arms naming the same ids in a different order pin the same
// bytes and the idempotence check in `pin` still holds.
function entriesFor(memories: readonly string[]): string {
  return AGENT_MEMORY_IDS.filter((id) => memories.includes(id))
    .flatMap((id) => readEntries(id))
    .join(ENTRY_DELIMITER);
}

function readEntries(id: string): string[] {
  return readFileSync(join(fixtureDir(), `${id}.md`), 'utf8')
    .split(ENTRY_DELIMITER)
    .map((entry) => entry.trim())
    .filter(Boolean);
}
