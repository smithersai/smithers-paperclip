# paperclip-smithers

A [Paperclip](https://github.com/nichochar/paperclip) clone built with [Smithers](https://smithers.sh).

> **Warning: AI-generated slop fork.** This project was built almost entirely by AI agents (see below) and has not been extensively used by anyone — including [the creator](https://github.com/fucory). It has E2E tests and mostly works, but could easily have bugs, dead code paths, or subtle issues. Use at your own risk and expect rough edges.

## How we built it

Pure vibes. An orchestrated swarm of AI agents, each feeding context to the next:

1. Agent pulls useful Smithers docs
2. Agent generates a product doc based on Paperclip
3. Agent enumerates every Paperclip feature into `features.ts`
4. Agent reads the above 3 docs and creates a PRD
5. Agent reads all 4 docs and creates an architecture/design doc using Smithers
6. Agent reads all 5 docs and creates `plan.md` with implementation steps and validation cases
7. Agent creates a ticket for every feature and engineering task
8. Claude orchestrates Codex to implement every ticket, leveraging existing Paperclip test cases for planning

## Where to find things

Key files if you want to understand how this Smithers implementation works:

### Smithers config & workflows

- `.smithers/smithers.config.ts` — Smithers orchestrator configuration
- `apps/server/src/workflows/paperclip-unified.workflow.tsx` — The main unified workflow (orchestrates all Paperclip operations)
- `apps/server/src/workflows/gateway.ts` — Gateway factory and workflow RPC invocation
- `apps/server/src/workflows/index.ts` — Workflow registration with Smithers Gateway
- `apps/server/src/workflows/*.workflow.tsx` — Other workflows: heartbeat, approval-bridge, budget-evaluate, routine-dispatch, issue-execution-policy, company import/export

### Server core

- `apps/server/src/index.ts` — Server entry point (bootstraps DB, API, Gateway)
- `apps/server/src/domain/db/schema.ts` — Drizzle ORM schema (SQLite)
- `apps/server/src/domain/db/migrate.ts` — Idempotent migration logic
- `apps/server/src/domain/services/` — All domain services (issues, agents, projects, budgets, approvals, etc.)
- `apps/server/src/api/app.ts` — Hono API app factory
- `apps/server/src/api/compatibility-routes/` — Paperclip-compatible HTTP endpoints

### Agent system

- `apps/server/src/agents/factory.ts` — Creates Smithers agents from DB records
- `apps/server/src/agents/memory.ts` — Agent memory (recall/remember)
- `apps/server/src/tools/registry.ts` — Tool/skill registry for agents
- `apps/server/src/plugins/` — Plugin registry, loader, and sandbox

### Events & observability

- `apps/server/src/events/live-events.ts` — WebSocket live events
- `apps/server/src/events/compatibility-translator.ts` — Gateway-to-Paperclip event translator
- `apps/server/src/observability/` — Logger and metrics

### Shared types

- `packages/shared/src/` — Shared types, validators, constants, and API definitions used by both server and UI

### UI

- `apps/ui/src/main.tsx` — React app entry
- `apps/ui/src/adapters/` — Runtime adapters for different LLM providers (Claude, Codex, Cursor, Gemini, etc.)
- `apps/ui/src/api/` — API client modules
- `apps/ui/src/context/` — React context providers (company, theme, live updates, etc.)
