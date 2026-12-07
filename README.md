# Agent Evaluation Platform

Run a set of tasks under several agent configurations, see whether one
configuration is actually better than another, and open any single run to find
out why it passed or failed.

TypeScript throughout. The agent itself is a local Hermes harness; this repo is
the dataset, the scoring, the runner, the statistics and the UI around it.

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
| `EVAL_SUITES_DIR` | Where finished suites are written, one JSON file each. Read by this app only, so a relative path is fine; created at boot if missing. |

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
and must come from the catalogues. The model catalogue is ordered cheapest
first and omitting `model` runs Haiku 4.5, so an unspecified run is the cheap
one. Omitting `tools` enables every tool; `[]` enables none, which is what a
no-tool task needs:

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

### The evaluation

A **task** is a prompt plus the assertions that decide whether a run of it
passed. A **configuration** is a named model and tool selection. A **suite**
runs every selected configuration against every task, `repeats` times each, and
scores each run.

`src/eval/tasks.ts` holds the twelve tasks. Every assertion is deterministic — a
substring of the answer, or a tool name in the trace. There is no model grading
a model: a judge would add its own variance and its own calibration problem on
top of a sample size that is already small.

| Assertion | Passes when |
| --- | --- |
| `contains` | Each entry appears in the answer, case-insensitively, with digit group separators ignored. `|` separates acceptable spellings of one check, so `169.5\|169.50` accepts either. |
| `notContains` | No alternative of any entry appears. Used to catch an invented answer — `missing-order` fails if the agent names a status for an order that does not exist. |
| `mustUse` | The tool was called **and served**. A tool outside the configuration's selection is refused by our MCP server and still reported as a call, so presence alone would score a configuration as using a tool it does not have. |
| `noTools` | Nothing was called at all, Hermes' own built-ins included. A refused call still fails it: the agent reached. |

All assertions are ANDed and the outcome is binary. Partial credit would need
weights nobody can justify, and a binary outcome is what makes the comparison
below honest.

`src/eval/configs.ts` holds the three configurations — Opus 5 and Haiku 4.5 with
both tools, and Opus 5 without the calculator. Both ids are checked against the
model and tool catalogues at import, so a typo fails at boot rather than one
request into a suite.

### Is one configuration better?

`src/eval/stats.ts` answers two different questions, and keeps them apart:

- **How good is this configuration?** Pass rate with a 95% Wilson score
  interval. Ten passes out of ten is `[0.72, 1.0]`, not "100%", and the UI shows
  the interval next to the rate for exactly that reason.
- **Is A better than B?** The design is paired — every configuration runs the
  same tasks — so each task is won by whichever configuration passed it more
  often across its repeats, and the tally goes through an exact two-sided sign
  test. Tasks where they tied carry no information and are dropped.

Treating the individual runs as independent Bernoulli trials would have been
simpler and would have overstated confidence badly: tasks differ in difficulty,
and repeats of one task are correlated.

The verdict is `inconclusive` unless p < 0.05, and the comparison also reports
`floorP` — the smallest p the result *could* have reached, `2^(1-m)` for `m`
differing tasks. Below six differing tasks that floor is above 0.05, so no
outcome is resolvable however lopsided it looks; the note says so instead of
crowning a winner. **Repeats steady a single task's outcome; only more tasks
sharpen the comparison.** That floor applies per axis too, which is why six of
the twelve tasks require the calculator — with only four, dropping that tool
would have been an unresolvable difference by construction.

Measured, one repeat, against the real harness:

| Comparison | Result |
| --- | --- |
| Opus 5 both tools vs Opus 5 lookup only | 12/12 against 6/12, six tasks apart in one direction, p = 0.031 — **a verdict** |
| Opus 5 both tools vs Haiku 4.5 both tools | 12/12 each, nothing separated them — **no verdict**, and the note says there is nothing to test |

The second line is the more useful one: these tasks do not discriminate between
those two models. Harder tasks would be the lever, not more repeats.

Latency and completion tokens are reported as medians and explicitly marked
descriptive. They are not tested, and prompt tokens are not compared across
models at all — Hermes injects a different system prompt per model, so the
counts are not commensurable.

A run that could not be scored — a bridged run, a timeout, an upstream fault —
is recorded with status `error` and left out of every denominator. It says
something about the harness, not about the configuration, and counting it as a
failure would penalise whichever configuration happened to be running when the
harness misbehaved.

### Suite API

`GET /api/v1/eval/tasks` and `GET /api/v1/eval/configs` serve the two
catalogues, tasks with their assertions so the UI can name the check that
failed.

`POST /api/v1/eval/suites/stream`

Streaming only: runs go upstream one at a time, so a suite takes minutes and has
to be watchable while it builds. All three fields are optional — every
configuration, every task, three repeats:

```json
{ "configs": ["opus-both-tools", "haiku-both-tools"], "repeats": 3 }
```

| `type` | Carries |
| --- | --- |
| `suite.started` | `suite` — id, `total`, and what it is about to run, before the first upstream call. |
| `run.scored` | `run` (status, checks, and the whole underlying run), `completed`, `total`. |
| `suite.completed` | `suite` and `summary`. Authoritative; the scored runs were a preview. |
| `suite.failed` | `statusCode`, `message`. |

`GET /api/v1/eval/suites` lists past suites; `GET /api/v1/eval/suites/:id`
returns one with its summary recomputed on read, so a statistics fix does not
need a re-run. Suites are one JSON file each under `EVAL_SUITES_DIR`, written
after every run — an abandoned suite keeps everything it finished.

```bash
curl -N -X POST http://127.0.0.1:3000/api/v1/eval/suites/stream \
  -H 'Content-Type: application/json' \
  -d '{"configs":["opus-both-tools"],"tasks":["two-order-sum"],"repeats":1}'
```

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

Two tabs. Start the backend first — the client posts to a relative path that the
dev server proxies.

**Single run** submits one input and watches the answer arrive: the output
renders token by token, each tool call appears while it runs and gains its
duration when it finishes, and Cancel aborts the run.

**Suite** picks configurations and a repeat count, then fills a task × config
matrix as each run is scored — one cell per repeat, green pass, red fail, amber
unscorable. Below it, pass rates with their intervals and the head-to-head
verdict. Selecting any cell opens that run: the checks it applied, what each one
expected and what it actually observed, then the trace with every tool call's
arguments, result and denial, the answer, and the Hermes run id.

Both tabs stay mounted. A suite takes minutes, and switching tabs must not abort
one that is still running.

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
- **Runs are serialised inside `AgentService`, not by the suite runner.**
  Hermes has no per-request tool scoping, so the selection lives in one
  `selection.json` the MCP server reads when a tool is called. Two runs in
  flight would scope each other's tools — silently, with a plausible answer
  either way. The guard is a promise chain in the service, so it covers the
  suite and the single-run UI together rather than trusting each caller. The
  cost is that a suite is strictly sequential, which is the main thing setting
  how long one takes.
- **Scoring is deterministic, and the scorer is pure.** `scoreRun(task, result)`
  takes a finished run and returns the checks; it touches no network, no clock
  and no filesystem. Everything interesting about grading is therefore unit
  tested without the harness, and the statistics are tested with hand-checked
  values.
- **Statistics are computed on read, not stored.** A suite file holds runs; the
  summary is derived by `summarise()` in `GET /eval/suites/:id`. A bug in the
  statistics is then a code fix, not a re-run costing tokens.
- **The SSE plumbing is one function.** `src/common/sse.ts` owns the headers,
  the keepalive and the client-gone signal for both streaming routes. Each route
  still needs its own `@HttpCode(HttpStatus.OK)`: Nest assigns a POST's status
  before the handler body runs, and `@Res()` does not opt out of that.
- **The global prefix and validation pipe are set in both `main.ts` and the e2e
  specs.** Four duplicated lines, kept rather than extracted so there is no
  indirection to follow. The specs pin the literal `api/v1` instead of reading
  `API_PREFIX`, so they do not depend on a gitignored `.env` being present and a
  prefix change has to be made deliberately on both sides. For the same reason
  they override `SuiteStore`, which would otherwise read `EVAL_SUITES_DIR` and
  touch the filesystem.
