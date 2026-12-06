# AGENTS.md

## NestJS

This app's version of NestJS is likely newer than what you know. https://docs.nestjs.com/llms.txt indexes its documentation, with a markdown page per chapter. Nest has first-party `@nestjs/*` packages for most infrastructure concerns — check there before adding another library or writing your own.

Nest's packages are ESM only, and this project is ESM too: relative imports end in `.js`, `__dirname` doesn't exist (use `import.meta.dirname`), and tests run on Vitest, so mocks are `vi.fn()`, not `jest.fn()`.

Validation here is `class-validator` DTOs through `ValidationPipe`, configured with `whitelist` and `forbidNonWhitelisted` so unknown fields are a 400. Nest also supports Standard Schema libraries (Zod, Valibot, ArkType) via `StandardSchemaValidationPipe`; don't mix the two styles in this project.

## Layout

`src/main.ts` creates the app, mounts it under `API_PREFIX` and listens on `HOST`:`PORT` — all three read with `getOrThrow`, so a missing one fails at boot. `src/app.module.ts` is the root module that imports the others; it has no controllers or providers of its own. `src/agent/` holds the only feature: `POST /api/v1/agent/run`, with `AgentService.run()` stubbed as the seam a real agent invocation goes into.

Unit tests sit beside the code as `*.spec.ts` and the e2e test is in `test/`; Vitest runs them (`npm test`, `npm run test:e2e`).

When a task says how to test, follow it. When it says nothing, cover the behaviour you change with focused tests rather than adding broad e2e suites.
