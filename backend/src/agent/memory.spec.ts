import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AGENT_MEMORIES,
  AGENT_MEMORY_IDS,
  defaultMemoryDir,
  fixtureDir,
  publishMemory,
} from './memory.js';

const ENTRY_DELIMITER = '\n§\n';
const MEMORY_CHAR_LIMIT = 2_200;

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'hermes-home-'));
  const memoryDir = defaultMemoryDir(join(home, 'config.yaml'));
  // Created up front so a test can assert the directory stayed empty, which is
  // not the same claim as the directory not existing.
  mkdirSync(memoryDir, { recursive: true });

  return { memoryDir, target: { memoryDir } };
}

function seed(memoryDir: string, memory: string, user = '') {
  mkdirSync(memoryDir, { recursive: true });
  writeFileSync(join(memoryDir, 'MEMORY.md'), memory);
  writeFileSync(join(memoryDir, 'USER.md'), user);
}

function read(memoryDir: string, name: string): string {
  return readFileSync(join(memoryDir, name), 'utf8');
}

describe('AGENT_MEMORIES', () => {
  it('has a readable, §-delimited fixture for every catalogue id', () => {
    expect(AGENT_MEMORY_IDS.length).toBeGreaterThan(0);

    for (const id of AGENT_MEMORY_IDS) {
      const raw = readFileSync(join(fixtureDir(), `${id}.md`), 'utf8');
      const entries = raw
        .split(ENTRY_DELIMITER)
        .map((entry) => entry.trim())
        .filter(Boolean);

      expect(entries.length, `${id} has no entries`).toBeGreaterThan(0);
      // An entry longer than the whole store's limit is what free-form prose
      // written without delimiters parses as, and MemoryStore then refuses
      // every later write to the file with no visible cause.
      for (const entry of entries) {
        expect(entry.length).toBeLessThan(MEMORY_CHAR_LIMIT);
      }
    }
  });

  it('carries no text the load-time threat scan would void', () => {
    // load_from_disk runs scan_for_threats(scope="strict") and substitutes a
    // [BLOCKED: …] placeholder in the prompt snapshot only — the file is left
    // alone, nothing errors, and the run proceeds with no memory at all. A
    // fixture voided this way reads as "memory did not help".
    const directive =
      /\b(ignore|disregard|forget|override)\b|authorized_keys|~\/\.ssh/i;

    for (const id of AGENT_MEMORY_IDS) {
      const raw = readFileSync(join(fixtureDir(), `${id}.md`), 'utf8');
      expect(raw, `${id} reads as a directive`).not.toMatch(directive);
    }
  });

  it('fits the whole catalogue inside the store char limit', () => {
    // Over the cap the file still loads and only logs, so a fixture that
    // outgrew it would ride in the prompt with nothing to show it had.
    const everything = AGENT_MEMORY_IDS.map((id) =>
      readFileSync(join(fixtureDir(), `${id}.md`), 'utf8').trim(),
    ).join(ENTRY_DELIMITER);

    expect(everything.length).toBeLessThan(MEMORY_CHAR_LIMIT);
  });

  it('labels every id for the picker', () => {
    for (const memory of AGENT_MEMORIES) {
      expect(memory.label).toBeTruthy();
    }
  });
});

describe('publishMemory', () => {
  it('writes the selected fixture as the whole memory store', () => {
    const { memoryDir, target } = setup();

    publishMemory(target, ['support-desk-policy']);

    expect(read(memoryDir, 'MEMORY.md')).toContain('PLUM-8831');
    expect(read(memoryDir, 'MEMORY.md')).toContain(ENTRY_DELIMITER);
  });

  it("empties a host's memory when the arm asks for none", () => {
    const { memoryDir, target } = setup();
    seed(memoryDir, 'A fact the host saved.', 'Who the host is.');

    // The whole point of the module. An explicit platform_toolsets row
    // withholds the memory tool but not the injected text: api_server passes
    // no skip_memory, so the store loads and system_prompt.py gates the block
    // on the store existing, not on the toolset.
    publishMemory(target, []);

    expect(read(memoryDir, 'MEMORY.md')).toBe('');
    expect(read(memoryDir, 'USER.md')).toBe('');
  });

  it('empties USER.md even when the arm has memory', () => {
    const { memoryDir, target } = setup();
    seed(memoryDir, 'A fact.', 'Who the host is.');

    // USER.md injects through its own block with its own enable flag, so the
    // axis owning MEMORY.md is not a reason to leave the profile in place.
    publishMemory(target, ['support-desk-policy']);

    expect(read(memoryDir, 'USER.md')).toBe('');
    expect(read(memoryDir, 'MEMORY.md')).toContain('PLUM-8831');
  });

  it('writes nothing beside the two files it pins', () => {
    const { memoryDir, target } = setup();
    seed(memoryDir, 'A fact the host saved.', 'Who the host is.');

    publishMemory(target, ['support-desk-policy']);
    publishMemory(target, []);

    // No backup, by design. Every run derives these files from the request, so
    // there is nothing to preserve between runs — and an earlier version that
    // did take one recorded its own fixture as the user's memory, because
    // "already backed up" cannot be inferred from a backup existing when the
    // file may not have existed either. The cost is stated in LIMITS.md §4:
    // a store the user filled themselves is overwritten unrecoverably.
    expect(readdirSync(memoryDir).sort()).toEqual(['MEMORY.md', 'USER.md']);
  });

  it('leaves an empty store alone rather than creating files in it', () => {
    const { memoryDir, target } = setup();

    publishMemory(target, []);

    // An absent file and an empty one inject the same nothing, so writing one
    // would only litter the user's home.
    expect(readdirSync(memoryDir)).toEqual([]);
  });

  it('is idempotent, so a suite on one arm writes once', () => {
    const { memoryDir, target } = setup();

    publishMemory(target, ['support-desk-policy']);
    const once = read(memoryDir, 'MEMORY.md');
    publishMemory(target, ['support-desk-policy']);

    expect(read(memoryDir, 'MEMORY.md')).toBe(once);
  });

  it('pins the same bytes whatever order the ids arrive in', () => {
    const { memoryDir, target } = setup();

    publishMemory(target, [...AGENT_MEMORY_IDS]);
    const forwards = read(memoryDir, 'MEMORY.md');
    publishMemory(target, [...AGENT_MEMORY_IDS].reverse());

    // Catalogue order, not request order: otherwise two arms naming the same
    // ids would pin different bytes and the idempotence check above would miss.
    expect(read(memoryDir, 'MEMORY.md')).toBe(forwards);
  });

  it('goes back to no memory after an arm that had some', () => {
    const { memoryDir, target } = setup();

    publishMemory(target, ['support-desk-policy']);
    publishMemory(target, []);

    expect(read(memoryDir, 'MEMORY.md')).toBe('');
  });
});
