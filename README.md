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
