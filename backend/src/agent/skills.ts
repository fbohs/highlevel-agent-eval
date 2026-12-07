import {
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

export interface AgentSkill {
  id: string;
  label: string;
}

export type AgentSkillSummary = AgentSkill;

// The third axis of a configuration, after the model and the tool selection.
// Each id is a directory under `backend/eval-skills` holding a `SKILL.md`; the
// id has to equal the `name:` in that file's front matter, because that is the
// name Hermes indexes it under.
export const AGENT_SKILLS: readonly AgentSkill[] = [
  { id: 'order-ledger-conventions', label: 'Order ledger conventions' },
];

export const AGENT_SKILL_IDS: readonly string[] = AGENT_SKILLS.map(
  (skill) => skill.id,
);

export function agentSkillCatalogue(): AgentSkillSummary[] {
  return AGENT_SKILLS.map(({ id, label }) => ({ id, label }));
}

// Hermes' `skills` toolset is indivisible — skills_list, skill_view and
// skill_manage arrive together (tools/toolsets.py), and a bare tool name in
// `platform_toolsets` is ignored as an unknown toolset, so skill_manage cannot
// be withheld. It writes to ~/.hermes/skills, which every later skills-on run
// would then see in its index: cross-run state, and a run that created one is
// no more comparable than a bridged run. Refused rather than scored, same as
// the tool_search bridge.
export const SKILL_WRITE_TOOL = 'skill_manage';

export function skillWritesIn(toolsCalled: readonly string[]): string[] {
  return [...new Set(toolsCalled.filter((tool) => tool === SKILL_WRITE_TOOL))];
}

const TOOLSET_PLATFORM = 'api_server';
const EVAL_TOOLSET = 'eval_tools';
const SKILLS_TOOLSET = 'skills';
const BACKUP_SUFFIX = '.eval-backup';

// Hermes re-reads config.yaml per turn and folds a content digest into its
// cache key, so a rewrite between runs is picked up without a gateway restart.
// Only MCP server registration is startup-only.
export interface HermesConfigTarget {
  configPath: string;
  skillsDir: string;
}

// Written before every run whose desired state differs from the file, so the
// arm's skills setting is enforced the same way its tool selection is. Four
// keys, and no others: this is the user's global config.
//
// `skills` empty touches only the toolset list — the remaining keys are inert
// without the skills tools (agent/system_prompt.py returns an empty index
// unless one of them is in the tool list), so an off arm leaves whatever a
// previous on arm wrote rather than deleting keys it did not create.
//
// Patched line by line rather than through a YAML round-trip. The config is
// 2,000 lines of commented defaults, and re-emitting it from a parsed document
// rewrote 1,431 of them: trailing comments lose a space, blank lines between
// blocks vanish, and a standalone comment block gets re-indented into the
// mapping above it, so it reads as documenting a different key. A diff that
// large in a user's global config is indefensible when four keys changed.
export function publishSkills(
  target: HermesConfigTarget,
  skills: readonly string[],
): void {
  const source = readFileSync(target.configPath, 'utf8');
  const lines = source.split('\n');

  setBlockSeq(
    lines,
    ['platform_toolsets', TOOLSET_PLATFORM],
    toolsetsFor(skills),
  );

  if (skills.length) {
    setBlockSeq(lines, ['skills', 'external_dirs'], [fixtureDir()]);
    // Prompt text that changes every 15 tool iterations is not something a
    // comparison can carry.
    setScalar(lines, ['skills', 'creation_nudge_interval'], '0');
    // Two things at once, both by name:
    //
    // ~/.hermes/skills is not relocatable (hermes_constants.get_skills_dir is
    // HERMES_HOME/skills, with no config key), so the host's own skills would
    // otherwise join the index and the axis would measure them too.
    //
    // And Hermes indexes an external directory whole, so this is also the only
    // way a selection narrower than the whole fixture directory is enforced
    // rather than merely claimed. Verified against the live harness: a name
    // listed here is absent from skills_list whichever tier it came from.
    //
    // The row is scoped to the eval platform, so the host's other platforms
    // keep their skills. Hermes' own ESSENTIAL_SKILLS cannot be disabled and
    // still appear.
    const unselected = AGENT_SKILL_IDS.filter((id) => !skills.includes(id));
    setBlockSeq(
      lines,
      ['skills', 'platform_disabled', TOOLSET_PLATFORM],
      [...localSkillNames(target.skillsDir), ...unselected].sort(),
    );
  }

  const patched = lines.join('\n');
  if (patched === source) return;

  backUpOnce(target.configPath);
  // Hermes stats and reads this file from another process, so the swap is a
  // rename: a torn write would cost it every user override until the next
  // good one.
  const temporary = `${target.configPath}.eval-tmp`;
  writeFileSync(temporary, patched);
  renameSync(temporary, target.configPath);
}

const INDENT = 2;

interface Located {
  line: number;
  indent: number;
}

// A key's line, creating it and any missing parent. Parents are searched for
// within the previous one's block, so `platform_toolsets.api_server` cannot
// match the unrelated `api_server` key that also exists under `gateway`.
function locate(lines: string[], path: readonly string[]): Located {
  let from = 0;
  let to = lines.length;
  let indent = 0;
  let line = -1;

  for (const [depth, name] of path.entries()) {
    indent = depth * INDENT;
    const found = findKey(lines, from, to, indent, name);

    if (found === -1) {
      // Inserted directly beneath its parent rather than after the parent's
      // last child: a pure insertion moves no existing line, and the comments
      // documenting the siblings stay attached to them.
      line = from;
      lines.splice(line, 0, `${' '.repeat(indent)}${name}:`);
      to += 1;
    } else {
      line = found;
    }

    from = line + 1;
    to = blockEnd(lines, from, indent);
  }

  return { line, indent };
}

function findKey(
  lines: string[],
  from: number,
  to: number,
  indent: number,
  name: string,
): number {
  const pattern = new RegExp(`^ {${indent}}${name}:`);

  for (let index = from; index < to; index += 1) {
    if (pattern.test(lines[index])) return index;
  }

  return -1;
}

// Where a block opened at `indent` ends: the first non-blank line indented no
// further. Comments count, because a comment at the parent's own indentation
// belongs to the next sibling, not to this block.
function blockEnd(lines: string[], from: number, indent: number): number {
  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    if (line.search(/\S/) <= indent) return index;
  }

  return lines.length;
}

function setScalar(
  lines: string[],
  path: readonly string[],
  value: string,
): void {
  const { line, indent } = locate(lines, path);
  const name = path[path.length - 1];
  // Keeps any trailing comment on the line, which is documentation the user
  // did not ask us to drop.
  const comment = /\s(#.*)$/.exec(lines[line]);

  lines[line] =
    `${' '.repeat(indent)}${name}: ${value}` +
    (comment ? `  ${comment[1]}` : '');
}

function setBlockSeq(
  lines: string[],
  path: readonly string[],
  values: readonly string[],
): void {
  const { line, indent } = locate(lines, path);
  const name = path[path.length - 1];

  // Only the contiguous `- ` items are replaced. Anything else that follows —
  // a comment, a blank line, the next key — is left where it is.
  let last = line + 1;
  const item = new RegExp(`^ {${indent + INDENT},}- `);
  while (last < lines.length && item.test(lines[last])) last += 1;

  lines.splice(
    line,
    last - line,
    `${' '.repeat(indent)}${name}:`,
    ...values.map((value) => `${' '.repeat(indent + INDENT)}- ${value}`),
  );
}

export function fixtureDir(): string {
  // dist/agent/skills.js and src/agent/skills.ts are both two levels under the
  // package root, so the fixtures resolve the same built or from source.
  return join(import.meta.dirname, '..', '..', 'eval-skills');
}

function toolsetsFor(skills: readonly string[]): string[] {
  return skills.length ? [EVAL_TOOLSET, SKILLS_TOOLSET] : [EVAL_TOOLSET];
}

// A skill's name is the directory holding its SKILL.md. Local skills are
// nested one level deeper under a category directory, so the walk is recursive.
function localSkillNames(skillsDir: string): string[] {
  const names = new Set<string>();

  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) walk(join(dir, entry.name), depth + 1);
      else if (entry.name === 'SKILL.md') names.add(basename(dir));
    }
  };

  if (existsSync(skillsDir)) walk(skillsDir, 0);

  return [...names].sort();
}

// Once, not per write: the point is to keep the file as it was before this
// project first touched it, and a backup refreshed on every run would be a
// copy of our own last patch.
function backUpOnce(configPath: string): void {
  const backup = `${configPath}${BACKUP_SUFFIX}`;
  if (!existsSync(backup)) copyFileSync(configPath, backup);
}

export function defaultSkillsDir(configPath: string): string {
  return join(dirname(configPath), 'skills');
}
