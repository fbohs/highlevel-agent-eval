# Gotchas

Traps found while moving this project from the Anthropic SDK to the local Hermes
agent harness. Nearly all of them **fail silently** — no error, no warning, just
a plausible-looking result that is wrong. For an eval platform that is the worst
possible failure mode, so each one is written as symptom → cause → fix.

Verified against `hermes-agent 0.23.6` on `http://127.0.0.1:8642/v1`.

---

## 1. MCP tool names are double-underscored, and the docs say otherwise

**Symptom.** Every run opened with a `tool_search` call before the agent touched
the tool it was told to use. Extra latency, extra tokens, and on a short task the
agent can give up and answer without the tool — which an eval scores as the model
failing to use a tool it was never able to name.

**Cause.** The MCP docs' prefix table
(`website/docs/user-guide/features/mcp.md`) states:

```
mcp_<server_name>_<tool_name>      ->  mcp_filesystem_read_file
```

The actual registered name uses **two** underscores on both joins. From the live
`/v1/runs/{id}/events` stream:

```json
{"event": "tool.started", "tool": "mcp__eval_tools__get_order", ...}
```

So our system prompt named `mcp_eval_tools_get_order`, which matches nothing, and
the agent had to go looking.

**Fix.** `MCP_PREFIX = 'mcp__eval_tools__'` in
`backend/src/agent/tools/order-tools.ts`. Covered by a test that asserts the
prefix, because nothing else catches it — the wrong name still "works", just
worse.

**Lesson.** Read tool names off the event stream, not out of the docs.

**Correction (see 12).** The wrong name was not why `tool_search` opened every
run: MCP tools were *deferred*, so the tool was not in the model's tool list
under any name. With the right name the model stopped searching and started
calling `tool_call` with malformed arguments instead — one wasted attempt per
tool rather than one wasted search per run. "Zero built-in tools" came later,
from turning deferral off.

---

## 2. A bare `model` is ignored — it does not error, it echoes

**Symptom.** Sending `model: "garbage-model"` returned HTTP 200 with a normal
answer, `"model": "garbage-model"` echoed back, and **byte-identical token
counts** to a real request. Three models in a dropdown would all have been served
by the same one while reporting three different labels.

**Cause.** Documented, but easy to miss — `api-server.md`:

> Bare `model` values on the OpenAI-compatible endpoints are opt-in … a `model`
> value sent WITHOUT a `provider` is therefore ignored unless you enable
> `direct_model_requests: true`. Requests that include an explicit `provider`
> always honor the requested model.

The gateway default is `model.default: "claude-sonnet-5"` in
`~/.hermes/config.yaml`, so every run was Sonnet 5.

**Fix.** Always send `provider` alongside `model` (`HERMES_PROVIDER=anthropic`).
With it, `claude-haiku-4-5` and `claude-opus-5` produce visibly different
responses and prompt-token counts, and a bogus model finally 404s.

**Lesson.** A model id echoed back in a response is not evidence it was used.

---

## 3. Upstream failures arrive as HTTP 200 with the error as the answer

**Symptom.** A request naming an unroutable model returned `200` and this as the
assistant's `content`:

> "Anthropic didn't answer after 3 attempts … Provider said: HTTP 404: model:
> totally-fake-model"

**Cause.** On `/v1/chat/completions`, Hermes surfaces provider failures as a
normal completion with `finish_reason: "error"`.

**Fix.** Treat `finish_reason === "error"` as a failure, not an answer. On the
runs API the equivalent is a terminal event other than `run.completed`
(`run.failed` / `run.cancelled` / `run.interrupted`).

**Lesson.** Check `finish_reason` before reading `content`. An eval that skips
this scores error messages as model output.

---

## 4. Client-supplied tool schemas are silently dropped

**Symptom.** Sending a correct OpenAI `tools` array with a `get_order` function
produced no `tool_calls` and no error. The model replied:

> "No `get_order` tool is available in your environment."

**Cause.** Hermes runs tools on its own host. `/v1/capabilities`:

```json
"runtime": { "mode": "server_agent", "tool_execution": "server",
             "split_runtime": false }
```

There is **no per-request tool field** on `/v1/chat/completions`,
`/v1/responses`, or `/v1/runs`. Passing toolset names (`tools: ["web"]`) is
ignored too — identical token counts, full toolset still available.

**Fix.** Give Hermes your tools over MCP (`backend/eval-tools-mcp/`), registered
in `~/.hermes/config.yaml` and discovered at startup.

---

## 5. Per-request tool scoping does not exist

**Symptom.** Wanted the frontend's tool checkboxes to restrict what the agent
could call. No API field does this.

**Cause.** MCP tool filtering (`tools.include` / `tools.exclude`) is **config-level
and read at startup**. `/v1/toolsets` is read-only.

**Fix.** Enforce it in our own MCP server: the backend writes
`selection.json` (`{runId, allowed}`) before each run, and the server refuses a
tool outside `allowed`, returning text the model can read. Verified — a
deselected `calculator` is called, denied, and recorded with `denied: true`.

**Do not flag the denial `isError`** — that is what first shipped, and it opens
Hermes' circuit breaker against our own server. See 13.

**Caveat.** `selection.json` holds one selection at a time, so two runs in
flight would scope each other's tools — silently, with a plausible answer either
way. `AgentService` therefore serialises every run through a promise chain, which
covers the suite runner and the single-run UI together. A suite is strictly
sequential as a result, and that is what sets how long one takes.

---

## 6. The runs SSE stream hides the event type inside `data`

**Symptom.** A standard SSE client keyed on event names receives nothing useful.

**Cause.** Frames look like this — no `event:` line, the type is a JSON field:

```
id: 8
data: {"event": "tool.started", "tool": "mcp__eval_tools__get_order", "tool_call_id": "toolu_01...", "seq": 8}
```

`: open` and `: keepalive` comment lines also appear (the latter every 10s).

**Fix.** Parse `data:` payloads and switch on the inner `event` field. See
`backend/src/agent/hermes-runs.ts`.

---

## 7. Tool previews are empty for MCP tools

**Symptom.** `tool.started` / `tool.completed` name the tool but carry
`"preview": ""`, so arguments and results are unavailable from the stream.

**Cause.** Previews are best-effort, redacted, and truncated to 500 characters —
and empty for MCP tools in practice.

**Fix.** Two complementary sources, which is why the result object has both:

| Need | Source |
|---|---|
| Every tool call, built-ins included, in order | `/v1/runs/{id}/events` → `toolsCalled`, `toolEvents` |
| Arguments, results, denials for our tools | MCP `trajectory.jsonl` → `evalToolCalls` |

Neither alone is sufficient. The MCP log cannot see built-ins; the event stream
cannot see arguments.

---

## 8. `/v1/chat/completions` cannot grade a no-tool task

**Symptom.** A `noTools: true` task passed even when the agent used
`web_search` or `execute_code`.

**Cause.** Chat Completions returns only the final text. The Responses API is no
better — `api-server.md`:

> Tool calls in the `output` array were already executed server-side … **never
> as pending calls for the client to execute.**

Built-in tool usage is invisible on both.

**Fix.** Use `POST /v1/runs` + `GET /v1/runs/{id}/events`. A denied-calculator
run now reports `[tool_search, tool_describe, calculator]` — the two built-ins
were previously unobservable.

---

## 9. Prompt-token counts are not comparable across models

**Symptom.** The same prompt reported 11,441 prompt tokens on Haiku 4.5 and
15,148 on Sonnet 5.

**Cause.** Hermes injects its own system prompt and tool definitions on every
call, and their size differs per model. A bare "reply OK" costs ~15,000 prompt
tokens.

**Fix.** Don't compare raw `promptTokens` across models. Measure a per-model
baseline (one near-empty prompt) and subtract it, or compare only
`completionTokens` and latency.

---

## 10. Single runs are not evidence

Haiku 4.5 and Sonnet 5 came back 2 ms apart on one task (2199 ms vs 2201 ms).
That is noise. Any comparison needs N runs per model and a median before it means
anything.

**What this cost in the end.** Repeats are not the lever people expect. The
comparison is paired across tasks, so what decides whether a difference can be
detected at all is the number of *tasks the two configurations differ on*: the
smallest two-sided p a sign test can produce is `2^(1-m)` for `m` differing
tasks, which is 0.0625 at five and 0.031 at six. Under six differing tasks no
amount of repeating resolves anything. See `backend/src/eval/stats.ts`.

---

## 11. Nest commits `201` on a POST before the handler body runs

Not a Hermes trap — ours, found while forwarding the runs stream to the browser.

**Symptom.** `POST /api/v1/agent/run/stream` returned `201 Created` with
`content-type: text/event-stream`. The stream itself was correct and nothing
complained: `response.ok` is true for a 201, so the frontend read every frame
happily. Only an e2e assertion on the status caught it.

**Cause.** `router-execution-context.js` applies the status before it calls the
handler:

```js
const httpStatusCode = httpCode ?? this.responseController.getStatusByMethod(requestMethod);
// ...
this.responseController.setStatus(res, httpStatusCode);   // before the handler
```

`getStatusByMethod(POST)` is `201`. Taking the response over with `@Res()` does
not opt out of this — the `isResponseHandled` flag it sets only stops Nest
*sending a body*, so `res.flushHeaders()` in the handler commits the `201` Nest
already assigned. By the time the first frame is written the status is
unchangeable.

**Fix.** `@HttpCode(HttpStatus.OK)` on the streaming route, same as the
non-streaming `POST /agent/run` already carries.

**Lesson.** `@Res()` hands you the body, not the status line. Assert the status
on a streaming route explicitly: a wrong one cannot be seen from the frames, and
the response is already committed by the time you could notice.

**Also worth knowing.** Nest 12's own `@Sse()` decorator takes a `method`
option, so it is not GET-only as it once was. We still write frames by hand
through `@Res()`: `@Sse()` wants an `Observable<MessageEvent>`, and the Hermes
client pushes through a callback, so it would mean bridging a callback into a
`Subject` for no gain. Same status trap would apply either way — `setStatus`
runs before the SSE branch.

---

## 12. MCP tools are hidden behind a bridge, so every call costs two attempts

**Symptom.** Each tool appeared to be called twice, the first attempt doing
nothing. From `~/.hermes/logs/agent.log`:

```
17:20:24 Tool tool_call returned error: {"error": "tool_call to
  'mcp__eval_tools__calculator' is missing required argument(s): a, b, op.
  The tool was NOT invoked. ..."}
17:20:26 tool mcp__eval_tools__calculator completed (0.01s, 19 chars)
```

Our MCP server never ran anything twice — `trajectory.jsonl` has one line per
call. The duplication is in the model's attempts, and in `toolsCalled`.

**Cause.** Progressive tool disclosure (`hermes-agent/tools/deferral.py`). Any
tool whose toolset starts with `mcp-` is *always* deferrable
(`is_deferrable_tool_name`), and deferral activates whenever one deferrable tool
exists (`should_activate`). Our two tools are then removed from the
model-visible tool array and replaced by `tool_search`, `tool_describe` and
`tool_call`:

```
tool_search activated (tier 1): 15 core/visible tools kept, 8 deferred
```

Because our system prompt gives the exact tool name, the model skips
`tool_describe` and calls `tool_call` with flat arguments instead of the
`{"calls":[{"name","arguments"}]}` envelope. `validate_deferred_call_args`
rejects that locally — the tool is never invoked — and the model retries
correctly. Two attempts per tool, and a run that measures the bridge.

**Fix.** `tools.tool_search.enabled: "off"` in `~/.hermes/config.yaml`. It is
read per request, so no restart. There is no per-server opt-out: `defer:` only
replaces the curated *core* list, and an MCP tool is deferrable whatever it
says. Because that lives outside the repo, `AgentService` also refuses any run
whose tool calls include a bridge tool (`502`, naming the setting) instead of
returning a result that cannot be compared with a direct-call run.

**Lesson.** Confirm the model can see the tool at all. A correct tool name in a
prompt proves nothing about the tool array the provider was sent.

---

## 13. Our own denials opened a circuit breaker against our own server

**Symptom.** A legitimate `get_order` failed with an error about *earlier*
calls, in a later run:

```
Tool mcp__eval_tools__get_order returned error: {"error": "MCP server
  'eval_tools' rejected the last 3 calls ... Paused for ~59s. Do NOT repeat
  the same call"}
```

**Cause.** An MCP result flagged `isError` is rendered as `{"error": ...}`
(`tools/mcp/handlers.py`), and `_record_call_outcome` counts any payload with an
`error` key as a breaker strike. Threshold 3, cooldown 60 s — and the counter is
keyed per server, **not per run**. Our tool-selection denials and argument
complaints were all `isError`, so a single no-tool run reached the threshold by
itself and the breaker then blocked real calls in the next run.

**Fix.** `eval-tools-mcp/server.mjs` never sets `isError` on the wire. The text
still tells the model what went wrong, and `trajectory.jsonl` keeps `isError`
and `denied` for grading, which reads them from there anyway.

**Lesson.** On a shared harness, an error result is not free: something upstream
is counting it. Decide what the error is *for* before using the error channel.

---

## 14. A refused tool call still arrives as a tool call

**Symptom.** A configuration with the calculator deselected *passed*
`two-order-sum`, a task whose whole point is that the calculator was used:

```
opus-lookup-only  two-order-sum  passed  ✓contains(169.5) ✓mustUse(get_order) ✓mustUse(calculator)
```

The answer was right — the model did the arithmetic in its head and said so —
and `calculator` was sitting in `toolsCalled`.

**Cause.** Our own enforcement from 13. The model calls a tool outside the run's
selection, `eval-tools-mcp` refuses it and returns text rather than an error
(13), and Hermes reports the whole exchange as a normal `tool.started` /
`tool.completed` pair. So `toolsCalled` records *reaching* for a tool, not
*using* one — and a `mustUse` check written against it scores a configuration as
having a tool it does not have. The configuration that was supposed to be the
clearest negative control was the one it broke.

**Fix.** `scoreRun` reads `denied` out of the MCP trajectory and treats a tool
whose every call was refused as not used. The failing check now reads
`observed: get_order, calculator (denied)`, which is also the clearest possible
explanation in the run inspector. `noTools` deliberately keeps the opposite
rule: a refused call still fails it, because the agent still reached.

**Lesson.** When you enforce something yourself, decide what the enforcement
looks like to the grader *before* the grader reads it. `toolsCalled` answers
"what did the model attempt", not "what did it get".

---

## 15. An explicit `platform_toolsets` row is what makes `noTools` mean anything

**Symptom.** None, which is the problem. Runs complete, answers look right, and
`noTools` tasks pass — while the agent has a full desktop toolset it was never
supposed to have.

**Cause.** `platform_toolsets.api_server` was required for this project and
documented nowhere: not the README, not here, not
`eval-tools-mcp/README.md`. Without the row the platform falls back to its
`hermes-api-server` preset, so terminal, file, browser, skills and memory are
all available alongside our two MCP tools. Every `noTools` task is then scored
against an agent that had everything, and a `mustUse` task can be satisfied by
a built-in doing the work instead.

**Fix.** The row is now documented in the gateway section of the root README,
with the reason, next to the other three keys.

**Also worth knowing.** An explicit list is taken literally.
`_explicit_toolsets` (`tools/toolsets.py`) enables the named keys only and does
no composite expansion, so `[eval_tools]` really is two tools and nothing else
— and anything else you want, the skills toolset included, has to be named.

**Lesson.** A setting whose absence produces no error and a plausible result is
the one most worth writing down. We had three of those documented and a fourth
that nobody had noticed was load-bearing.

---

## 16. Enabling skills imports whatever the host happens to have installed

**Symptom.** Turning the `skills` toolset on for the eval put **44 unrelated
skills** into the agent's system-prompt index — `apple-notes`, `manim-video`,
`systematic-debugging` — along with 4,268 extra prompt tokens. The axis would
have been measuring the host's skill library, not the fixture under test.

**Cause.** The skill index is the union of every skill directory, and
`~/.hermes/skills` is not relocatable: `get_skills_dir()` is
`HERMES_HOME/skills` (`hermes_constants.py`) with no config key to point it
elsewhere. Adding `skills.external_dirs` adds the fixture; it does not replace
anything.

**Fix.** `skills.platform_disabled.api_server`, listing every name found under
`~/.hermes/skills`, recomputed on each write so it cannot go stale. Scoped to
the eval platform, so the host's CLI and messaging sessions keep their skills.
Measured: 44 skills and 11,459 prompt tokens down to 1 and 7,191.

**The useful half.** The same row suppresses an **external-dir** skill by name,
verified on the live harness. Hermes indexes an external directory whole, so
this is the only thing that makes a selection narrower than the whole fixture
directory real rather than merely recorded — which is what lets the suite offer
per-skill checkboxes that actually do something.

**What cannot be fixed.** `ESSENTIAL_SKILLS` are exempt from
`platform_disabled`, so `hermes-agent` stays in the index whatever you do. It
is irrelevant to these tasks, but it is not zero.

**Lesson.** "Enable the subsystem" and "enable my fixture" are different
things. Check what else came through the door.

---

## 17. A YAML round-trip is not a safe way to patch someone's config

**Symptom.** Changing four keys in `~/.hermes/config.yaml` rewrote **1,431 of
its 2,122 lines.** The file still parsed, Hermes still worked, and nothing
complained.

**Cause.** `yaml`'s `parseDocument` → `toString` is comment-preserving but not
layout-preserving. On a file that is mostly commented defaults it collapses the
two-space gutter before a trailing comment, drops blank lines between blocks,
reprints `[a, b]` as `[ a, b ]`, and — worst — re-indents a standalone
column-0 comment block into the mapping above it, so a block documenting the
next section reads as documenting the previous key.

**Fix.** Patch lines, not documents (`src/agent/skills.ts`). Find a key by
walking the path within each parent's block — `api_server` appears twice in
that file under different parents — replace only the contiguous `- ` items
under it, and insert a missing key directly beneath its parent so no existing
line moves. The resulting diff is exactly the keys changed, and a test pins
that by asserting the whole set of changed lines.

**Lesson.** For a config you do not own, "it still parses" is not the bar. A
1,400-line diff is indistinguishable from vandalism in a `git diff`, and the
comment that moved is the one someone will read next year and believe.

---

## Repo-specific

- **Restarting the gateway** is required after editing the `mcp_servers` block
  of `~/.hermes/config.yaml` — MCP servers are discovered at startup.
  `hermes gateway restart` drains in-flight runs first. It is **not** required
  for `tools.tool_search`, `platform_toolsets` or the `skills` block: those are
  re-read per turn, and `config_cache_version` folds a content digest in for
  files younger than two seconds, specifically so a same-second same-size
  rewrite is not served from cache. Verified empirically before the per-run
  config write was built on it.
- **`~/.hermes/config.yaml.eval-backup`** is the config as it was before this
  project first wrote to it. `AgentService` copies it once, on the first write,
  and never refreshes it — refreshed per write it would only ever be a copy of
  our own last patch. (An earlier note here pointed at
  `config.yaml.bak.20261206-171918`; that file is gone, which is the reason the
  backup is taken by the code now rather than by hand.)
- **`EVAL_TOOLS_STATE_DIR`** must be the same absolute path in `backend/.env`
  and in the `mcp_servers.eval_tools.env` block of `~/.hermes/config.yaml`.
  Hermes spawns the MCP server with its own working directory, so a relative
  path silently resolves somewhere else and the selection is never seen.
- **`supports_parallel_tool_calls: true`** on the `eval_tools` entry. Without
  it Hermes serialises concurrent calls to this server, which inflates the
  `latencyMs` the platform reports. Each of our calls is independent.
- **`tool_call_id` is omitted when empty** on the runs stream
  (`_call_id` in `gateway/platforms/api_server_runs.py`), and the orders task
  calls one tool twice in parallel. Correlating `tool.started` with
  `tool.completed` on the name alone therefore leaves one start unmatched,
  which `hermes-runs.ts` used to report as a third, failed call. It counts
  outstanding starts per key instead. A leftover start on a clean
  `run.completed` is reported as a call with `isError: false`: it has to appear
  for `noTools` to fail on it, but a completion we never saw is not evidence of
  failure.
