import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface AgentTool {
  id: string;
  label: string;
}

export type AgentToolSummary = AgentTool;

// The runtime name is double-underscored — mcp__<server>__<tool> — which is
// not the `mcp_<server>_<tool>` the MCP docs' prefix table shows. Naming it
// wrong costs the model a tool_search call to find the tool. `eval_tools` is
// the server name registered in ~/.hermes/config.yaml.
const MCP_PREFIX = 'mcp__eval_tools__';

// Maps a tool name from the runs event stream back to a catalogue id, so a
// task's `mustUse` can match on `calculator` rather than the prefixed name.
// Built-in tools keep their own name: a no-tool task has to fail on those too.
export function normalizeToolName(tool: string): string {
  return tool.startsWith(MCP_PREFIX) ? tool.slice(MCP_PREFIX.length) : tool;
}

export function isEvalTool(tool: string): boolean {
  return AGENT_TOOL_IDS.includes(normalizeToolName(tool));
}

// Hermes' progressive tool disclosure hides every MCP tool behind these three
// and is active unless `tools.tool_search.enabled` is "off" in
// ~/.hermes/config.yaml. Through the bridge the model invokes our tools blind
// and in a different argument shape, so its first attempt is typically rejected
// before dispatch and retried — a bridged run measures the bridge, not the
// model, and must not be scored. There is no per-server opt-out: an MCP tool is
// always deferrable.
const BRIDGE_TOOLS: readonly string[] = [
  'tool_search',
  'tool_describe',
  'tool_call',
];

export function bridgeToolsIn(toolsCalled: readonly string[]): string[] {
  return [...new Set(toolsCalled.filter((tool) => BRIDGE_TOOLS.includes(tool)))];
}

export const AGENT_TOOLS: readonly AgentTool[] = [
  { id: 'get_order', label: 'Order lookup' },
  { id: 'calculator', label: 'Calculator' },
];

export const AGENT_TOOL_IDS: readonly string[] = AGENT_TOOLS.map(
  (tool) => tool.id,
);

export function agentToolCatalogue(): AgentToolSummary[] {
  return AGENT_TOOLS.map(({ id, label }) => ({ id, label }));
}

const DESCRIPTIONS: Record<string, string> = {
  get_order: 'look up an order by id and read its status and total',
  calculator: 'do arithmetic on two numbers',
};

export function toolsSystemPrompt(
  allowed: readonly string[],
  skills: readonly string[] = [],
): string {
  const lines = allowed.map(
    (id) => `- ${MCP_PREFIX}${id}: ${DESCRIPTIONS[id] ?? id}`,
  );

  return [
    'You are an order support agent answering questions about customer orders.',
    allowed.length
      ? `Use these tools, and only these:\n${lines.join('\n')}`
      : 'No tools are enabled for this run. Answer from the conversation alone.',
    // The skill index is in the system prompt Hermes injects, but nothing there
    // tells the model that a question it could answer from reasoning has a
    // convention behind it. Without this the model answers plausibly and wrong.
    skills.length
      ? 'A skills library is available. Call skills_list, then skill_view on any skill covering the question, and follow its procedure exactly: skills record internal conventions that cannot be derived from an order record or guessed. Never call skill_manage — creating or editing a skill corrupts the evaluation.'
      : null,
    // Hermes always offers its own toolset. Without this the model reaches for
    // execute_code instead of the tool under evaluation and the run measures
    // nothing.
    `Do not use execute_code, terminal, web_search, or any other built-in tool for this task${
      skills.length ? ', beyond skills_list and skill_view' : ''
    }, and do not compute results yourself if a tool above can do it. Any tool not listed above is disabled and will refuse.`,
  ]
    .filter((part) => part !== null)
    .join('\n\n');
}

export interface ToolCall {
  tool: string;
  args: unknown;
  result: string;
  isError: boolean;
  denied: boolean;
  durationMs: number;
}

interface TrajectoryEntry extends ToolCall {
  runId: string | null;
}

// Per-request tool selection has to be enforced somewhere: Hermes filters MCP
// tools in config.yaml only, so the backend publishes the selection here and
// eval-tools-mcp/server.mjs is what refuses a disabled tool.
export function publishSelection(
  stateDir: string,
  runId: string,
  allowed: readonly string[],
): void {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    join(stateDir, 'selection.json'),
    JSON.stringify({ runId, allowed }),
  );
}

export function readToolCalls(stateDir: string, runId: string): ToolCall[] {
  const path = join(stateDir, 'trajectory.jsonl');
  if (!existsSync(path)) return [];

  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line) => {
      if (!line.trim()) return [];

      try {
        const entry = JSON.parse(line) as TrajectoryEntry;
        if (entry.runId !== runId) return [];

        const { runId: _ignored, ...call } = entry;
        return [call];
      } catch {
        return [];
      }
    });
}
