# Agent Evaluation Platform

Run an agent against an input and inspect what came back.

A skeleton: the transport is real, the agent is not. Evaluation itself —
datasets, scoring, run comparison, persistence — is not here yet.

TypeScript throughout.

## Layout

| Path | What it is |
| --- | --- |
| `backend/` | API that accepts a run request and returns a result. |
| `frontend/` | Client that submits a run and renders the result. |

The two apps are independent, with their own `package.json` and lockfile, so
either runs on its own. Each documents its own setup as it lands.

## Backend

```bash
cd backend
cp .env.example .env
npm install
npm run start:dev
```

### Configuration

Ports and addresses come from `.env`. A committed `.env.example` holds the
defaults; `.env` itself is gitignored.

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | Standard Node environment flag. Read by the ecosystem, not by app code. |
| `HOST` | Address to bind. `127.0.0.1` keeps the dev server off the local network. |
| `PORT` | Port the API listens on. |
| `API_PREFIX` | Global mount prefix for every route, version included — `api/v1`. |
| `HERMES_BASE_URL` | Local Hermes harness that runs the agent loop. |
| `HERMES_API_SERVER_KEY` | Bearer token for it. |
| `HERMES_PROVIDER` | Provider slug Hermes resolves credentials with. Must be sent, or the per-request model is silently ignored. |
| `EVAL_TOOLS_STATE_DIR` | Absolute path the backend publishes the per-run tool selection to, and where the MCP server appends its call trajectory. |

Every one of these is read with `getOrThrow`, so a missing or empty value fails
at startup rather than falling back to a default.

### The Hermes gateway

Hermes runs the agent loop and executes its own tools, so three things in
`~/.hermes/config.yaml` are part of this project's configuration even though
they live outside the repo. None of them fails loudly on its own.

```yaml
mcp_servers:
  eval_tools:
    command: "node"
    args: ["<repo>/backend/eval-tools-mcp/server.mjs"]
    env:
      EVAL_TOOLS_STATE_DIR: "<repo>/backend/.eval-runtime"
    supports_parallel_tool_calls: true
tools:
  tool_search:
    enabled: "off"
```

- **`mcp_servers.eval_tools`** is the only way to give Hermes `get_order` and
  `calculator`: it ignores client-supplied tool schemas. `EVAL_TOOLS_STATE_DIR`
  must be the identical absolute path `.env` uses — Hermes spawns the server
  with its own working directory, so a relative path resolves somewhere else
  and the per-run tool selection is silently never seen. See
  `backend/eval-tools-mcp/README.md`.
- **`tools.tool_search.enabled: "off"`** is required, not a preference. Left on,
  Hermes hides every MCP tool behind its `tool_search` / `tool_describe` /
  `tool_call` bridge, the model invokes our tools blind and in a different
  argument shape, and each call takes two attempts — the first rejected before
  dispatch. A run like that is not comparable with one that called the tool
  directly, so the backend refuses to return it: a `tool_search`, `tool_describe`
  or `tool_call` in a run's tool calls is a `502` naming this setting rather than
  a result. There is no per-server opt-out; an MCP tool is always deferrable.
- **`supports_parallel_tool_calls: true`** lets Hermes run concurrent calls to
  this server at once instead of serialising them, which otherwise inflates the
  `latencyMs` the platform reports. Each call is independent, so it is safe.

MCP servers are discovered at startup, so `hermes gateway restart` is required
after editing the `mcp_servers` block; it drains in-flight runs first. The
`tools.tool_search` block is re-read per request and needs no restart.

### API

`GET /api/v1/agent/models` and `GET /api/v1/agent/tools` serve the two
catalogues as `{ "data": [{ "id": ..., "label": ... }] }`. The frontend
populates its pickers from them rather than hardcoding either list.

`POST /api/v1/agent/run`

Request — `input` is required and non-empty, `model` and `tools` are optional
and must come from the catalogues. Omitting `tools` enables every tool; `[]`
enables none, which is what a no-tool task needs:

```json
{
  "input": "What's the total of order A100?",
  "model": "claude-opus-5",
  "tools": ["get_order", "calculator"]
}
```

`200` — `output` is the answer; everything else is what the run did:

```json
{
  "data": {
    "output": "Order A100 is shipped, total 49.50.",
    "model": "claude-opus-5",
    "toolsSelected": ["get_order", "calculator"],
    "toolsCalled": ["get_order"],
    "toolEvents": [{ "tool": "get_order", "builtIn": false, "durationMs": 12, "isError": false }],
    "evalToolCalls": [
      {
        "tool": "get_order",
        "args": { "order_id": "A100" },
        "result": "{\"status\":\"shipped\",\"total\":49.5}",
        "isError": false,
        "denied": false,
        "durationMs": 1
      }
    ],
    "runId": "d290f1ee-6c54-4b01-90e6-d701748f0851",
    "hermesRunId": "run_abc123",
    "createdAt": "2026-12-06T00:20:17.222Z",
    "latencyMs": 9743,
    "usage": { "promptTokens": 23067, "completionTokens": 117 }
  }
}
```

`400` — unknown fields are rejected, not ignored:

```json
{
  "message": ["property nope should not exist"],
  "error": "Bad Request",
  "statusCode": 400
}
```

```bash
curl -X POST http://127.0.0.1:3000/api/v1/agent/run \
  -H 'Content-Type: application/json' \
  -d '{"input":"hello","model":"claude-opus-5","tools":[]}'
```

`POST /api/v1/agent/run/stream`

The same request and the same result, delivered as it happens. Frames are
`text/event-stream`, one JSON object per `data:` line, with the type in a
`type` field:

| `type` | Carries |
| --- | --- |
| `run.started` | `runId`, `model`, `toolsSelected` — sent before the upstream call, so a slow run is visible immediately. |
| `output.delta` | `text`, a fragment of the answer. Concatenated, the deltas equal the final `output`. |
| `tool.started` | `tool`, `builtIn`. |
| `tool.completed` | `tool`, `builtIn`, `durationMs`, `isError`. |
| `run.completed` | `data` — the identical result object `POST /agent/run` returns. |
| `run.failed` | `statusCode`, `message`. |

The request body is validated before the stream opens, so a bad request is
still a plain `400` with a JSON body. Once the stream is open the status is
committed to `200`, so a run that fails after that reports itself as a
`run.failed` frame rather than an HTTP error. Closing the connection aborts the
upstream run instead of leaving it to burn tokens until the deadline.

```bash
curl -N -X POST http://127.0.0.1:3000/api/v1/agent/run/stream \
  -H 'Content-Type: application/json' \
  -d '{"input":"Count from one to twenty in words.","tools":[]}'
```

Use `127.0.0.1`, not `localhost` — `HOST` binds IPv4 loopback only, and
`localhost` often resolves to `::1` first.

### Checks

```bash
cd backend && npm test && npm run test:e2e && npm run lint && npm run build
```

Unit specs sit beside the code as `*.spec.ts`; HTTP-level specs are
`*.e2e-spec.ts` under `test/` and run separately.

## Frontend

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

A single form: submit an input and watch the answer arrive. The output renders
token by token, each tool call appears while it runs and gains its duration
when it finishes, and Cancel aborts the run. Start the backend first — the
client posts to a relative path that the dev server proxies.

Reach the dev server at `http://localhost:5173`. Vite binds IPv6 loopback, so
`127.0.0.1` will not connect; the backend is the inverse, pinned to IPv4 by
`HOST`. The two are only both reachable under the name `localhost`.

### Configuration

| Variable | Purpose |
| --- | --- |
| `VITE_API_BASE_URL` | Base path the client posts to. `VITE_`-prefixed, so it is inlined into the bundle and visible in the browser. |
| `DEV_SERVER_PORT` | Port the dev server listens on. |
| `API_PROXY_PATH` | Request path prefix the dev server proxies. |
| `API_PROXY_TARGET` | Where it proxies to — the backend's `HOST` and `PORT`. |

Only `VITE_API_BASE_URL` reaches the browser; the other three configure the
dev server and never ship. So a production build needs `VITE_API_BASE_URL`
alone — but it does need it, because the value is baked in at build time. All
four are checked before `npm run dev` serves and `VITE_API_BASE_URL` before
`npm run build` bundles, so a missing value fails immediately rather than
shipping the string `undefined` as the API path.

### Checks

```bash
cd frontend && npm test && npm run lint && npm run build
```

`npm run build` type-checks as well as bundling. Component specs live in
`src/__tests__/` and stub the API client, so they need no backend and no `.env`.

## Design notes

- **Response is wrapped in `data`.** Adding `latency`, `tokens` or `score`
  alongside `output` later is then additive rather than breaking.
- **Streaming is a second route, not a flag.** `POST /agent/run` and
  `POST /agent/run/stream` share one service call; the streaming route passes an
  emitter and writes frames, the plain route omits it and returns the aggregate.
  One code path, two deliveries — a `?stream=true` toggle would make the
  response type depend on a query parameter, which no client can type.
- **Streaming is a POST, not `EventSource`.** `EventSource` is GET-only, and the
  prompt is up to 8,000 characters — it does not belong in a query string. The
  client reads the body with `fetch` and a stream reader instead, which also
  gives it cancellation for free.
- **Route paths are in code; the mount prefix is env.** A path like
  `/agent/run` has to change on both sides at once, so in an env var it could
  drift into a silent 404 with nothing failing at boot. Where the whole API is
  mounted (`API_PREFIX`) is a deployment concern instead, like `HOST` and
  `PORT`, so it lives in `.env`.
- **No evaluation logic yet.** No persistence, no datasets, no scoring, no run
  comparison. This is the transport skeleton only.
- **The global prefix and validation pipe are set in both `main.ts` and the e2e
  spec.** Four duplicated lines, kept rather than extracted so there is no
  indirection to follow. The spec pins the literal `api/v1` instead of reading
  `API_PREFIX`, so the suite does not depend on a gitignored `.env` being
  present and a prefix change has to be made deliberately on both sides.
