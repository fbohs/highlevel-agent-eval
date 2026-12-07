# eval-tools-mcp

The `calculator` and `get_order` tools, exposed to Hermes over MCP.

## Why it exists

Hermes executes tools on its own host (`/v1/capabilities` reports
`tool_execution: "server"`, `split_runtime: false`) and **ignores client-supplied
tool schemas** — sending an OpenAI `tools` array is silently dropped, with no
error and no `tool_calls` in the response. An MCP server is the supported way to
give Hermes tools we own.

## Register it

Hermes discovers MCP servers at startup from `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  eval_tools:
    command: "node"
    args: ["<repo>/backend/eval-tools-mcp/server.mjs"]
    env:
      EVAL_TOOLS_STATE_DIR: "<repo>/backend/.eval-runtime"
    # Calls here are independent; serialising them only inflates latencyMs.
    supports_parallel_tool_calls: true
tools:
  tool_search:
    enabled: "off"
platform_toolsets:
  api_server:
    - eval_tools
```

`EVAL_TOOLS_STATE_DIR` must be the same absolute path as the backend's, because
Hermes spawns this process with its own working directory.

`platform_toolsets.api_server` is what restricts the agent to these two tools.
Without the row the platform falls back to its `hermes-api-server` preset and
the agent also gets terminal, file, browser, skills and memory, which makes
every `noTools` task meaningless — with no error to say so. An explicit list is
taken literally (`_explicit_toolsets` in `tools/toolsets.py` does no composite
expansion), so anything else the eval needs has to be named here too; the
skills axis adds `skills`. See the gateway section of the root `README.md`.

`tools.tool_search.enabled: "off"` is required too: with it on, Hermes defers
every MCP tool behind its `tool_search` / `tool_describe` / `tool_call` bridge
and the model reaches these tools blind, through a different argument shape.
The backend rejects such a run instead of scoring it — see the gateway section
of the root `README.md`.

Then restart the gateway so it discovers this server:

```sh
hermes gateway restart
```

Only the `mcp_servers` block needs that. `tools.tool_search`,
`platform_toolsets` and the `skills` block are re-read per turn, which is what
lets the backend rewrite the skills setting between runs.

Hermes registers MCP tools as `mcp__<server>__<tool>` — **two** underscores on
both joins, not the single ones its own docs' prefix table shows — so these
arrive as `mcp__eval_tools__calculator` and `mcp__eval_tools__get_order`.
`MCP_PREFIX` in `src/agent/tools/order-tools.ts` has to match, and a test pins
it, because the wrong name still "works": the model just cannot find the tool
it was told to use.

## Per-run tool selection

Hermes filters MCP tools in `config.yaml` only — there is no per-request tool
scoping on any endpoint. So selection is enforced here instead:

1. The backend writes `<state-dir>/selection.json` (`{runId, allowed}`) before
   starting a run.
2. Every `tools/call` checks that file and refuses a tool outside `allowed`,
   returning text the model can read.
3. Each call is appended to `<state-dir>/trajectory.jsonl` with its `runId`, so
   the backend can report which tools actually ran.

A run with no `selection.json` present enables every tool.

**Results are never flagged `isError`.** Hermes renders an `isError` result as
an `{"error": ...}` payload and counts it as a circuit-breaker strike against
this server; three of them — which a run with both tools deselected reaches on
its own — open the breaker for 60 seconds, and the breaker is per-server and
global rather than per-run, so denials in one run block real calls in the next.
The failure text still reaches the model as content, and `trajectory.jsonl`
keeps the machine-readable `isError` / `denied` flags, which is where grading
reads them from anyway.

**Single-run assumption.** `selection.json` holds one selection at a time, so
concurrent runs with different tool sets would race. Fine for sequential eval
runs; a parallel runner needs the selection keyed per run instead.

## Test it directly

```sh
EVAL_TOOLS_STATE_DIR=/tmp/eval-state node server.mjs <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_order","arguments":{"order_id":"A100"}}}
EOF
```
