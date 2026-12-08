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
| `DESIGN.md` | Architecture and the reasoning behind each key decision. |
| `RESULTS.md` | One real experiment: memory off against memory on, 24 runs. |
| `LIMITS.md` | What the system cannot do, cannot tell you, or gets wrong. |
| `COSTS.md` | Measured cost per run and per suite, and the levers. |
| `GOTCHAS.md` | Harness traps found while building this, symptom → cause → fix. |
| `results/suites/` | The 24 suites every measured figure is derived from. |

This file is the operator's manual: how to configure it and what each endpoint
does. Start with `DESIGN.md` for why it is shaped this way.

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
| `HERMES_CONFIG_PATH` | Hermes' own `config.yaml`, usually `~/.hermes/config.yaml`. The backend patches up to four keys in it before each run to enforce the run's skills setting, and derives the memory store it pins from the same directory — neither path is relocatable, so there is no separate variable for the second. |

Every one of these is read with `getOrThrow`, so a missing or empty value fails
at startup rather than falling back to a default.

### The Hermes gateway

Hermes runs the agent loop and executes its own tools, so six things in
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
platform_toolsets:
  api_server:
    - eval_tools
memory:
  memory_enabled: true      # default; assumed on, not set by us
  user_profile_enabled: true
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
- **`platform_toolsets.api_server: [eval_tools]`** is what makes `noTools` mean
  anything. Without the row, this platform falls back to its `hermes-api-server`
  preset and the agent quietly has terminal, file, browser, skills and the
  memory tool alongside our two tools — so a task that is supposed to prove the
  agent reached for nothing is scored against an agent that had everything. An
  explicit list is also taken literally: `_explicit_toolsets` in
  `tools/toolsets.py` enables the named keys only, with no composite expansion,
  which is why the skills axis below has to name `skills` rather than inherit
  it.
- **`memory.memory_enabled` and `memory.user_profile_enabled`** both default to
  `true`, and the row above does **not** cover them. It withholds the memory
  *tool*; it does nothing about the memory *text*. api_server builds its agent
  without `skip_memory`, so the store is always loaded and
  `agent/system_prompt.py` folds `MEMORY.md` and `USER.md` into the prompt
  gated on the store existing rather than on the toolset. Whatever the host has
  saved would otherwise join every arm of every suite — measured at a flat
  refusal turning into a confident answer for 70 extra prompt tokens. This
  project does not change these keys: it pins both files before every run (see
  the memory axis below), which works whichever way they are set. `GOTCHAS.md`
  §18 has the full path and the measurement.

MCP servers are discovered at startup, so `hermes gateway restart` is required
after editing the `mcp_servers` block; it drains in-flight runs first. Nothing
else here needs one: `tools.tool_search`, `platform_toolsets` and the `skills`
block are all re-read per turn, and Hermes folds a content digest into its
config cache key for files younger than two seconds, so even two rewrites in
the same second are picked up.

### The skills axis

A configuration is a model, a tool selection, a skill selection and a memory
selection; this section covers the third, the next covers the fourth. Hermes
cannot be given a skill over MCP — MCP carries tools only, and skills are a
separate built-in subsystem — and there is no per-request field for either. So
skills are enforced the same way the tool selection is: the backend writes the
run's setting before the run, as it writes `selection.json`. Skills on is

```yaml
platform_toolsets:
  api_server:
    - eval_tools
    - skills
skills:
  creation_nudge_interval: 0
  external_dirs:
    - <repo>/backend/eval-skills
  platform_disabled:
    api_server: [<every skill under ~/.hermes/skills>]
```

and skills off is the `[eval_tools]` row on its own. Four keys, patched line by
line and nothing else touched — **the original is copied to
`~/.hermes/config.yaml.eval-backup` before the first write**, because silently
rewriting a global config is hostile. A YAML round-trip was the obvious
implementation and is the wrong one: re-emitting the parsed document rewrote
1,431 lines of the real 2,122-line file, because it drops blank lines between
blocks and re-indents a standalone comment block into the mapping above it, so
the comment then reads as documenting a different key.

- **`skills` has to be named explicitly**, per the `platform_toolsets` note
  above. And the toolset is what gates everything else: `_skills_prompt` in
  `agent/system_prompt.py` returns an empty index unless one of `skills_list`,
  `skill_view` or `skill_manage` is in the tool list, so adding the external
  directory alone does nothing at all.
- **`creation_nudge_interval: 0`** because the default nudges the model to save
  a skill every 15 tool iterations. Prompt text that varies with the iteration
  count is not something a comparison can carry.
- **`platform_disabled.api_server`** does two jobs. `~/.hermes/skills` is not
  relocatable — `get_skills_dir()` is `HERMES_HOME/skills` with no config key —
  so without this row the host's own skills join the index and the axis
  measures them too; on this machine that was 44 of them and 4,268 extra prompt
  tokens. Listing them by name, scoped to this platform so the host's other
  platforms keep them, cuts the index to our fixture. The same row is also the
  only thing that makes a selection narrower than the whole fixture directory
  real rather than claimed, since Hermes indexes an external directory whole:
  an unselected fixture skill is disabled by name. Hermes' own
  `ESSENTIAL_SKILLS` cannot be disabled and still appear — `hermes-agent` is
  one, and is irrelevant to these tasks.
- **`skill_manage` cannot be withheld.** The `skills` toolset is indivisible
  (`skills_list`, `skill_view`, `skill_manage` together), and a bare tool name
  in `platform_toolsets` is ignored as an unknown toolset. `skill_manage`
  writes to `~/.hermes/skills`, which every later skills-on run would then find
  in its index — cross-run state. So the backend refuses such a run with a
  `502` naming the tool, exactly as it refuses a bridged one, rather than
  scoring a run that silently changed the conditions for the ones after it.

External skill directories are read-only to the agent
(`tools/skill_usage.py`), so the fixture itself cannot be edited from inside a
run; local skills win on a name collision.

`backend/eval-skills/order-ledger-conventions/SKILL.md` is the fixture. It
states a ledger-reference layout and a refund rule — a flat `6.40` restocking
fee and a retained `10%` handling share — that **cannot be guessed or derived
from an order record**. That is the whole requirement for the axis: if a
skills-off run could reason its way to the answer, the comparison would measure
nothing.

### The memory axis

A configuration is a model, a tool selection, a skill selection **and** a
memory selection. This axis exists because investigating whether it could turned
up a bug in what already shipped: the `platform_toolsets` row above does not
keep memory out of a run, it only keeps the memory *tool* out. The text arrives
by a path no toolset gates, so **every arm of every suite was already getting
whatever the host had saved** — see `GOTCHAS.md` §18 for the mechanism and the
two-run measurement.

So the enforcement is a file write rather than a config patch. Before each run
`publishMemory` (`src/agent/memory.ts`) pins both files Hermes injects:

```
~/.hermes/memories/MEMORY.md   the arm's fixture, §-delimited, or empty
~/.hermes/memories/USER.md     always empty
```

Neither path is relocatable — `get_memory_dir()` is
`get_hermes_home()/"memories"` with no config key, the same trap as
`get_skills_dir()` — so these are the user's own files, and they are
**overwritten with no backup.** Every run derives both from the request, so
there is nothing worth preserving between runs; and the backup this originally
had was worse than none, because `publishSkills` infers "already taken" from
the backup existing, which is sound for a `config.yaml` that always pre-exists
and wrong for a memory file that may not — it recorded the eval's own fixture
as the user's memory. **If the host has memories of its own, copy them
elsewhere before running this.** Stated as a limitation in
[`LIMITS.md`](./LIMITS.md) §4 rather than mitigated.

**The axis is read-only, and that is a deliberate consequence of leaving the
`memory` toolset off.** Hermes' `memory` tool has `add`, `patch` and `remove`
and no read action — reading *is* the prompt injection. Leaving the toolset off
therefore gives an axis with no write path, so unlike skills it needs no
refusal guard: there is no cross-run contamination to catch, and the background
review that would otherwise save memories post-turn requires
`"memory" in agent.valid_tool_names` and never fires.

Three things that bite:

- **Entries are joined by `"\n§\n"`.** Prose written without the delimiter
  parses as one oversized entry, and the store then refuses every later write
  to that file with no visible cause.
- **The load-time threat scan can void a fixture in silence.**
  `load_from_disk` runs `scan_for_threats(scope="strict")` and on a hit
  substitutes `[BLOCKED: …]` **in the prompt snapshot only** — file unchanged,
  no error, run proceeds with no memory. Fixtures are flat declaratives for
  this reason, and a test asserts it.
- **The snapshot is frozen at load**, so the write must land before the run
  starts. It shares `runExclusive`'s single-writer ordering with
  `publishSelection` and `publishSkills` for that reason.

`backend/eval-memories/support-desk-policy.md` is the fixture: six support-desk
facts — escalation codes, a retention period, an internal codename — that
cannot be derived from an order record **and do not overlap the skill
fixture**. Skills own a procedure to follow; memory owns a fact already known.
If both carried the same kind of information the paired sign test could not
attribute a verdict to either axis.

Unlike skills, the per-memory selection is genuinely per-id: the fixtures are
concatenated by the backend rather than indexed wholesale by Hermes, so a
narrower selection needs no `platform_disabled` equivalent to make it real.

### API

`GET /api/v1/agent/models`, `GET /api/v1/agent/tools`,
`GET /api/v1/agent/skills` and `GET /api/v1/agent/memories` serve the four
catalogues as `{ "data": [{ "id": ..., "label": ... }] }`. The frontend
populates its pickers from them rather than hardcoding any of the lists.

`POST /api/v1/agent/run`

Request — `input` is required and non-empty, `model`, `tools`, `skills` and
`memories` are optional and must come from the catalogues. The model catalogue
is ordered cheapest first and omitting `model` runs Haiku 4.5, so an
unspecified run is the cheap one. Omitting `tools` enables every tool; `[]`
enables none, which is what a no-tool task needs.

`skills` is the inverse — omitting it enables **none**, because turning the
skills toolset on changes the system prompt Hermes injects and a run that did
not ask for that should behave as it did before the axis existed. `memories`
defaults to none for a blunter reason: a run that does not ask for memory is
*pinned* to none, rather than left to inherit whatever is in the host's store.
Each selection names catalogue ids, so no request can write arbitrary text into
Hermes' memory:

```json
{
  "input": "What's the total of order A100?",
  "model": "claude-opus-5",
  "tools": ["get_order", "calculator"],
  "skills": ["order-ledger-conventions"],
  "memories": []
}
```

`200` — `output` is the answer; everything else is what the run did:

```json
{
  "data": {
    "output": "Order A100 is shipped, total 49.50.",
    "model": "claude-opus-5",
    "toolsSelected": ["get_order", "calculator"],
    "skillsSelected": ["order-ledger-conventions"],
    "memoriesSelected": [],
    "toolsCalled": ["get_order"],
    "toolEvents": [{ "tool": "get_order", "builtIn": false, "durationMs": 12, "isError": false }],
    "evalToolCalls": [
      {
        "tool": "get_order",
        "args": { "order_id": "A100" },
        "result": "{\"status\":\"shipped\",\"total\":49.5}",
        "isError": false,
        "denied": false,
        "durationMs": 1,
        "at": "2026-12-06T00:20:17.214Z"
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

Every field above is the backend's except `evalToolCalls[].at`, which the MCP
server stamps when the call completed and the backend passes through unread —
`readToolCalls` spreads each trajectory entry, so a field the server adds
reaches the client without the `ToolCall` interface declaring it.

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
| `run.started` | `runId`, `model`, `toolsSelected`, `skillsSelected`, `memoriesSelected` — sent before the upstream call, so a slow run is visible immediately. |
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

Both routes record the run they drove, so an answer survives a page refresh.
`GET /api/v1/agent/runs` lists what has been recorded, newest first, as an
index of id, time, prompt preview, model, status, latency and usage;
`GET /api/v1/agent/runs/:id` returns the whole thing — the request as asked,
the full result with its trace and tool payloads, or the error it failed with.
Each is one JSON file under `EVAL_RUNS_DIR`.

Two things are deliberately not recorded. A run the caller abandoned is
dropped, because a cancelled run is not evidence about anything. And a run
driven by a suite never lands here: the suite stores it, and writing it twice
would make two sources of truth out of one run. Failures *are* recorded — a
refused bridge run and a gateway timeout are exactly the outcomes worth being
able to look at again.

```bash
curl http://127.0.0.1:3000/api/v1/agent/runs
```

### The evaluation

A **task** is a prompt plus the assertions that decide whether a run of it
passed. A **configuration** is a named model, tool selection, skill selection
and memory selection. A **suite** runs every selected configuration against
every task, `repeats` times each, and scores each run.

`src/eval/tasks.ts` holds the twenty-four tasks. Every assertion is deterministic — a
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

`src/eval/configs.ts` builds the arms from the request rather than holding a
catalogue of them: one arm per model named, every arm sharing the same tools,
skills and memory. A head-to-head therefore differs in the model and nothing
else, which is what the paired sign test below needs to attribute a verdict.
Every id is checked against the model, tool, skill and memory catalogues before
anything runs.

The consequence is deliberate and worth stating plainly: **a suite compares
models, not axes.** Asking what the skill or the memory is worth means two
suites over the same models, one with the axis on and one with it off, compared
by hand — the sign test cannot see across suites. The six skill tasks and six
memory tasks still earn their place: with the axis off, no arm can pass them,
so the comparison is being run on tasks the models genuinely cannot bluff.
**Do not turn skills and memory on together when the question is about an
axis**: both answer "did extra context help", so comparing such a suite against
one with both off attributes a difference to neither. Nothing enforces this.
`buildEvalConfigs` passes whatever was requested to every arm, and the UI
offers the two fieldsets independently, because the constraint belongs to the
comparison being drawn rather than to the run — a suite with both on is a
perfectly valid model-vs-model head-to-head, and is the right thing to run when
the models are the question. A suite can also narrow which skills or memories
the arms get, but **every arm gets the same selection**: the only thing that
varies within a suite is the model.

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
the twenty-four tasks require the calculator, six turn on the fixture skill and
six turn on the fixture memory — with only four of any of them, dropping that
tool, skill or memory would have been an unresolvable difference by
construction. Two tasks per axis, which is what each needed on the face of it,
would have had a floor of p = 0.5.

The six memory tasks assert on the answer alone — no `noTools`, even though
they are the natural companions to the two existing no-tool tasks. The
questions are order-adjacent enough that a tooled arm may reach for
`get_order`, and failing a memory-on arm for that would read as "memory did not
help" when the fact was recalled correctly. The facts are invented, so no tool
and no search can supply them; `contains` discriminates on its own. Measured
against the live harness: **6/6 for the memory-on arm and 0/6 for the
memory-off arm, on both Haiku 4.5 and Opus 5.**

**Repeats are not the lever.** The default is one. Each task is won by
whichever arm passed it more often, so repeats only steady a single task's
outcome against a lucky sample; they cannot move the `2^(1-m)` floor, which is
set by how many *tasks* separated the two arms. Raising repeats multiplies what
a suite costs in tokens and buys no resolution.

Measured, one repeat, against the real harness. Each row names the stored suite
it came from, committed under [`results/suites/`](./results/suites):

| Comparison | Tasks | Result | Suite |
| --- | --- | --- | --- |
| Haiku 4.5 vs Opus 5, skill and memory on | 24 | 15/24 each, and they agreed on **every** task — 0 differing, so there is nothing for the sign test to test — **no verdict** | `531fde65` |
| Opus 5 both tools vs Opus 5 lookup only | 12 | 12/12 against 6/12, six tasks apart in one direction, p = 0.031 — **a verdict** | `4796590b` |
| Opus 5 both tools vs Haiku 4.5 both tools | 10 | 10/10 each, nothing separated them — **no verdict** | `aec2872a` |

The first row is the only one reproducible as a single suite today, and is the
most useful: these tasks do not discriminate between those two models at all.
Harder tasks would be the lever, not more repeats.

The other two ran under the **earlier arm shape**, which could put two arms on
the same model with different tools. `buildEvalConfigs` now derives one arm per
model named and deduplicates, so two Opus arms collapse into one: asking the
second row's question today means two suites compared by hand, which loses the
p-value, since the sign test cannot pair across suites. `COSTS.md` notes the
same limitation about the axis row in its cost table. Both are kept because the
second row is the clearest measured example of what a verdict looks like — not
as a recipe.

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

`GET /api/v1/eval/tasks` serves the task catalogue with each task's assertions,
so the UI can name the check that failed. There is no configuration catalogue:
the arms are built per request from `GET /api/v1/agent/models`, `/tools`,
`/skills` and `/memories`, and a stored suite carries the arms it ran in its
`configs` field.

`POST /api/v1/eval/suites/stream`

Streaming only: runs go upstream one at a time, so a suite takes minutes and has
to be watchable while it builds. Every field is optional:

```json
{
  "models": ["claude-haiku-4-5", "claude-opus-5"],
  "tools": ["get_order", "calculator"],
  "skills": ["order-ledger-conventions"],
  "memories": ["support-desk-policy"],
  "repeats": 1
}
```

The omission rules are `POST /agent/run`'s, for the same reasons: omitting
`models`, `tasks` or `tools` means all of them, omitting `skills` or `memories`
means **none**. The asymmetry is not an oversight — turning the skills toolset
on rewrites a key in the host's Hermes config, and memory has to be pinned
rather than left alone or the run inherits whatever the host saved. `[]` is
meaningful for `tools`, `skills` and `memories` and rejected for `models` and
`tasks`, where it has no reading.

`repeats` defaults to **1**, and raising it is almost always the wrong move —
see the power note above. `10` is the cap, which on every model and every task
would be 720 sequential runs.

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
  -d '{"models":["claude-opus-5"],"tasks":["two-order-sum"],"repeats":1}'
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
duration when it finishes, and Cancel aborts the run. Tools, skills and memory
are checkboxes over the backend's catalogues; skills and memory start
unchecked, tools checked, matching what omitting each means on the API. The
memory fieldset says why selecting none is not the same as leaving the store
alone.

Every run started here is recorded, so **Earlier run** reopens one: the output,
the trace with each tool call's arguments and result, and the form restored to
what the run was asked — so running again repeats it rather than making you
reconstruct the selection from the trace. Suite runs are not offered here; a
suite keeps its own under the other tab.

**Suite** picks the models to compare and the tools, skills and memory every
arm shares, and a repeat count, then fills a task × config
matrix as each run is scored — one cell per repeat, green pass, red fail, amber
unscorable. Below it, pass rates with their intervals and the head-to-head
verdict. Selecting any cell opens that run: the checks it applied, what each one
expected and what it actually observed, then the trace with every tool call's
arguments, result and denial, the answer, the skills the run was offered, the
memory it was given, and the Hermes run id. The suite form mirrors the
single-run form — tools, skills and memory, with the same defaults — and adds a
multi-select for the models, which are the arms. Because every arm shares the
rest, the pass-rate table states that shared context once above it rather than
repeating it per row, read off the suite that ran rather than off the form,
which may have changed since.

The suite is the tab that opens, with the single run as the debugging view for
one cell of it. Both stay mounted and the page keeps one width across them: a
suite takes minutes, and switching tabs must neither abort one that is still
running nor resize the page under the reader.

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
