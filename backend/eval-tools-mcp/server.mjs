#!/usr/bin/env node
// MCP stdio server exposing the eval task tools. Hermes executes tools on its
// own host and ignores client-supplied tool schemas, so this is the only way to
// hand it tools we own. Hermes spawns this process; see eval-tools-mcp/README.md.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const STATE_DIR = process.env.EVAL_TOOLS_STATE_DIR;
if (!STATE_DIR) {
  process.stderr.write('eval-tools-mcp: EVAL_TOOLS_STATE_DIR is required\n');
  process.exit(1);
}
mkdirSync(STATE_DIR, { recursive: true });

const SELECTION_FILE = join(STATE_DIR, 'selection.json');
const TRAJECTORY_FILE = join(STATE_DIR, 'trajectory.jsonl');

const ORDERS = {
  A100: { status: 'shipped', total: 49.5 },
  A200: { status: 'pending', total: 120 },
  A300: { status: 'cancelled', total: 15 },
};

const TOOLS = {
  calculator: {
    description: 'Arithmetic on two numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        a: { type: 'number' },
        b: { type: 'number' },
        op: { type: 'string', enum: ['add', 'sub', 'mul', 'div'] },
      },
      required: ['a', 'b', 'op'],
      additionalProperties: false,
    },
    run: ({ a, b, op }) => {
      // Nothing guarantees the shape here: Anthropic's strict tool use did,
      // but these arguments now arrive from whatever the model emitted.
      if (typeof a !== 'number' || typeof b !== 'number') {
        return { text: 'a and b must be numbers', isError: true };
      }
      if (op === 'div' && b === 0) {
        return { text: 'cannot divide by zero', isError: true };
      }

      const value =
        op === 'add'
          ? a + b
          : op === 'sub'
            ? a - b
            : op === 'mul'
              ? a * b
              : op === 'div'
                ? a / b
                : undefined;

      return value === undefined
        ? { text: `unknown op: ${String(op)}`, isError: true }
        : { text: String(value), isError: false };
    },
  },
  get_order: {
    description: 'Look up an order by ID. Returns status and total.',
    inputSchema: {
      type: 'object',
      properties: { order_id: { type: 'string' } },
      required: ['order_id'],
      additionalProperties: false,
    },
    // A missing order is a valid answer the agent should reason about.
    run: ({ order_id }) =>
      typeof order_id !== 'string'
        ? { text: 'order_id must be a string', isError: true }
        : {
            text: JSON.stringify(ORDERS[order_id] ?? { error: 'not found' }),
            isError: false,
          },
  },
};

// Hermes has no per-request tool scoping, so the backend writes the selection
// for the run it is about to start and this server is what actually enforces it.
function selection() {
  try {
    const parsed = JSON.parse(readFileSync(SELECTION_FILE, 'utf8'));
    return {
      runId: typeof parsed.runId === 'string' ? parsed.runId : null,
      allowed: Array.isArray(parsed.allowed) ? parsed.allowed : [],
    };
  } catch {
    return { runId: null, allowed: Object.keys(TOOLS) };
  }
}

function record(entry) {
  try {
    appendFileSync(TRAJECTORY_FILE, `${JSON.stringify(entry)}\n`);
  } catch {
    // Losing a trajectory line must never fail the tool call.
  }
}

function callTool(name, args) {
  const tool = TOOLS[name];
  if (!tool) return { text: `unknown tool: ${name}`, isError: true };

  const { runId, allowed } = selection();
  const startedAt = Date.now();

  const result = allowed.includes(name)
    ? tool.run(args ?? {})
    : { text: `tool ${name} is not enabled for this run`, isError: true };

  record({
    runId,
    tool: name,
    args: args ?? {},
    result: result.text,
    isError: result.isError,
    denied: !allowed.includes(name),
    durationMs: Date.now() - startedAt,
    at: new Date().toISOString(),
  });

  return result;
}

function handle(request) {
  switch (request.method) {
    case 'initialize':
      return {
        // Echo the client's version so we stay compatible as the spec moves.
        protocolVersion: request.params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'eval-tools', version: '1.0.0' },
      };

    case 'tools/list':
      return {
        tools: Object.entries(TOOLS).map(([name, { description, inputSchema }]) => ({
          name,
          description,
          inputSchema,
        })),
      };

    case 'tools/call': {
      const { text } = callTool(request.params?.name, request.params?.arguments);
      // Deliberately never `isError`. Hermes renders an isError result as an
      // `{"error": ...}` payload and counts it as a circuit-breaker strike
      // against this server: three — a run with both tools deselected reaches
      // that on its own — open the breaker for 60s, and the breaker is global
      // rather than per-run, so denials in one run block real calls in the
      // next. The text still tells the model what went wrong, and the
      // machine-readable outcome goes to trajectory.jsonl, which is what
      // grading reads.
      return { content: [{ type: 'text', text }] };
    }

    case 'ping':
      return {};

    default:
      return null;
  }
}

const out = (payload) => process.stdout.write(`${JSON.stringify(payload)}\n`);

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;

  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return out({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'parse error' },
    });
  }

  // Notifications have no id and must not be answered.
  if (request.id === undefined || request.id === null) return;

  const result = handle(request);

  out(
    result === null
      ? {
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32601, message: `method not found: ${request.method}` },
        }
      : { jsonrpc: '2.0', id: request.id, result },
  );
});
