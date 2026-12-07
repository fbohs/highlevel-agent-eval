import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSkillsDir, fixtureDir, publishSkills } from './skills.js';

// Shaped like the real ~/.hermes/config.yaml, which is 2,000 lines of
// commented defaults, and carries every trap in it:
//
//   - a second `api_server:` key under a different parent, which a search by
//     name alone would patch instead,
//   - standalone comment blocks at column 0 inside a mapping, which decide
//     where one block ends,
//   - trailing comments and two-space comment gutters,
//   - a flow sequence, and a key whose value is an empty flow sequence.
const CONFIG = `# Hermes Agent CLI Configuration
_config_version: 56

gateway:
  api_server:
    max_concurrent_runs: 10
    history_tool_output_max_chars: 0

database:
  journal_mode: "wal"  # Supported values: "wal", "delete"

skills:
  # Nudge the agent to create skills after complex tasks.
  # Set to 0 to disable.
  creation_nudge_interval: 15

  # external_dirs:
  #   - ~/.agents/skills

# =============================================================================
# Agent Behavior
# =============================================================================
agent:
  max_turns: 500

platform_toolsets:
  cli: []
  telegram: [hermes-telegram]
  api_server:
    - eval_tools
  # Plugin platforms need no row.

mcp_servers:
  eval_tools:
    command: "node"
    supports_parallel_tool_calls: true
`;

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'hermes-home-'));
  const configPath = join(home, 'config.yaml');
  writeFileSync(configPath, CONFIG);

  for (const relative of ['loose-skill', 'category/filed-skill']) {
    mkdirSync(join(home, 'skills', relative), { recursive: true });
    writeFileSync(join(home, 'skills', relative, 'SKILL.md'), '# x\n');
  }

  return {
    configPath,
    target: { configPath, skillsDir: defaultSkillsDir(configPath) },
  };
}

const read = (configPath: string) => readFileSync(configPath, 'utf8');

// Lines present in one version and not the other, either way round.
function changed(before: string, after: string): string[] {
  const start = before.split('\n');
  const end = after.split('\n');

  return [
    ...end.filter((line) => !start.includes(line)),
    ...start.filter((line) => !end.includes(line)),
  ].filter((line) => line.trim());
}

describe('publishSkills', () => {
  it('turns the skills toolset on by naming it alongside eval_tools', () => {
    const { configPath, target } = setup();

    publishSkills(target, ['order-ledger-conventions']);

    // An explicit list means named keys only, with no composite expansion, so
    // `skills` has to be named or Hermes' own skill index comes back empty.
    expect(read(configPath)).toContain(
      'platform_toolsets:\n  cli: []\n  telegram: [hermes-telegram]\n  api_server:\n    - eval_tools\n    - skills\n  # Plugin platforms need no row.',
    );
  });

  it('patches the key under platform_toolsets, not the one under gateway', () => {
    const { configPath, target } = setup();

    publishSkills(target, ['order-ledger-conventions']);

    // `api_server` appears twice in the real file under different parents, and
    // a search by name alone would rewrite the gateway's concurrency block.
    expect(read(configPath)).toContain(
      'gateway:\n  api_server:\n    max_concurrent_runs: 10',
    );
  });

  it('changes only the lines it owns', () => {
    const { configPath, target } = setup();

    publishSkills(target, ['order-ledger-conventions']);

    // The bar for rewriting a user's global config. A YAML round-trip instead
    // of a line patch rewrote 1,431 lines of the real 2,122-line file: it
    // re-indents a standalone comment block into the mapping above it, so the
    // comment reads as documenting a different key.
    const diff = changed(CONFIG, read(configPath));
    expect(diff).toEqual([
      '  platform_disabled:',
      '    api_server:',
      '      - filed-skill',
      '      - loose-skill',
      '  external_dirs:',
      `    - ${fixtureDir()}`,
      '  creation_nudge_interval: 0',
      '    - skills',
      '  creation_nudge_interval: 15',
    ]);
  });

  it("keeps the host's own skills out of the eval's index, nested ones included", () => {
    const { configPath, target } = setup();

    publishSkills(target, ['order-ledger-conventions']);

    // ~/.hermes/skills is not relocatable, so without this the axis would
    // measure whatever the host happens to have installed. Skills are filed
    // one level deeper under a category directory, hence the recursive walk.
    expect(read(configPath)).toContain(
      '  platform_disabled:\n    api_server:\n      - filed-skill\n      - loose-skill\n',
    );
  });

  it('disables a fixture skill the arm did not select', () => {
    const { configPath, target } = setup();

    // Hermes indexes an external directory whole, so a narrower selection is
    // only real because the unselected names are disabled too.
    publishSkills(target, []);
    publishSkills(target, ['order-ledger-conventions']);

    expect(read(configPath)).not.toContain('- order-ledger-conventions');
  });

  it('goes back to eval_tools alone when the arm has no skills', () => {
    const { configPath, target } = setup();

    publishSkills(target, ['order-ledger-conventions']);
    publishSkills(target, []);

    expect(read(configPath)).toContain('  api_server:\n    - eval_tools\n  #');
    // The skills keys stay: they are inert without the skills tools, and
    // deleting a key we did not create is not ours to do.
    expect(read(configPath)).toContain('external_dirs');
  });

  it('is idempotent, so a suite on one arm writes once', () => {
    const { configPath, target } = setup();

    publishSkills(target, ['order-ledger-conventions']);
    const once = read(configPath);
    publishSkills(target, ['order-ledger-conventions']);

    expect(read(configPath)).toBe(once);
  });

  it('backs the original up once, before the first write', () => {
    const { configPath, target } = setup();

    publishSkills(target, ['order-ledger-conventions']);
    publishSkills(target, []);

    // Refreshed per write it would be a copy of our own last patch rather than
    // the file as the user left it.
    expect(read(`${configPath}.eval-backup`)).toBe(CONFIG);
  });
});
