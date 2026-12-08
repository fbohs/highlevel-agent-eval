# Approximate costs

What it costs to run this system, measured rather than guessed. Every figure in
the "measured" tables below comes from the 421 runs with recorded `usage` in
[`results/suites/`](./results/suites) — 24 suites run against the live Hermes
harness, every one of them committed so that any figure here can be recomputed
from the raw records rather than taken on trust.

That directory is a snapshot, not the live one. The app writes suites to
`EVAL_SUITES_DIR` (`backend/.eval-suites/`, gitignored, because a working
directory the app writes to should not dirty the tree on every run); the
snapshot is copied from it deliberately.

Companion documents: [`DESIGN.md`](./DESIGN.md), [`LIMITS.md`](./LIMITS.md),
[`RESULTS.md`](./RESULTS.md).

## Where the money goes

All of it is model tokens. The backend, the frontend, the MCP server and the
Hermes gateway are four local Node processes; there is no cloud spend, no
database, no queue and no object store. Storage is ~1.1 KB per run on local
disk.

So the cost of this system is the cost of the agent runs it drives, and the
driver of *that* is turns, not tasks: Hermes re-sends the whole conversation on
each step of the agent loop, so a run's `promptTokens` accumulates across its
turns.

The evidence is in the measurements. Holding model and prompt fixed, prompt
tokens scale with the number of tool calls:

| Haiku 4.5 run | Tool calls | Turns | Prompt tokens | Per turn |
| --- | --- | --- | --- | --- |
| `no-tool-knowledge` | 0 | 1 | 1,952 | 1,952 |
| `order-status` | 1 | 2 | 4,088 | 2,044 |
| `two-order-sum` | 3 | 4 | 6,793 | 1,698 |
| `order-average` | 4 | 5 | 7,196 | 1,439 |

A tool call is therefore not cheap — it costs another full replay of the
context. **Every extra tool call adds roughly 2,000 prompt tokens on Haiku and
2,300 on Opus**, before the tool's own result.

## Model rates

Anthropic first-party API rates, per million tokens. These are the rates that
apply because `HERMES_PROVIDER=anthropic` routes turns to the Anthropic API.

| Model | Input | Output | In the catalogue | Measured here |
| --- | --- | --- | --- | --- |
| `claude-haiku-4-5` | $1.00 | $5.00 | yes (default) | yes, extensively |
| `claude-sonnet-5` | $3.00 | $15.00 | yes | no — every Sonnet figure below is derived |
| `claude-opus-5` | $5.00 | $25.00 | yes | yes |

All three are arms of a default suite now, so a default suite includes a model
nothing here has measured.

Opus 5 is **5× the input and output price of Haiku 4.5**. That ratio, not the
token counts, is what dominates a suite's bill.

Re-check rates before quoting them in a budget — this table is a snapshot, and
Sonnet 5's introductory $2/$10 rate expired on 2026-08-31.

## Cost of one run

Measured medians, by what the run actually did. Cost is
`prompt/1e6 × input + completion/1e6 × output`.

| Model | Run shape | n | Prompt | Completion | Latency | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| Haiku 4.5 | no tools | 11 | 1,952 | 7 | 1.3 s | **$0.0020** |
| Haiku 4.5 | one lookup | 21 | 4,088 | 81 | 2.5 s | **$0.0045** |
| Haiku 4.5 | lookup + calculator | 18 | 6,793 | 241 | 4.3 s | **$0.0080** |
| Haiku 4.5 | skills, ledger reference | 6 | 12,648 | 269 | 5.4 s | **$0.0140** |
| Haiku 4.5 | skills, refund | 6 | 20,227 | 440 | 7.6 s | **$0.0224** |
| Haiku 4.5 | memory task, memory off | 6 | 1,960 | 71 | 2.1 s | **$0.0023** |
| Haiku 4.5 | memory task, memory on | 6 | 2,152 | 9 | 1.4 s | **$0.0022** |
| Opus 5 | no tools | 21 | 2,283 | 7 | 2.3 s | **$0.0116** |
| Opus 5 | one lookup | 40 | 4,768 | 85 | 3.8 s | **$0.0260** |
| Opus 5 | lookup + calculator | 43 | 7,943 | 275 | 7.1 s | **$0.0466** |
| Opus 5 | memory task, memory off | 6 | 2,292 | 78 | 3.1 s | **$0.0134** |
| Opus 5 | memory task, memory on | 6 | 2,537 | 10 | 2.9 s | **$0.0129** |

Three things to read off this:

- **The cheapest useful run is a fifth of a cent; the most expensive measured
  run is five cents.** Nothing here is individually expensive. Volume is the
  only way to spend real money.
- **Turning skills on is a 3–5× multiplier, not a rounding error.** The skill
  index enters the system prompt (per-turn prompt tokens go from ~2,040 to
  ~3,340, a 1.64× jump) *and* the agent spends extra turns on `skills_list` and
  `skill_view` (median turns 2 → 4.5). The two multiply. A skills-on refund task
  costs 5× what the same task costs with skills off.
- **Turning memory on is free, and that is the interesting result.** The two
  axes look alike and price nothing alike. The 504-byte fixture adds **192
  prompt tokens on Haiku and 245 on Opus** — one block in a prompt that is
  replayed once, because there is no tool to call and therefore no extra turn.
  And completion tokens *fall*, by a lot: the memory-off arm writes a paragraph
  explaining what it cannot do (71 and 78 tokens) where the memory-on arm
  answers in three (9 and 10). On Haiku the memory-on run is **$0.0022 against
  $0.0023** — net cheaper. Skills cost what they cost because of the turns they
  add, not because of the bytes they inject; memory adds no turns.

## Cost of a suite

A suite is one arm per model selected, over 24 tasks, at 1 repeat. The default
selection is all three models with every tool, no skill and no memory: **72
runs**. Per-arm figures use the measured medians above, composed over the
actual task mix (2 no-tool, 4 lookup-only, 6 lookup + calculator, 6 skill
tasks, 6 memory tasks — the last twelve run as ordinary lookups when their
fixture is off, and fail).

| Arm | Context | Prompt | Completion | Wall clock | Cost | Basis |
| --- | --- | --- | --- | --- | --- | --- |
| Haiku 4.5 | default | 95,000 | 2,900 | 71 s | **$0.11** | measured |
| Sonnet 5 | default | ~119,000 | ~3,600 | ~85 s | **~$0.41** | derived — never run |
| Opus 5 | default | 111,000 | 3,100 | 102 s | **$0.63** | measured |
| **Default suite** | | **~325,000** | **~9,600** | **~4.3 min** | **~$1.15** | |
| Haiku 4.5 | skills on | 216,000 | 4,600 | 107 s | **$0.24** | measured skill tasks, scaled elsewhere |
| Haiku 4.5 | memory on | 99,000 | 2,600 | 66 s | **$0.11** | measured memory tasks, +192/task elsewhere |
| Opus 5 | skills on | 246,000 | 5,200 | 155 s | **$1.36** | derived — never run |
| Opus 5 | memory on | 117,000 | 2,700 | 100 s | **$0.65** | measured memory tasks, +245/task elsewhere |

Then:

| What | Runs | Cost | Wall clock |
| --- | --- | --- | --- |
| Default suite, 1 repeat (the default) | 72 | **~$1.15** | ~4.3 min |
| Default suite, 3 repeats | 216 | **~$3.45** | ~13 min |
| Default suite, 10 repeats (the cap) | 720 | **~$11.50** | ~43 min |
| All three models, skills on | 72 | **~$2.60** | ~7.5 min |
| Haiku and Opus only, default | 48 | **~$0.74** | ~2.9 min |
| Haiku alone, default | 24 | **$0.11** | ~71 s |
| **One axis question** (2 models × 6 tasks, fixture on and off) | 24 | **$0.186** | **57.7 s** |
| └ its Haiku half only | 12 | **$0.027** | ~21 s |
| One arm, one task (smoke test) | 1 | **<$0.05** | ~5 s |

The axis row is measured exactly, not composed, and it has now been measured
twice. Suite `46f8210c-86c4-4bc0-9b0a-a4d624bdc9f3` ran it under the earlier
arm shape, pairing a memory-on arm against a memory-off one inside a single
suite. Suites `ee0085b1…` and `341841fa…` ran the same comparison under the
current shape, as two suites of 12 — **$0.0958 + $0.0911 = $0.1869, 35.0 s +
23.1 s = 58.1 s**, against $0.186 and 57.7 s for the single suite. Splitting it
costs the same and takes the same time; what is lost is the statistic, since
the sign test cannot pair across suites.

It remains the cheapest useful thing in this document: 0/6 against 6/6 on both
models for nineteen cents and under a minute. Written up in
[`RESULTS.md`](./RESULTS.md).

Wall clock is sequential by construction — the tool selection is a single slot,
so runs cannot overlap. Measured throughput across the recorded suites is
**2.4–8.0 s per run**, the low end being the memory suite, where every run is a
single turn with no tool call.

### Three things worth noticing

**Repeats buy nothing.** Going from 1 to 10 repeats costs ten times as much and
takes ten times as long, and cannot improve the comparison's resolution at all —
the sign test's floor is set by the number of differing *tasks*. See
[`LIMITS.md`](./LIMITS.md) §1. The cap exists to bound the damage, not to
suggest the value.

**Most of the suite's cost is one model.** Opus is ~$0.63 of the ~$1.15 default
suite, and Haiku is a tenth of it. Deselecting Opus is the single largest lever
in this document, and it costs nothing unless the question is specifically
about Opus.

**The arm shape got ~3× cheaper, and bought that with statistical power.** The
earlier design ran seven arms over the same 24 tasks for ~$3.70, and could
resolve a skills- or memory-axis difference inside one suite. One arm per model
is 72 runs for ~$1.15 and can only resolve a model difference. The saving is
real; so is what it bought.

## Accuracy of these figures

**They are an upper bound on the billed amount.** The counts come from Hermes'
terminal-event `usage`, which `hermes-runs.ts` maps as
`input_tokens → promptTokens` and `output_tokens → completionTokens`. No cache
field is reported and none is recorded, so if the gateway applies prompt caching
— and the stable system-prefix-replayed-every-turn pattern is exactly what
caching is for — the real invoice is lower than the table says, potentially
substantially so on multi-turn runs. Nothing in this repository can currently
tell you by how much; adding `cache_read_input_tokens` to the recorded `usage`
would.

**Opus-with-skills has never been run.** Its row is derived: Haiku's measured
skills-on turn counts, at Opus' measured per-turn prompt size plus the skill
index. Treat it as an order of magnitude, not a quote. It is also the most
expensive arm, so it is the one worth measuring before budgeting a large suite.

**Sonnet 5 has never been run at all, and is now in every default suite.** Its
row is derived from Haiku's composed totals at the one Sonnet measurement in
this repository — 15,148 prompt tokens against Haiku's 11,441 on the same
prompt, a 1.32× ratio — scaled at Sonnet's rates. It is the weakest figure
here and the easiest to replace: one 24-run Sonnet-only suite, about 25 cents.

**The memory rows' non-memory tasks are composed, not measured.** Both were
measured across the six memory tasks only. Their other eighteen tasks
are the corresponding memory-off arm plus a flat per-task 192 (Haiku) or 245
(Opus) prompt tokens for the injected block. That addition is directly
measured and is the same block on every task, so the composition is sound for a
single-turn task — but on a multi-turn task the block is replayed per turn, so
these two rows understate a tool-heavy task by up to the turn count. The error
is bounded by ~4 turns × ~200 tokens × 18 tasks ≈ 14,000 prompt tokens, under
2¢ on Opus.

**Model output length is not deterministic.** Across repeats of the same task on
the same model, completion tokens varied by up to 2× — Opus 5 on
`calculator-discipline` ranged 50–101 over 11 runs, and on `order-multiplied`
163–307 over 12. Prompt tokens are far more stable (±2% on single-tool tasks,
because the context is dominated by the injected system prompt). The medians
above are stable enough for budgeting a suite and not precise enough to forecast
a single run.

**The counts are not comparable across models.** Hermes injects a different
system prompt per model, so Opus' higher prompt tokens are partly its own
scaffolding rather than our prompt. This matters for interpreting the token
columns; it does not affect the cost columns, which are just arithmetic on what
was actually billed.

## Infrastructure

Development and evaluation are entirely local: the Nest backend, the Vite dev
server, the Hermes gateway and the MCP server that Hermes spawns. Peak resident
footprint is four Node processes. Disk is ~1.1 KB per run — a hundred full
suites is ~12 MB.

If this were ever deployed, the shape constrains the bill in an unusual
direction: **it cannot scale horizontally at all.** The backend must share a
filesystem with the Hermes gateway (`selection.json`, `trajectory.jsonl`,
`config.yaml`) and must be the only writer to it, so one small instance
colocated with the gateway is both the minimum and the maximum useful
deployment. The cost of compute is therefore negligible and fixed; the only
variable is tokens.

## Levers, cheapest first

| Lever | Effect |
| --- | --- |
| Leave `repeats` at 1 | Up to 10× saving versus the cap, with no loss of resolution |
| Deselect Opus 5 unless the question is about Opus | 55% of a default suite's cost, one checkbox |
| Narrow `models` to the two being compared | Three arms cost three arms; a pairwise question needs two |
| Leave `skills` off unless the question is about the skill | Skills on is a 3–5× multiplier on every task, not just the six that need it |
| Narrow `tasks` to the axis under test | 6 tasks instead of 24 is a quarter of the bill; the axis questions are 12-run suites |
| Leave `memories` off | Saves almost nothing — ~200 prompt tokens a task — so unlike skills this is an experimental control, not a cost lever |
| Narrow `tasks` while iterating | Per-task cost is known from the table above; a 1-task smoke test is under a cent |
| Recompute statistics instead of re-running | `GET /eval/suites/:id` re-derives the summary on read, so a statistics fix costs nothing |
| Cancel a suite you no longer need | Closing the stream aborts the upstream run rather than letting it run to its 5-minute deadline; everything already finished is kept |
