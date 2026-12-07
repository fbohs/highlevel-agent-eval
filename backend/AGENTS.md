# AGENTS.md

## NestJS

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter. Nest has first-party `@nestjs/*` packages for most infrastructure concerns — check there before adding another library or writing your own.

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.

Validation here is `class-validator` DTOs through `ValidationPipe`, configured with `whitelist` and `forbidNonWhitelisted` so unknown fields are a 400. Nest also supports Standard Schema libraries (Zod, Valibot, ArkType) via `StandardSchemaValidationPipe`; don't mix the two styles in this project.

## Layout

`src/main.ts` creates the app, mounts it under `API_PREFIX` and listens on `HOST`:`PORT` — all three read with `getOrThrow`, so a missing one fails at boot. `src/app.module.ts` is the root module that imports the others; it has no controllers or providers of its own.

`src/agent/` is one run: `GET agent/models`, `GET agent/tools`, `GET agent/skills`, `POST agent/run` and `POST agent/run/stream`. `AgentService.run()` drives the local Hermes harness through `hermes-runs.ts` and returns the answer plus everything the run did. Runs are serialised inside the service — Hermes reads the per-run tool selection from a single file, and the run's skills setting from Hermes' own `config.yaml`, so two in flight would scope each other's tools and skills.

`src/agent/skills.ts` is the skills axis: the catalogue, and `publishSkills`, which patches four keys in `~/.hermes/config.yaml` before each run. It edits lines rather than round-tripping the document — see gotcha 17 — and backs the original up once. A run that called `skill_manage` is refused rather than scored, because the skill it may have written is cross-run state.

`src/eval/` is the evaluation on top: `tasks.ts` (the dataset and its assertions), `configs.ts` (the model/tool/skill arms being compared), `score.ts` (pure, deterministic grading), `stats.ts` (Wilson intervals and a paired sign test), `suite.store.ts` (one JSON file per suite) and the runner behind `POST eval/suites/stream`.

`src/common/sse.ts` owns the streaming response plumbing for both streaming routes. A streaming route still needs its own `@HttpCode(HttpStatus.OK)`: Nest assigns a POST's status before the handler body runs, and `@Res()` does not opt out of that.

Unit tests sit beside the code as `*.spec.ts` and HTTP-level tests are `*.e2e-spec.ts` in `test/`; Vitest runs them separately (`npm test`, `npm run test:e2e`). The e2e specs override `AgentService` and `SuiteStore`, so the suite needs no network, no filesystem and no `.env`.

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.
