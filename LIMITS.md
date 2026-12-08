# Known limits

What this system cannot do, cannot tell you, or will get wrong. Grouped by what
bites first. Everything here is a limit of the design as built, not a TODO list
— where a limit has a cheap fix, the fix is named.

Companion documents: [`DESIGN.md`](./DESIGN.md) for why the system is shaped
this way, [`COSTS.md`](./COSTS.md) for what it costs, [`RESULTS.md`](./RESULTS.md)
for one experiment run on it and what that one cannot establish,
[`GOTCHAS.md`](./GOTCHAS.md) for the harness behaviours behind several of these.

## 1. What the statistics cannot resolve

**Fewer than six differing tasks cannot produce a verdict.** The comparison is
an exact two-sided sign test over the tasks where two arms disagreed. The
smallest p it can produce is `2^(1-m)` for `m` differing tasks: 0.5 at two,
0.125 at four, 0.0625 at five, 0.031 at six. Below six the floor is above 0.05
and *no* result is significant, however lopsided. The comparison reports this as
`floorP` and says so in its note rather than crowning a winner.

**Repeats do not help.** Each task is won by whichever arm passed it more often,
so repeats steady a single task's outcome and nothing else. They cannot move the
floor. Raising `repeats` to 10 multiplies cost and wall clock by ten and buys no
resolution — see [`COSTS.md`](./COSTS.md). More *tasks* are the only lever.

**The dataset is twenty-four tasks over three orders.** Six need the
calculator, six need the fixture skill, six need the fixture memory, two forbid
tools. It is demonstrably *not* enough to separate Opus 5 from Haiku 4.5:
measured over all twenty-four with the skill and the memory on, they scored
15/24 each and agreed on *every single task* — zero differing, so the sign test
had nothing to test (suite `531fde65`). An earlier ten-task head-to-head was
10/10 each. The honest reading of that result is "these tasks do not
discriminate between these models", not "the models are equivalent". The six
memory tasks do not change that either — both models scored 6/6 with the
memory and 0/6 without it, which separates the fixture cleanly and the models
not at all.

**No task is hard.** Every answer is a lookup, two-step arithmetic, or a
convention lookup. There is no long-horizon work, no ambiguity, no recovery from
a tool error, no multi-turn conversation, no adversarial input. A configuration
that is better at any of those will not show it here.

**One skill, one point on the skills axis.** `AGENT_SKILLS` has a single entry.
The axis measures "this fixture present vs absent", not skill quality, skill
selection among several, or interference between skills.

**One memory, and the same caveat, plus two of its own.** `AGENT_MEMORIES` has
a single entry, so the axis measures "these notes present vs absent". It also
measures only *recall of a stated fact*: the fixture is six flat declaratives,
so nothing here tests whether memory helps on a task requiring inference over
what was remembered, nor what happens as a store approaches its 2,200-char cap
and entries start competing for attention. And because the axis is read-only by
construction, **nothing here measures memory as a capability** — an agent that
writes a useful note and recalls it next session is a different question that
this design deliberately cannot ask.

**The context axes are no longer separable within a suite.** Every arm gets
the same tools, skills and memory, so skills-on-vs-off and
memory-on-vs-memory-off are questions a single suite cannot answer, and any
interaction between the two is unmeasured.

**Entries inside one memory fixture interfere, and `contains` cannot see it.**
Measured: on `order-system-codename`, Haiku answered `"PLUM-8831."` — an
entry from two facts away — then corrected itself mid-answer and named
Fieldstone. It passed, correctly, because the right answer is in the output.
But the first token was wrong, and a check that only looks for a substring
scores a recovered answer and a confident one identically. `escalation-code-lost`
guards the one case worth guarding, with a `notContains` on the neighbouring
code; nothing generalises that.

**A suite compares models and nothing else.** Every arm shares one tools,
skills and memory selection, so the sign test can only ever attribute a verdict
to the model. What a skill or a memory is worth takes two suites over the same
models and a comparison by hand, with no statistic behind it — the earlier
design, which paired each arm against one differing in a single axis, could
test that directly and was traded away for a UI a reader can follow. Nothing
measured here says what either fixture contributes.

**Prompt tokens are not comparable across models, and are not compared.** Hermes
injects a different system prompt per model, so the counts are not commensurable
— the same prompt measured 11,441 on Haiku 4.5 and 15,148 on Sonnet 5. Only
completion tokens and latency are reported, both explicitly descriptive.

**Latency is wall clock on a shared local harness.** It is reported as a median
and is not tested. Anything else running on the machine moves it.

**Runs are not reproducible.** Model sampling is non-deterministic, there is no
seed, and the harness version is not recorded in the suite file. Two identical
suites will not produce identical runs. The suite file also does not record the
Hermes version or a hash of the harness config it ran under, so a suite from
last week cannot be proven to have run under the same conditions as one from
today.

## 2. What the assertions can get wrong

**`contains` is a substring match, normalised for case and for commas only.**
`normalize()` strips `,` inside a three-digit group, so `1,234` satisfies
`1234`. A space- or period-separated thousands group does not. A `contains` for
`15` is satisfied by `150`, by `2015`, and by a model that said "task 15".

**`notContains` collides on substrings.** `missing-order` fails if the answer
contains `pending`; an answer of "no pending record exists for Z999" is correct
and scored as a failure. The task's fixtures avoid this today, but the check has
no word boundary.

**`mustUse` counts a tool as used if *any* call to it was served.** A model that
called `calculator` once with nonsense arguments, got a complaint back, and then
did the arithmetic in its head still satisfies `mustUse(calculator)`. The check
is "did it get the tool", not "did it use the tool correctly".

**A refused call fails `noTools`, and that is intentional** — the agent reached
— but it means a `noTools` task cannot distinguish "did not need a tool" from
"wanted one and was denied".

**There is no check on reasoning, format, tone, or cost.** The grade is a
substring and a tool name. A correct answer wrapped in four paragraphs of
hedging scores identically to a one-line answer.

## 3. Throughput and concurrency

**Everything is sequential, globally.** `selection.json` holds one tool
selection, `~/.hermes/config.yaml` holds one skills setting, and
`~/.hermes/memories/` holds one memory store, so `AgentService` funnels every
run through a single promise chain. Two runs in flight would scope each other's
tools, skills and memory, silently. This is the single largest constraint on the
system: a full 168-run suite takes **~12 minutes** of wall clock, almost all of
it waiting on one upstream run at a time.

**The queue is unbounded and has no backpressure.** `this.tail = mine.then(...)`
appends indefinitely. A burst of requests queues behind the current run with no
limit and no rejection; each queued caller holds an open connection until its
turn. The per-run deadline (5 minutes) does not start until the run begins, so
a queued request can wait arbitrarily long before its own clock starts.

**A suite has no overall deadline.** Only individual runs do, at 5 minutes each.
A 168-run suite where every run times out would take 14 hours before finishing.
Nothing stops it except the client disconnecting.

**Cancellation is checked between runs, not inside them.** `runSuite` tests
`options.signal?.aborted` at the top of each iteration; the signal is also passed
down into the agent run, so an in-flight upstream run is aborted — but the suite
cannot be paused and resumed, only abandoned. An abandoned suite keeps the runs
it finished and is never completed.

**Two concurrent suites interleave.** The serialisation guard is per *run*, not
per suite, so two suite streams started at once produce correct individual runs
in interleaved order. Each suite's paired design survives, but its runs are
spread over twice the wall clock and are more exposed to drift on the shared
harness.

## 4. Coupling to the host

**Six settings outside this repository are load-bearing, and four of them
fail silently.** They live in `~/.hermes/config.yaml`:

| Setting | If wrong |
| --- | --- |
| `mcp_servers.eval_tools` | No `get_order` or `calculator` at all |
| `tools.tool_search.enabled: "off"` | Every run is bridged — caught, as a `502`, but only after the tokens are spent |
| `supports_parallel_tool_calls: true` | Concurrent calls serialise, inflating reported `latencyMs` |
| `platform_toolsets.api_server: [eval_tools]` | **No error.** The platform falls back to its preset and the agent silently has terminal, file, browser, skills and the memory *tool*. Every `noTools` task is then scored against an agent that had everything |
| `memory.memory_enabled` (default `true`) | **No error.** With it on, `MEMORY.md` is injected into every run's system prompt regardless of the toolset. The backend pins the file instead of relying on this key, so the key is load-bearing only in that we must assume it is on |
| `memory.user_profile_enabled` (default `true`) | Same, for `USER.md`, through its own prompt block |

An earlier version of this table claimed the `platform_toolsets` row was what
kept memory out. That was wrong: the row withholds the memory tool, not the
injected text. `GOTCHAS.md` §18 has the mechanism and the measurement.

`EVAL_TOOLS_STATE_DIR` must be the identical absolute path in `backend/.env` and
in the `mcp_servers.eval_tools.env` block. Hermes spawns the MCP server with its
own working directory, so a relative path resolves somewhere else and the tool
selection is never seen — with no error.

**The backend writes to user-global files.** `publishSkills` patches
`~/.hermes/config.yaml` before each run whose desired state differs from the
file's. It patches up to four keys (one — the toolset list — when skills are
off; four when they are on) and nothing else, and the original is copied once to
`config.yaml.eval-backup`. But the file is still shared with every other Hermes
client on the machine, and `skills.platform_disabled` is scoped only to the
`api_server` platform — the rest of the host's Hermes usage sees the
`platform_toolsets`, `external_dirs` and `creation_nudge_interval` changes too.

**`publishMemory` destroys data, and this is the sharpest limitation in this
document.** It overwrites `~/.hermes/memories/MEMORY.md` and `USER.md`
wholesale, **with no backup**, before every run. There is no platform scoping
to limit the blast radius either — the host's own CLI and messaging sessions
read the same two files — so a machine whose owner has used Hermes normally
loses their memory store the first time a run executes here, unrecoverably.
Copy it elsewhere before running this.

That is a decision, not an oversight. A backup was built first and removed:
the `publishSkills` pattern infers "already taken" from the backup existing,
which holds for a `config.yaml` that always pre-exists and fails for a memory
file that may not — it recorded the eval's own fixture as the user's memory
(`GOTCHAS.md` §18). Since every run derives both files from the request, a
backup protects nothing about the *evaluation*; it only ever protected the
user's own data, and it did that wrongly. Correct recovery would need the
store copied outside `~/.hermes` with provenance, which is more machinery than
a local eval harness should own.

The axis is better than skills in one respect: it writes no config key at all,
and the `memory` toolset stays off for every arm, so no run can add to or edit
what it was given.

**The last run's state persists.** If the process exits after a skills-on run,
the config stays skills-on until the next run rewrites it; likewise the memory
store keeps the last arm's fixture. `config.yaml.eval-backup` is never restored
automatically, and for the memory store there is nothing to restore from.

**Editing the `mcp_servers` block requires `hermes gateway restart`.** MCP
servers are discovered at startup. The other three settings are re-read per
turn, which is the only reason the per-run config write works at all.

**`~/.hermes/skills` is not relocatable.** `get_skills_dir()` is
`HERMES_HOME/skills` with no config key, so the host's own skills join the index
whenever the skills toolset is on. They are suppressed by listing every name in
`skills.platform_disabled.api_server`, recomputed on each write — which means a
skill installed on the host *between* the write and the run would leak in.

**`~/.hermes/memories` is not relocatable either.** `get_memory_dir()` is
`get_hermes_home()/"memories"` with no config key, the same trap, and here
there is no `platform_disabled` equivalent to fall back on: the only way to
control what a run is given is to write the files.

**`ESSENTIAL_SKILLS` cannot be suppressed.** Hermes' own `hermes-agent` skill
stays in the index whatever `platform_disabled` says. It is irrelevant to these
tasks, but it is not zero tokens and it is not zero influence.

## 5. Silent failure modes still open

These are the ones with no guard. Each produces a plausible-looking wrong
result.

**A missing or corrupt `selection.json` enables every tool.**
`eval-tools-mcp/server.mjs` falls back to `Object.keys(TOOLS)` on any read or
parse failure. A `noTools` or lookup-only arm would then silently have both
tools, and its runs would be scored as if it did not. Fail-closed (deny every
tool when the selection cannot be read) would turn this into a visible failure.

**A `runId` mismatch loses the denial flags.** `readToolCalls` filters
`trajectory.jsonl` by `runId`; entries written with `runId: null` — which is
what the fallback above produces — are dropped. `evalToolCalls` is then empty,
`denials()` returns an empty set, and `mustUse` falls back to bare presence in
`toolsCalled` — the exact bug that `denied` was introduced to fix.

**A tool that started and never completed is reported as a successful call.**
`hermes-runs.ts` emits leftover starts with `isError: false` on a clean
`run.completed`. It has to appear for `noTools` to fail on it, but the outcome is
asserted rather than observed.

**The bridged-run and `skill_manage` guards fire after the fact.** Both are
detected from the completed run's tool calls, so the tokens are already spent
and, in the `skill_manage` case, a skill may already have been written to
`~/.hermes/skills`. The error message says to remove it; nothing does so
automatically. The memory axis needs no equivalent guard — there is no write
tool to catch — but that is a property of Hermes' current `memory` tool, not a
guarantee: a read action added to it, or an external memory provider
(`agent._memory_manager`, which injects its own prompt block), would reopen
this.

**A fixture voided by the load-time threat scan is indistinguishable from a
memory that did not help.** `load_from_disk` replaces a matching entry with
`[BLOCKED: …]` in the prompt snapshot only — file unchanged, no error, run
proceeds. A test asserts the shipped fixtures are flat declaratives, but the
assertion approximates Hermes' pattern set rather than running it, so a future
fixture could still trip a pattern the test does not model. The suite would
report it as a null result.

## 6. Storage and scale

**`trajectory.jsonl` grows forever and is read in full for every run.**
`readToolCalls` reads the whole file and filters by `runId`, so the cost of
reading one run's tool calls is O(all tool calls ever recorded). It is 356 lines
today, so this is theoretical — but there is no rotation, no truncation per run,
and no index.

**A suite's file is rewritten after every run.** `save(suite)` serialises the
entire suite each time, so a 900-run suite performs ~450 MB of cumulative writes
to store a ~1 MB file. Fine at the current scale, quadratic in principle. The
alternative — appending each run to a log and assembling on read — would trade
that for a more complex reader.

**`GET /eval/suites` parses every suite file in full.** `SuiteStore.list()`
calls `load()` per file — reading and `JSON.parse`-ing every run of every suite
— just to produce an index entry containing counts and ids. A hundred full
suites is ~12 MB of parsing per request.

**`GET /agent/runs` has the same flaw, and a worse exposure to it.**
`RunStore.list()` parses every recorded run to build an index of previews.
A run is ~1 KB against a suite's ~30 KB, so each file is cheaper — but a
single run takes seconds to create where a suite takes minutes, so the
directory grows far faster. Nothing prunes it and there is no cap: the
listing degrades in proportion to how much the single-run tab has been used,
and the only remedy today is deleting files by hand.

**The frontend holds a whole suite in memory and renders a cell per repeat.**
At the cap (3 models × 24 tasks × 10 repeats) that is 720 runs with their full
results — roughly 830 KB through SSE and 720 cells in the matrix. Untested at
that size.

**A recorded run is a snapshot, not a reproduction.** Reopening one restores
the request and the result, and the form is restored with it so the run can be
repeated — but repeating it runs the model again. Nothing about a stored run is
replayed through the harness, and nothing guarantees the same answer: model
output is not deterministic, and the fixtures, the catalogues and the harness
config may all have moved since.

## 7. Operational and security

The backend binds `127.0.0.1` and is intended for local evaluation. Before it is
exposed anywhere:

| Missing | Consequence |
| --- | --- |
| Authentication | Every route is open; `POST /agent/run` spends money on the configured provider |
| Rate limiting | Nothing bounds request volume; the unbounded queue above makes this worse |
| CORS configuration | Not set, so browser access works only through the Vite dev-server proxy; a deployed frontend on another origin would be blocked |
| Request size limit | Only Express's 100 KB JSON default plus the 8,000-character `input` cap |
| Secret handling | `HERMES_API_SERVER_KEY` comes from `.env` on disk; there is no vault integration or rotation |
| Path containment | Suite ids are UUID-validated at the route *and* in the store, which covers the only user-controlled path segment — but `EVAL_SUITES_DIR` and `EVAL_TOOLS_STATE_DIR` are trusted as given |

**Observability is logs only.** `Logger` lines record a run's outcome, model and
tool calls. There are no metrics, no traces, no health endpoint, and no
structured log output. The things worth alerting on — bridged-run rate, error
rate per arm, p95 run latency, tokens per suite — are all derivable from suite
files after the fact and from nothing in real time.

**There is no cost accounting.** `usage` is recorded per run but never
aggregated, priced, or capped. A suite's spend is only knowable by reading the
files afterwards; see [`COSTS.md`](./COSTS.md).

**No retries anywhere.** An upstream fault becomes an `error` run. This is
deliberate — a retried run is a different run — but it means a transient blip
costs a cell in the matrix.

## 8. Known documentation drift

Noted while writing these documents, for accuracy rather than as defects:

- `README.md` and `.env.example` both describe `publishSkills` as patching
  "four keys ... before each run". It patches **up to** four: with skills off
  only `platform_toolsets.api_server` is touched, and the write is skipped
  entirely when the file already matches the desired state.
- `README.md`'s assertion table says `contains` ignores "digit group
  separators". `normalize()` strips commas only.
- `GOTCHAS.md` §1 says the MCP prefix is "covered by a test that asserts the
  prefix"; the assertion lives in `agent.service.spec.ts` (via the generated
  system prompt), not in a spec beside `order-tools.ts`.
- `GOTCHAS.md` §16 cites 7,191 prompt tokens for a one-skill run. Measured
  skills-on runs report 10,450–31,646, because `promptTokens` accumulates across
  a run's turns — see [`COSTS.md`](./COSTS.md). The two figures measure different
  things, not a contradiction.
- **Resolved, and worth recording because it was a correctness bug rather than
  drift.** §4 above and `GOTCHAS.md` §15 both stated that
  `platform_toolsets.api_server: [eval_tools]` was what stopped the agent
  having memory. It stops it having the memory *tool*. Both now say so, and
  `GOTCHAS.md` §18 documents the injection path with the two-run measurement
  that proved it.
- `run-agent.dto.ts` carried a comment claiming "memory stays backend-owned" —
  a policy for an axis that did not exist, and one the harness was violating in
  the other direction. Corrected when `memories` was added.
