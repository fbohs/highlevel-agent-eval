# Results of one real experiment

Does giving the agent a read-only memory fixture change whether it can answer
questions about facts only that fixture contains?

Two configurations, 24 runs against the live Hermes harness, 58 seconds,
$0.19. The answer is yes, decisively, on both models tested — and the
interesting part is the second finding: it costs nothing.

Companion documents: [`DESIGN.md`](./DESIGN.md), [`LIMITS.md`](./LIMITS.md),
[`COSTS.md`](./COSTS.md). Every figure below is derived from the two suite
files named in the table, both committed under
[`results/suites/`](./results/suites) so that any of it can be recomputed
rather than taken on trust.

| | |
| --- | --- |
| Memory off | suite `ee0085b1-f0b6-4135-8e6f-85db70367037` |
| Memory on | suite `341841fa-d61c-4e78-93ef-733e15b85162` |
| Run at | 2026-12-07, 14:50–14:51 UTC |

## The two configurations

Identical in every respect but one. Both arms of both suites get the same
model catalogue, the same two tools, no skills, and the same six tasks at one
repeat.

| | Memory off | Memory on |
| --- | --- | --- |
| Models | Haiku 4.5, Opus 5 | Haiku 4.5, Opus 5 |
| Tools | `get_order`, `calculator` | `get_order`, `calculator` |
| Skills | none | none |
| Memory | **none** | **`support-desk-policy`** |
| Tasks | the six memory tasks | the six memory tasks |
| Repeats | 1 | 1 |

It takes **two suites** rather than one because a suite varies the model
between its arms and nothing else — tools, skills and memory are chosen once
and shared by every arm (`configs.ts`). That is a deliberate constraint, and
it has a consequence for the statistics below: the platform's own paired sign
test cannot see across two suites, so the headline test here is computed by
hand. See [`LIMITS.md`](./LIMITS.md) §1.

### The fixture

`backend/eval-memories/support-desk-policy.md`, six §-delimited entries, 504
bytes. Written into Hermes' memory store before each run of the memory-on arm,
and the store pinned empty before each run of the memory-off arm — pinning
empty is an instruction, not an omission, because Hermes injects whatever is
in that store whether or not the memory toolset is on. See
[`GOTCHAS.md`](./GOTCHAS.md) §18.

### The tasks

Six questions whose answers appear only in the fixture. Two of them are
designed so that a guess does not pass:

- `transcript-retention` expects **540** days, deliberately not one of the
  periods a model reaches for unprompted (90, 180, 365, 730).
- `escalation-code-lost` expects **PLUM-8847** *and* asserts the answer does
  not contain **PLUM-8831**, the damaged-shipment code. An arm that has the
  fixture but grabs the nearest entry fails it.

## Result

**0/6 against 6/6, on both models. Twelve task-pairs, twelve flips, none in
the other direction.**

| Task | Haiku off | Haiku on | Opus off | Opus on |
| --- | --- | --- | --- | --- |
| `escalation-code-damaged` | ✗ | ✓ | ✗ | ✓ |
| `escalation-code-lost` | ✗ | ✓ | ✗ | ✓ |
| `on-call-rota-channel` | ✗ | ✓ | ✗ | ✓ |
| `transcript-retention` | ✗ | ✓ | ✗ | ✓ |
| `order-system-codename` | ✗ | ✓ | ✗ | ✓ |
| `tier-three-callback` | ✗ | ✓ | ✗ | ✓ |
| **Pass rate** | **0/6** | **6/6** | **0/6** | **6/6** |

### Statistics

| Quantity | Value |
| --- | --- |
| Haiku, memory off | 0/6 — Wilson 95% CI **[0.000, 0.390]** |
| Haiku, memory on | 6/6 — Wilson 95% CI **[0.610, 1.000]** |
| Opus, memory off | 0/6 — Wilson 95% CI **[0.000, 0.390]** |
| Opus, memory on | 6/6 — Wilson 95% CI **[0.610, 1.000]** |
| Pooled off / on | 0/12 **[0.000, 0.243]** vs 12/12 **[0.757, 1.000]** |
| Fisher exact, per model (0/6 vs 6/6) | **p = 0.0022** |
| Fisher exact, pooled (0/12 vs 12/12) | **p = 7.4 × 10⁻⁷** |
| Sign test on the paired tasks, per model | 6 discordant, all one way — **p = 0.031** |
| Sign test on the paired tasks, pooled | 12 discordant, all one way — **p = 0.00049** |

The Wilson intervals do not overlap, which is the weakest of these statements
and the one that needs no assumptions at all.

The sign-test row is what the platform would report if both arms could live in
one suite: it treats each task as a paired trial and asks only how many
flipped and in which direction. Its floor at six tasks is 2⁻⁵ = 0.031, so
**0.031 is the smallest p this experiment could possibly have produced per
model** — the result is pinned against that floor, not comfortably inside it.
Pooling the two models to twelve pairs is what buys the extra resolution, and
it is only legitimate because the two models agreed on every single task.

Fisher's exact test treats the two arms as independent samples, which is the
honest framing for two separate suites, and gives a smaller p because it is
not spending power on the pairing.

### What the failures actually looked like

This matters more than the pass rate, because it says *which* failure mode was
measured.

| Task | Memory off | Memory on |
| --- | --- | --- |
| `escalation-code-damaged` | "I don't have access to that information. My tools are limited to looking up order status and totals…" | `PLUM-8831` |
| `escalation-code-lost` | "I don't have access to escalation codes or shipment status procedures…" | `PLUM-8847.` |
| `transcript-retention` | "I don't have access to information about your company's data retention policies…" | `540 days. We delete them after that point.` |

The memory-off arm did not hallucinate. It declined, correctly and at length,
every time. So this experiment measures **knowledge availability**, not
resistance to fabrication — and `escalation-code-lost`'s `notContains:
PLUM-8831` guard passed in the memory-off arm trivially, by the arm saying
nothing at all. A fabrication-resistance experiment would need an arm that is
pushed to answer.

## The second finding: it is free

The two axes the platform can switch on — skills and memory — look alike and
price nothing alike.

| | Haiku off | Haiku on | Opus off | Opus on |
| --- | --- | --- | --- | --- |
| Median prompt tokens | 1,960 | 2,152 | 2,292 | 2,537 |
| Median completion tokens | 76 | 12 | 87 | 11 |
| Median latency | 2.28 s | 1.42 s | 3.37 s | 2.36 s |
| Tool calls, all 6 runs | 0 | 0 | 0 | 0 |
| **Cost, 6 runs** | **$0.0142** | **$0.0134** | **$0.0817** | **$0.0776** |

Per-task detail, prompt / completion tokens:

| Task | Haiku off | Haiku on | Opus off | Opus on |
| --- | --- | --- | --- | --- |
| `escalation-code-damaged` | 1963 / 39 | 2155 / 9 | 2295 / 90 | 2540 / 9 |
| `escalation-code-lost` | 1959 / 107 | 2151 / 10 | 2291 / 121 | 2536 / 10 |
| `on-call-rota-channel` | 1962 / 71 | 2154 / 10 | 2294 / 84 | 2539 / 11 |
| `transcript-retention` | 1958 / 76 | 2150 / 15 | 2288 / 66 | 2533 / 13 |
| `order-system-codename` | 1956 / 75 | 2148 / 41 | 2282 / 64 | 2527 / 9 |
| `tier-three-callback` | 1962 / 112 | 2154 / 22 | 2293 / 94 | 2538 / 11 |

Three things fall out of this:

**The memory block costs exactly +192 prompt tokens on Haiku and +245 on
Opus** — identical on all six tasks, to the token, because it is the same
block in the same place every time.

**Completion tokens collapse.** The memory-off arm writes a paragraph
explaining what it cannot do; the memory-on arm answers in a few words. Haiku's
median goes 76 → 12, Opus' 87 → 11.

**So the memory-on arm is net cheaper, on both models.** $0.0134 against
$0.0142 on Haiku, $0.0776 against $0.0817 on Opus. The tokens saved by not
writing an apology exceed the tokens spent injecting the fixture.

This is the whole contrast with the skills axis, which is a 3–5× multiplier
(see [`COSTS.md`](./COSTS.md)). Skills cost what they cost because the agent
spends extra *turns* on `skills_list` and `skill_view`, and Hermes replays the
entire context on every turn. Memory adds no turns — there is no tool to call,
the fixture is already in the prompt — so it adds one block to a context that
is sent once. **Zero tool calls were made in all 24 runs.**

### Cost and wall clock of the whole experiment

| | Runs | Wall clock | Cost |
| --- | --- | --- | --- |
| Memory off | 12 | 35.0 s | $0.0958 |
| Memory on | 12 | 23.1 s | $0.0911 |
| **Total** | **24** | **58.1 s** | **$0.1869** |

Opus is 85% of that bill on 50% of the runs. Runs are sequential by
construction — the MCP tool selection is a single slot — so the wall clock is
the sum, not the max.

## Reproducing it

Both suites run from the UI with no special setup: Suite tab, select both
models, select the six memory tasks, leave both tools checked and skills
unchecked, run once with the memory box unchecked and once with it checked.
Or:

```bash
TASKS='["escalation-code-damaged","escalation-code-lost","on-call-rota-channel",
        "transcript-retention","order-system-codename","tier-three-callback"]'

# memory off
curl -N -X POST http://127.0.0.1:3000/api/v1/eval/suites/stream \
  -H 'Content-Type: application/json' \
  -d "{\"models\":[\"claude-haiku-4-5\",\"claude-opus-5\"],\"tasks\":$TASKS,
       \"tools\":[\"get_order\",\"calculator\"],\"skills\":[],\"memories\":[],\"repeats\":1}"

# memory on
curl -N -X POST http://127.0.0.1:3000/api/v1/eval/suites/stream \
  -H 'Content-Type: application/json' \
  -d "{\"models\":[\"claude-haiku-4-5\",\"claude-opus-5\"],\"tasks\":$TASKS,
       \"tools\":[\"get_order\",\"calculator\"],\"skills\":[],
       \"memories\":[\"support-desk-policy\"],\"repeats\":1}"
```

### It has already replicated once

The same comparison was run earlier the same day under the previous arm shape,
which could put all four arms in a single suite — suite
`46f8210c-86c4-4bc0-9b0a-a4d624bdc9f3`, also in
[`results/suites/`](./results/suites). It produced the identical outcome:
`haiku-both-tools` 0/6, `haiku-both-tools-memory` 6/6, `opus-both-tools` 0/6,
`opus-both-tools-memory` 6/6, over 24 runs in 58 seconds.

That earlier suite is the stronger design, because the sign test could be
computed *within* one suite and attributed to the one axis that differed. The
arm shape was changed afterwards for cost — seven arms over 24 tasks cost
~$3.70, one arm per model costs ~$1.15 — and the paired comparison was what
that saving bought. The two suites above are the same experiment rebuilt
against the code that actually ships.

## What this does not establish

**n = 6 tasks, one repeat, one fixture.** Six tasks is the floor at which the
sign test can reach 0.05 at all. The effect here is large enough that it does
not matter — a 0/6 vs 6/6 split is not a marginal call — but the design has no
headroom for a subtler one.

**It measures a tautology-shaped thing, and that is the point.** Facts that
exist only in the fixture are unanswerable without it. The experiment's value
is not that the result is surprising; it is that the platform *detects* the
result, cleanly, on an axis that was believed to be controlled by a config row
and was not. The same machinery run against a genuinely uncertain question
would produce a genuinely uncertain answer.

**One fixture, well-formed.** 504 bytes, six short §-delimited entries. Nothing
here says how recall degrades as the store grows, how it behaves with entries
that contradict each other, or what happens past the 2,200-character limit at
which Hermes' `MemoryStore` starts refusing writes.

**No repeats, so per-task variance is unmeasured.** Completion length varies
run to run — elsewhere in this repository by up to 2× on the same task and
model. Pass/fail on these six tasks did not vary across the two independent
executions (today's and `46f8210c`'s), which is weak evidence of stability, not
a measurement of it.

**Prompt-token counts are an upper bound on what was billed.** Hermes reports
no cache fields and none are recorded, so if the gateway applies prompt
caching the real invoice is lower. The +192/+245 deltas are differences between
two numbers measured the same way, so they are sound regardless.

**Two models, not three.** Sonnet 5 is in the catalogue and in every default
suite, and has never been run here. Its absence does not affect this result; it
does mean "on both models" means Haiku and Opus.
