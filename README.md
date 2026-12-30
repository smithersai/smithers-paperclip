# paperclip-smithers

A [Paperclip](https://github.com/nichochar/paperclip) clone built with [Smithers](https://smithers.sh).

> **Warning: AI-generated slop fork.** This project was built almost entirely by AI agents (see below) and has not been extensively used by anyone — including [the creator](https://github.com/roninjin10). It has E2E tests and mostly works, but could easily have bugs, dead code paths, or subtle issues. Use at your own risk and expect rough edges.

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

## Install

```bash
pnpm install
```

## Local Run

```bash
pnpm dev
```

- API: `http://localhost:3100`
- UI: `http://localhost:5173`
- API health: `http://localhost:3100/api/health`

Data persists by default in `.paperclip/instances/default`.

## Browser test isolation

Run `pnpm e2e` from the repository root. Browser tests reset companies and
must use their own servers. The default test API and UI ports are 3210 and
5273. The separate authenticated mode uses 3310 and 5373. A busy port stops
the run. Use `PAPERCLIP_E2E_API_PORT` and `PAPERCLIP_E2E_UI_PORT` to choose
other dedicated ports.

The server creates a fresh `paperclip-browser-*` instance under the system
temporary directory. Set `PAPERCLIP_E2E_INSTANCE_DIR` to choose its parent
directory. Existing directories are never cleared. The instance remains
available after the run for inspection.

## Docker Run

```bash
docker compose up --build
```

The compose file mounts `./data` to `/data` and persists both:

- Product DB: `/data/paperclip.db`
- Smithers DB: `/data/smithers.db`

## Deployment Modes

- `DEPLOYMENT_MODE=local_trusted` (default): no login required, board actor is implicit local admin.
- `DEPLOYMENT_MODE=authenticated`: session or API key auth required.
- `EXPOSURE=private`: authenticated private hostname guard is enforced.
- `EXPOSURE=public`: internet-facing mode, still auth-gated.

Hostname and trusted-origin controls:

- `PRIVATE_HOST_ALLOWLIST` (comma-separated)
- `TRUSTED_ORIGIN_ALLOWLIST` (comma-separated)

You can manage hostnames with CLI:

```bash
cd apps/server
bun src/cli/index.ts hostnames list
bun src/cli/index.ts hostnames add api.internal
bun src/cli/index.ts hostnames remove api.internal
```

## Storage and Secrets Providers

- `STORAGE_PROVIDER=local` (default)
- `STORAGE_PROVIDER=s3` currently degrades to local storage with a health warning if S3 config/runtime support is unavailable.
- `SECRET_PROVIDER=local` (default)
- `SECRET_PROVIDER=external` uses `EXTERNAL_SECRET_KEY` when provided; otherwise degrades to local encrypted secrets with a health warning.

## Schema Evolution and Startup Policy

- Migrations are idempotent and safe to run repeatedly.
- Startup auto-applies migrations by default (`MIGRATIONS_AUTO_APPLY=true`).
- Set `MIGRATIONS_AUTO_APPLY=false` to require pre-migrated schemas at startup.

## Health and Observability

Use `GET /health` for process liveness and `GET /api/health` for readiness. A working storage fallback can report `degraded` and still serve traffic. A failed database, schema or hard provider check returns 503. Authenticated deployments also check the session, board key, agent key and company membership tables. The private hostname guard still applies.

The readiness response includes

- deployment mode/exposure
- bootstrap status
- database probe
- schema compatibility
- storage provider readiness
- secrets provider readiness

Use the response's server-generated `X-Request-Id` to find its `request_id` in the JSON completion log. Completion logs omit request bodies, query strings, headers and exception details. The `path` field and API metric label now use the registered route template (for example, `/api/invites/:token`) or `unmatched` for catch-alls and early guards. Update dashboards that filter by literal resource IDs. Unrecognized methods map to `OTHER`. Request IDs never enter metric labels.

A WebSocket upgrade records the handshake status. A 101 confirms the upgrade. It says nothing about subsequent delivery. The event bridge counts failed sends separately, including dropped messages. Queued backpressure alone does not count as a drop.

`GET /api/metrics` requires instance administrator access or the local trusted board. The `paperclip_smithers_metrics_available` gauge falls to zero if the optional renderer is absent, returns empty output or throws. Local API counters and histograms remain available. Check the first `Smithers metrics unavailable` warning and look for `Smithers metrics recovered` after repair. A missing module requires a restart. The `paperclip_event_bridge_failures_total` counter records failures by stage. A missing heartbeat row is a normal miss. Counters reset when the process restarts.

See [Prometheus alerts and diagnostic queries](ops/observability/README.md) for the restricted scrape requirements, offline rule tests and response procedures. Health payloads and CLI env exports redact secret-like fields.

## CLI Operations

Run from `apps/server`:

```bash
bun src/cli/index.ts doctor
bun src/cli/index.ts backup
bun src/cli/index.ts restore <backupPath> --force
bun src/cli/index.ts env
bun src/cli/index.ts env --raw
```

- `backup` stores product DB, Smithers DB, and runtime env metadata.
- `restore` supports restoring from backup directories or single `.db` files.
- `env` exports runtime settings with redaction by default.

## Auth, Runtimes, Plugins, Tools, Routines, Budgets

- Auth endpoints and key-management routes are rate-limited.
- Agent runtimes are surfaced through the copied UI runtime adapter manager.
- Plugin APIs and tool routes are served from `apps/server/src/plugins/` and `apps/server/src/tools/`.
- Routine scheduling and dispatch live in `apps/server/src/workflows/routine-*.workflow.tsx`.
- Budget policies and incidents live in `apps/server/src/domain/services/budget-service.ts`.

## Import/Export

Run the CLI round trip from the repository root after installing dependencies.
It needs Bun on your path and starts the fork's server on loopback with a temporary
SQLite instance. It exports a company, imports from a directory and a ZIP,
previews a merge and verifies the stored agents, projects and issues.

```bash
PAPERCLIP_ENABLE_COMPANY_IMPORT_EXPORT_E2E=1 pnpm --filter paperclipai exec vitest run src/__tests__/company-import-export-e2e.test.ts
```

The CLI uses Markdown packages. Use `--include company,agents,projects,issues`
to choose whole categories. The fork does not support individual record filters
or expanding referenced skills through this CLI. If the server cannot return a
bundle for that selection, the command fails before touching the output directory.

An existing-company import uses `/api/companies/:companyId/imports/preview` and
`/api/companies/:companyId/imports/apply`. The target in the request must match
the URL. The merge keeps the company's name and settings. Importing another
agent with the same slug and name under `--collision rename` produces a distinct
display name, such as `Editor (2)`. Preview shows the planned name.

The legacy test mode `PAPERCLIP_ENABLE_COMPANY_IMPORT_EXPORT_E2E=postgres`
requires a compatible Node server exporting `startServer()` and embedded Postgres.
The Bun entry point in this checkout uses SQLite.

The [export workflow](apps/server/src/workflows/company-export.workflow.tsx),
[import preview](apps/server/src/workflows/company-import-preview.workflow.tsx)
and [import application](apps/server/src/workflows/company-import-apply.workflow.tsx)
are separate from this HTTP test.

## Release Smoke

Ported smoke: `tests/release-smoke/docker-auth-onboarding.spec.ts`

Run:

```bash
pnpm test:release-smoke
```

## Troubleshooting

- `401` on authenticated mode:
  - sign in via `/auth` or use board/agent API keys.
- `403 PRIVATE_HOST_REQUIRED` in private exposure:
  - add hostname to `PRIVATE_HOST_ALLOWLIST` or use a private/local hostname.
- `UNTRUSTED_ORIGIN` on board mutations:
  - set matching `Origin/Referer` or configure `TRUSTED_ORIGIN_ALLOWLIST`.
- Health shows degraded storage/secrets:
  - check provider config env vars and current provider support.
- Startup schema compatibility failure with `MIGRATIONS_AUTO_APPLY=false`:
  - run once with `MIGRATIONS_AUTO_APPLY=true` or pre-apply migrations.
