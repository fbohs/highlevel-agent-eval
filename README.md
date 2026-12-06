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

`HOST`, `PORT` and `API_PREFIX` are read with `getOrThrow`, so a missing or
empty value fails at startup rather than falling back to a default.

### API

`POST /api/v1/agent/run`

Request — `input` is required and non-empty, `config` and all its fields are
optional:

```json
{
  "input": "hello",
  "config": {
    "model": "claude-opus-5",
    "skills": ["search"],
    "memory": true
  }
}
```

`200`:

```json
{
  "data": {
    "output": "Success",
    "runId": "d290f1ee-6c54-4b01-90e6-d701748f0851",
    "createdAt": "2026-12-06T00:20:17.222Z"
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
  -d '{"input":"hello","config":{"model":"claude-opus-5","memory":true}}'
```

Use `127.0.0.1`, not `localhost` — `HOST` binds IPv4 loopback only, and
`localhost` often resolves to `::1` first.

### Checks

```bash
cd backend && npm test && npm run test:e2e && npm run lint && npm run build
```

Unit specs sit beside the code as `*.spec.ts`; HTTP-level specs are
`*.e2e-spec.ts` under `test/` and run separately.

## Design notes

- **Response is wrapped in `data`.** Adding `latency`, `tokens` or `score`
  alongside `output` later is then additive rather than breaking.
- **`config` is validated but ignored.** It names the things you'd actually vary
  between runs (model, skills, memory) so the request shape doesn't have to
  change when the real runner lands. Today nothing reads it.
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
