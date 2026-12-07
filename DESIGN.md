# Design

How this system is put together and why. `README.md` is the operator's manual —
how to configure and run it. This document is the reasoning behind the shape.

Companion documents: [`LIMITS.md`](./LIMITS.md) for what the system cannot do,
[`COSTS.md`](./COSTS.md) for what it costs to run, [`RESULTS.md`](./RESULTS.md)
for one experiment run end to end on it, [`GOTCHAS.md`](./GOTCHAS.md) for the
harness traps that forced several of the decisions below.

## The problem

Three questions, in order of difficulty:

1. What did an agent run actually do?
2. Did a configuration pass a task, and which check failed if it did not?
3. Is configuration A better than configuration B, or does it only look that way?

Question 3 is the hard one. A pass rate on its own is a number without an error
bar, and two configurations differing by one task on a twelve-task dataset is
indistinguishable from noise. The system is built so that the answer to 3 is
either a defensible verdict or an explicit refusal to call one — never a
plausible-looking lie.

## System shape

```
browser                backend (Nest)              Hermes gateway (local)
┌────────────┐  SSE   ┌──────────────────┐  SSE   ┌──────────────────────┐
│ RunView    │◀──────▶│ AgentController  │◀──────▶│ POST /v1/runs        │
│ SuiteView  │        │ EvalController   │        │ GET  /v1/runs/:id/\  │
└────────────┘        ├──────────────────┤        │      events          │
                      │ AgentService ────┼──┐     │                      │
                      │  (single writer) │  │     │  agent loop +        │
                      │ EvalService      │  │     │  tool execution      │
                      │ scoreRun (pure)  │  │     └──────────┬───────────┘
                      │ summarise (pure) │  │                │ spawns
                      │ SuiteStore       │  │                ▼
                      │ RunStore         │  │     ┌──────────────────────┐
                      └────────┬─────────┘  │     │ eval-tools-mcp       │
                               │            │     │  get_order           │
                       .eval-suites/        │     │  calculator          │
                       suite-<uuid>.json    │     └──────────┬───────────┘
                       .eval-runs/          │                │
                       run-<uuid>.json      │                │
                               ┌────────────┴──┐             │
                               │ selection.json│◀────────────┤ reads
                               │ trajectory.   │─────────────┘ appends
                               │   jsonl       │
                               └───────────────┘
                               ┌───────────────┐
                               │ ~/.hermes/    │◀── publishSkills patches
                               │   config.yaml │    up to four keys
                               └───────────────┘
```

Four processes, two of which we own. The backend is a Nest app; the frontend is
a Vue SPA served by Vite in development. Hermes is the agent harness under test
— it owns the step loop, the model call and the tool execution. `eval-tools-mcp`
is a stdio MCP server that Hermes spawns; it is the only way to give Hermes
tools we control, because Hermes ignores client-supplied tool schemas.

### The boundary that shapes everything

**Hermes is the system under test, not a library we call.** It has no
per-request field for tools, for skills, or for anything else that defines a
configuration. Everything a configuration means therefore has to be enforced
*outside* the request:

| Axis | Enforced by |
| --- | --- |
| Model | A per-request field — the only one that works, and only with `provider` alongside it |
| Tools | `selection.json`, written before the run, read by our MCP server at call time |
| Skills | Up to four keys patched into `~/.hermes/config.yaml` before the run |
| Memory | `~/.hermes/memories/MEMORY.md` and `USER.md`, pinned before the run |

Three of the four axes are *ambient state*, not request parameters. That single
fact produces the serialisation guard, the config patcher, the memory pinner,
the two-source trace reconstruction, and the refuse-rather-than-score rule
below. None of it is incidental complexity; it is the cost of evaluating a
harness that was not designed to be evaluated.

The memory row is the sharpest instance of the pattern, because there it is not
just *enforcement* that leaks outside the request — the **default** does too.
Hermes injects whatever is in those two files into every run whether or not the
memory toolset is enabled, so "no memory" is not a state the API can ask for.
It has to be written.

## The path of a single run

1. `AgentController` validates the body. Unknown fields are a `400` —
   `whitelist` plus `forbidNonWhitelisted` on the global `ValidationPipe`.
2. `AgentService.run` resolves model, tools, skills and memories against the
   backend's catalogues **before queueing**, so a bad request fails immediately
   rather than behind a suite.
3. The work is appended to a promise chain (`serialise`). Everything from here
   is exclusive.
4. `publishSelection` writes `{runId, allowed}` to `selection.json`,
   `publishSkills` patches the harness config, and `publishMemory` pins the
   harness' memory store. All three must land before the run starts: the MCP
   server reads the selection when a tool is called, Hermes reads its config
   when the turn begins, and the memory snapshot is frozen at load — a later
   write would not reach this run.
5. `run.started` is emitted — before the upstream call, so a slow run is visible
   immediately.
6. `HermesRunsClient.run` posts to `/v1/runs`, then drains
   `/v1/runs/:id/events`, translating frames into deltas and tool events.
7. The result is assembled from two sources: the event stream for *which* tools
   were called (built-ins included), `trajectory.jsonl` for the arguments,
   results and denials of ours. Neither alone is sufficient — the stream leaves
   previews empty for MCP tools, and the MCP log cannot see built-ins.
8. Two guards run before the result is returned. A run served through Hermes'
   `tool_search` bridge is a `502`. A run that called `skill_manage` is a `502`.
9. The result is returned, or streamed as `run.completed`.

## The path of a suite

`EvalService.runSuite` expands the request into a plan and walks it, driving
every run through the same `AgentService.run`. Three things about the plan are
deliberate:

- **Repeats outermost.** A suite abandoned part way still holds a complete pass
  over every task for every configuration — which is exactly what the paired
  comparison needs. The alternative ordering yields a suite that finished
  task 1 ten times and task 24 never.
- **Configurations innermost.** An arm's runs on a given task stay close
  together in time, so a slow moment on the shared harness hits all arms alike
  rather than penalising whichever one was unlucky.
- **Saved after every run.** `suite-<uuid>.json` is rewritten (via a temp file
  and a rename) after each scored run, so a crashed or cancelled suite keeps
  everything it finished.

Scoring is `scoreRun(task, result)` — pure, no network, no clock, no
filesystem. Statistics are *not* stored: `GET /eval/suites/:id` recomputes
`summarise()` on read.

## Key decisions

### Runs are serialised in the service, not by the suite runner

`selection.json` holds one selection at a time. Two runs in flight would scope
each other's tools — silently, with a plausible answer either way. The guard is
a promise chain inside `AgentService`, so it covers the suite runner and the
single-run UI together rather than trusting each caller to behave.

*Cost:* a suite is strictly sequential, and that is the single largest factor in
how long one takes. Accepted because the alternative is a correctness bug that
produces no error message.

### The harness config is patched by line, not by YAML round-trip

`~/.hermes/config.yaml` is the user's global configuration — ~2,100 lines,
mostly commented defaults. The obvious implementation, `parseDocument` →
`toString`, rewrote 1,431 of those lines: it collapses the gutter before
trailing comments, drops blank lines between blocks, and re-indents a
standalone column-0 comment block into the mapping above it, so a comment
documenting the next section ends up reading as documentation for the previous
key. The file still parses. Nothing complains. It is also indistinguishable
from vandalism in a `git diff`.

So `publishSkills` finds each key by walking the path within its parent's block
— `api_server` appears twice in that file under different parents — replaces
only the contiguous `- ` items beneath it, and inserts a missing key directly
below its parent so no existing line moves. The original is copied to
`config.yaml.eval-backup` once, before the first write. A test pins the exact
set of changed lines.

### The memory axis is read-only, so it needs no guard

Skills forced a refusal guard: the toolset is indivisible, `skill_manage` comes
with it, and a skill it writes lands in `~/.hermes/skills` where every later
run would find it. Memory looks like the same shape and is not, because of one
fact about Hermes' `memory` tool: its actions are `add`, `patch` and `remove`,
and there is **no read action**. Reading is the prompt injection.

That inverts the design. Leaving the `memory` toolset off the
`platform_toolsets` row — which is what the row already did — costs nothing:
the agent still receives everything the axis gives it, and gains no way to
write. So:

- no write tool exists, therefore no cross-run contamination, therefore **no
  502 refusal guard** — the opposite of skills;
- the background review that saves memories post-turn requires
  `"memory" in agent.valid_tool_names` and never fires, which matters because
  `auxiliary.background_review.enabled` defaults `true`;
- `memory.nudge_interval` and the char limits need no patching, being inert
  without the tool;
- **no `config.yaml` write at all.** Enforcement is `publishMemory` writing two
  files — the `publishSelection` shape, not the `publishSkills` shape, and
  about 40 lines against that module's 272.

The axis is therefore *weaker* than it could be, deliberately. It measures
whether given context helps, not memory as a capability — an agent that writes
a useful note and recalls it later is a different question, and asking it would
require exactly the cross-run state this design excludes. `LIMITS.md` §1 says
so plainly rather than letting the arm's name imply otherwise.

One thing the read-only framing does **not** buy is safety from our own
writes. `publishMemory` overwrites the user's global memory store, and there is
no backup — which is the second decision here, and it went the other way from
`publishSkills` on purpose.

A backup was built first, on the `publishSkills` pattern: copy once, inferring
"already taken" from the backup's existence. That inference holds for a
`config.yaml` that always pre-exists and fails for a memory file that may not.
A memory-on run wrote a fixture into an absent `MEMORY.md`, correctly taking no
backup; the next memory-off run saw a file with no backup beside it and
recorded **the eval's own fixture** as the user's memory. Found by the live
probe, not by a test.

An `.eval-absent` marker fixed the bug, and then the whole mechanism went. The
reasoning: every run derives both files from the request, so a backup preserves
nothing the evaluation needs between runs. The only thing it ever protected was
the user's own data — and it had just been caught doing that wrongly, which is
worse than not claiming to do it at all. So the destruction is stated as a
limitation (`LIMITS.md` §4: copy your memories elsewhere first) rather than
mitigated by machinery that can lie about whose data it holds. Real recovery
would mean copying the store outside `~/.hermes` with provenance, which is more
than a local eval harness should own.

### Unscorable runs are refused, not scored

Two conditions make a run incomparable with the runs around it:

- **A bridged run.** With `tools.tool_search.enabled` left on, Hermes hides
  every MCP tool behind `tool_search` / `tool_describe` / `tool_call`; the model
  invokes our tools blind, in a different argument shape, and each call costs two
  attempts. That run measures the bridge.
- **A run that called `skill_manage`.** The `skills` toolset is indivisible, so
  the tool cannot be withheld. It writes to `~/.hermes/skills`, which every later
  skills-on run would then find in its index — cross-run state.

Both are `502`s naming the cause, and both become `status: 'error'` in a suite —
recorded, inspectable, and excluded from every denominator. A harness
misbehaving says nothing about the configuration that happened to be running at
the time, and counting it as a failure would quietly penalise that arm.

### Assertions are deterministic; there is no model grading a model

Four check kinds, all mechanical: a substring of the answer, its negation, a
tool name in the trace, or the absence of any tool call. A judge model would add
its own variance and its own calibration problem on top of a sample size that is
already small — and it would make the grade un-auditable, which defeats the
point of the run inspector.

All checks are ANDed and the outcome is binary. Partial credit would need
weights nobody can justify, and a binary outcome is what makes the paired test
below valid.

### `mustUse` reads denials; `noTools` deliberately does not

A tool outside the run's selection is still *called* — our MCP server refuses it
and returns text, and Hermes reports the whole exchange as a normal
`tool.started` / `tool.completed` pair. So `toolsCalled` answers "what did the
model attempt", not "what did it get".

`mustUse` therefore treats a tool whose every call was refused as not used,
reading `denied` out of the MCP trajectory. `noTools` keeps the opposite rule: a
refused call still fails it, because the agent still reached. These are
different questions and they need different answers from the same data.

### The denial channel is text, never `isError`

Hermes renders an `isError` MCP result as an `{"error": ...}` payload and counts
it as a circuit-breaker strike against the server — threshold three, cooldown
sixty seconds, counted **per server rather than per run**. A single run with both
tools deselected reaches the threshold by itself, and the breaker then blocks
legitimate calls in the *next* run.

So `eval-tools-mcp` never sets `isError` on the wire. The text still tells the
model what went wrong, and the machine-readable outcome goes to
`trajectory.jsonl`, which is where grading reads it from anyway. On a shared
harness, an error result is not free — something upstream is counting it.

### Two questions, kept apart

`src/eval/stats.ts` answers two things and never conflates them:

- **How good is this configuration?** Pass rate with a 95% Wilson score
  interval. Ten of ten is `[0.72, 1.0]`, not "100%", and the UI shows the
  interval beside the rate for that reason.
- **Is A better than B?** The design is paired — every arm runs the same tasks —
  so each task is won by whichever arm passed it more often across its repeats,
  and the tally goes through an exact two-sided sign test. Ties carry no
  information and are dropped.

Treating individual runs as independent Bernoulli trials would have been simpler
and would have overstated confidence badly: tasks differ in difficulty, and
repeats of one task are correlated.

The comparison also reports `floorP` — `2^(1-m)` for `m` differing tasks, the
smallest p the design *could* have produced. Below six differing tasks that
floor sits above 0.05, so no outcome is resolvable however lopsided it looks,
and the note says so instead of crowning a winner.

### The dataset size is a power decision

Twenty-four tasks, of which six require the calculator, six turn on the fixture
skill and six turn on the fixture memory. That is not a round number chosen for
comfort: with four tasks on an axis, dropping that tool, skill or memory would
be an unresolvable difference *by construction*. Two tasks per axis — which is
what each needed on its face — would have had a floor of p = 0.5.

Each new axis therefore costs six tasks on every arm, and the suite is strictly
sequential. The power floor is the reason; it is also the ceiling on how many
axes this design can carry before a full suite stops being something you run
casually.

Note what the axes now buy. The arms of a suite differ only in the model, so
the skill and memory tasks are not measuring their axes here — they are tasks
no arm can bluff, which is a sharper place to compare two models than a lookup
either of them would get right. Measuring an axis itself takes two suites, one
with it on and one with it off.

The corollary is the counter-intuitive default: **`repeats` is 1.** Repeats
steady a single task's outcome against an unlucky sample; they cannot move the
`2^(1-m)` floor, which is set by how many *tasks* separated the arms. Raising
repeats multiplies what a suite costs and buys no resolution.

### Arms are built per request, not catalogued

An earlier version shipped seven named configurations, each pairing a baseline
against an arm differing in one axis, so a single suite could say what a skill
or a memory was worth. That is strictly more statistical power, and it was
dropped on purpose: reading a verdict required knowing which of seven labels
differed from which other in what, and the picker had to spell four axes out
beside every checkbox to be usable at all.

What replaces it is one arm per model over a context chosen once. The question
a suite answers is narrower — which model is better, on these tasks, with this
context — but it is a question the UI can state in one line and a reader can
check. The axis comparison is still available as two suites, at the cost of
running them both and comparing by hand.

### Statistics are computed on read

A suite file holds runs. The summary is derived. A bug in the statistics is then
a code fix rather than a re-run costing tokens — which matters because a re-run
of the full suite is real money and tens of minutes of wall clock.

### Streaming is a second route, not a flag

`POST /agent/run` and `POST /agent/run/stream` share one service call; the
streaming route passes an emitter and writes frames, the plain route omits it
and returns the aggregate. A `?stream=true` toggle would make the response type
depend on a query parameter, which no client can type.

It is a `POST`, not `EventSource`: `EventSource` is GET-only and the prompt is
up to 8,000 characters, which does not belong in a query string. Reading the
body with `fetch` and a stream reader also gives the client cancellation for
free — and closing the connection aborts the upstream run instead of leaving it
to burn tokens until the deadline.

A suite has **no** non-streaming variant. It is dozens of sequential runs taking
minutes; the result has to be watchable while it builds.

### Frames carry their type in the payload

One JSON object per `data:` line, with a `type` field — matching the shape
Hermes itself uses, and avoiding a dependency on `event:` line support in
intermediaries. `src/common/sse.ts` owns the headers, the 15-second keepalive
and the client-gone signal for both streaming routes.

Each route still needs its own `@HttpCode(HttpStatus.OK)`. Nest assigns a POST's
status (201) *before* the handler body runs, and `@Res()` does not opt out —
taking the response over stops Nest sending a body, not setting the status, so
`flushHeaders()` commits the 201 Nest already assigned. A wrong status cannot be
seen from the frames and `response.ok` is true for a 201, so only an explicit
e2e assertion catches it.

### Catalogues are backend-owned and validated at import

Models, tools, skills and memories are served from
`GET /agent/{models,tools,skills,memories}`; the frontend populates its pickers
from them rather than hardcoding any list. A suite's arms are built from those
same catalogues and every id is checked before the first upstream call, so a
typo fails the request rather than one run into a suite that is already
spending tokens.

The defaults are asymmetric on purpose:

| Field | Omitted means | Why |
| --- | --- | --- |
| `model` | Haiku 4.5 | The catalogue is ordered cheapest first; an unspecified run is the cheap one |
| `tools` | every tool | `[]` has to mean "none" for a no-tool task to be expressible |
| `skills` | **none** | Turning the skills toolset on changes the system prompt Hermes injects — a run that did not ask for that must behave as it did before the axis existed |
| `memories` | **none**, and *pinned* so | Hermes injects `MEMORY.md` and `USER.md` into every run regardless of the toolset, so "none" is not a state the API can simply decline to ask for — it has to be written |

Every axis names catalogue ids rather than carrying content, which is why
`memories` can be caller-controlled at all: a request selects from fixtures the
backend owns, and cannot write arbitrary text into the host's memory store.

### Suites are files, not rows

One JSON file per suite, holding every run in full: output, trace, tool
arguments, usage, Hermes run id. A suite is ~168 runs at roughly 1.1 KB each — a
database would buy nothing, and a file keeps a finished suite readable,
diffable and greppable without the app running. Writes go to a temp file and a
rename, so a reader never sees half a file. The id is validated as a UUID both
at the route (`ParseUUIDPipe`) and in the store, because a URL segment becomes a
filesystem path.

### Single runs are recorded by the controller, not the service

`RunStore` mirrors `SuiteStore` — same file-per-record shape, same atomic
write, same UUID guard — but it is injected into `AgentController` rather than
`AgentService`. The suite runner drives every one of its runs through the same
`AgentService.run`, so recording there would write each suite run twice: once
in the suite's own file, once as a loose run. Two records of one run is two
things to keep in sync and two places to count from. The controller is the
single-run surface, so that is where the single-run record belongs.

The consequence is one call site per route rather than one in the service,
which is the cost of keeping the service unaware of storage. An alternative — a
`persist` flag on `AgentRunOptions` — would move the duplication into the
service's signature and leave each caller still having to pass it.

A failed run is recorded; an abandoned one is not. A cancelled run is a caller
that left, not evidence; but a gateway timeout, a refused bridged run or a
`skill_manage` refusal are exactly the outcomes worth reopening. Those failures
carry the run id in the exception body, so a recorded failure keeps the same id
as the log line and the MCP trajectory written under it.

### Configuration fails at boot, not at the first request

Every environment variable is read with `getOrThrow`. A missing or empty value
stops the process rather than falling back to a default that would produce a
plausible-looking wrong result — a relative `EVAL_TOOLS_STATE_DIR`, for
instance, resolves somewhere Hermes never looks and the tool selection is
silently never seen.

Route paths live in code; only the mount prefix (`API_PREFIX`) is environment.
A path like `/agent/run` has to change on both sides at once, so in an env var
it could drift into a silent 404 with nothing failing at boot. Where the API is
mounted is a deployment concern, like `HOST` and `PORT`.

## Data model

```
Suite
  id, createdAt, completedAt, taskIds[], repeats, total
  configs: EvalConfig[]          ← the arms in full; built per request
  configIds[]                    ← their ids, for suites written before that
  runs: SuiteRun[]

SuiteRun
  configId, taskId, rep          ← identity within the suite
  status: passed | failed | error
  checks: CheckResult[]          ← kind, expected, observed, pass
  error: { statusCode, message } | null
  result: AgentRunResult | null  ← the whole run, inlined

AgentRunResult
  output, model, toolsSelected[], skillsSelected[], memoriesSelected[]
  toolsCalled[]      ← every tool, built-ins included, in order
  toolEvents[]       ← + builtIn, durationMs, isError
  evalToolCalls[]    ← our tools only: args, result, isError, denied
  runId, hermesRunId, createdAt, latencyMs
  usage: { promptTokens, completionTokens } | null

StoredRun                        ← a single run, recorded on its own
  id, createdAt
  request: { input, model?, tools?, skills?, memories? }
  result: AgentRunResult | null
  error: { statusCode, message } | null
```

`error` is not `failed`, and the distinction is load-bearing: an unscorable run
is evidence about the harness, so it is shown but kept out of every denominator.

The whole run is inlined into the suite rather than referenced, so selecting a
cell in the matrix opens that run with no second request and no join.

`skillsSelected` and `memoriesSelected` are recorded per run, not read back off
the config catalogue, because a suite may have narrowed an arm — and because
the catalogue can change under an old suite file. On the client both are
*optional*: a suite written before an axis existed has no such field, and a
missing value has to read as "none" rather than as absent data.

`StoredRun.request` keeps the request *as asked*, not as resolved, even though
`result` already carries the resolved selection. The two differ in exactly the
place that matters: omitting `tools` means every tool and an empty array means
none, and only the request can still tell them apart. A failed run has no
result at all, so without the request it could not say what it had been asked
to do.

## Testing

| Layer | Where | What it pins |
| --- | --- | --- |
| Unit | `src/**/*.spec.ts` | Scoring (pure), statistics (hand-checked values), event-stream parsing, the config patcher's exact diff, the memory pinner's backup discipline, catalogue validation |
| HTTP | `test/*.e2e-spec.ts` | Status codes, validation rejections, SSE framing, the streaming `200` |

The e2e specs set the global prefix and validation pipe themselves and pin the
literal `api/v1`, so they do not depend on a gitignored `.env` being present and
a prefix change has to be made deliberately on both sides. They override
`AgentService`, `HERMES_CLIENT` and `SuiteStore`, so the suite needs no network
and touches no filesystem.

The four duplicated lines across `main.ts` and the two spec files are kept
rather than extracted: there is no indirection to follow, and the duplication is
what makes the specs independent of deployment configuration.

## Deliberately not built

| Not built | Why |
| --- | --- |
| A database | A suite is ~100 KB of JSON written once per run and read on demand |
| Parallel runs | The tool selection is a single slot; parallelism is a correctness bug before it is a speedup |
| An LLM judge | Its variance and calibration would sit on top of an already small sample |
| Partial credit | Needs weights nobody can justify, and breaks the sign test |
| Stored summaries | A statistics fix would become a re-run costing tokens |
| Auth, CORS, rate limiting | Bound to IPv4 loopback for local evaluation; see [`LIMITS.md`](./LIMITS.md) before exposing it |
| Retries | A retried run is a different run; the error status records what happened instead |
