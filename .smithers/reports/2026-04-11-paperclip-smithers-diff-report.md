# Paperclip Smithers Diff Report

Date: 2026-04-11
Compared:

- Current Smithers implementation: `/Users/williamcory/paperclip-smithers`
- Original Paperclip reference: `/Users/williamcory/paperclip-smithers/paperclip`
- Smithers documentation: https://smithers.sh/llms-full.txt

## Scope

This report compares the current Paperclip implementation built with Smithers against the nested original Paperclip reference implementation in `paperclip/`.

Line counts are source code only and exclude tests, `__tests__`, `tests`, `fixtures`, and `*.test/spec.*` files. Counts include TypeScript, TSX, JavaScript, JSX, MJS, and CJS files. SQL migrations are called out separately.

The active current workspace is defined by `pnpm-workspace.yaml` as:

- `apps/server`
- `apps/ui`
- `packages/shared`

The directory `apps/ui/ui/src` was not included in active LOC totals because it is not part of `pnpm-workspace.yaml`. It appears to be a duplicate/non-active UI copy. If counted separately, it adds 301 files and 74,294 physical LOC.

The nested `paperclip/` directory is its own git repo at commit `b00d52c5`.

## LOC Summary

| Area | Smithers build | `paperclip/` | Difference |
| --- | ---: | ---: | ---: |
| Active product source | 462 files / 115,495 LOC | 807 files / 194,804 LOC | -345 files / -79,309 LOC |
| Active nonblank LOC | 106,064 | 178,462 | -72,398 |
| UI source | 301 files / 74,294 LOC | 300 files / 74,211 LOC | +1 file / +83 LOC |
| Shared package | 68 files / 7,878 LOC | 68 files / 7,878 LOC | identical |
| Server-to-server only | 93 files / 33,323 LOC | 154 files / 63,978 LOC | -30,655 LOC |
| Backend/platform excluding UI/shared | 93 files / 33,323 LOC | 439 files / 112,715 LOC | -79,392 LOC |

The Smithers build is about 59% of the original total TS/JS source footprint. The rewritten backend/platform layer is about 30% of the original non-UI/non-shared code.

Original-only source buckets that largely disappear or collapse into the Smithers backend:

| Original bucket | LOC |
| --- | ---: |
| `paperclip/cli/src` | 13,518 |
| `paperclip/packages/db/src` | 5,236 TS LOC plus 1,761 SQL migration LOC |
| `paperclip/packages/mcp-server/src` | 648 |
| Adapter packages | 14,440 |
| Plugin SDK/create-plugin packages | 7,327 |
| `paperclip/server/src` extra service/route/adapter machinery | most of the remaining delta |

## Architecture Differences

The current build is a Paperclip-compatible product shell on Bun, Hono, SQLite, and Smithers. Startup in `apps/server/src/index.ts` initializes Bun SQLite, a Hono API, a Smithers Gateway on `port + 1`, live WebSocket events, and optional MCP stdio mode.

Original Paperclip is a Node/Express app backed by Drizzle/Postgres, embedded Postgres support, a separate DB package, a separate CLI, a separate MCP server, adapter packages, plugin SDK packages, and extensive service modules.

The UI is effectively copied. `git diff --no-index --stat paperclip/ui/src apps/ui/src` shows only 19 changed files, 139 insertions, and 56 deletions. Most changes inline adapter UI registry utilities that used to come from adapter packages.

The shared package is byte-for-byte equivalent by source diff for `packages/shared/src`.

The database model changed materially. Current schema is centralized in `apps/server/src/domain/db/schema.ts`, with raw idempotent SQLite `CREATE TABLE IF NOT EXISTS` migrations in `apps/server/src/domain/db/migrate.ts`. Original Paperclip has 69 Drizzle Postgres tables across schema files and 55 SQL migrations.

The orchestration model changed most. Current Paperclip registers one canonical Smithers workflow, `paperclip.unified`, with typed outputs in `apps/server/src/workflows/schemas.ts` and route branches in `apps/server/src/workflows/paperclip-unified.workflow.tsx`. Original Paperclip uses custom services for heartbeat, routines, execution policy, approvals, runtime sessions, logs, and workspace orchestration.

## Feature Parity

Preserved or mostly preserved at the product surface:

- Copied Paperclip board UI, navigation, screens, and most API client expectations.
- Shared DTOs, validators, telemetry types, issue/project/agent/company model types.
- Compatibility route families for companies, agents, goals, projects, issues, comments, documents, attachments, approvals, routines, costs, budgets, activity, dashboard, inbox, labels, settings, runs, assets, secrets, work products, webhooks, skills, feedback, execution workspaces, metrics, and WebSocket events.
- Domain tables for companies, agents, projects, goals, issues, labels, relations, documents, work products, budgets, routines, approvals, plugins, skills, feedback, activity, and workspaces.
- Company import/export logic and redaction/collision handling are present.
- Atomic-ish issue checkout, execution policy state, budget incidents, routine scheduling, and agent instruction bundles exist in the Smithers build.

Reduced or incomplete compared with original Paperclip:

- The current API includes a large compatibility catch-all in `apps/server/src/api/compatibility-routes/ui-missing.ts` that explicitly favors small stable responses to prevent copied UI 404s while deeper behavior is still being filled in.
- Current runtime mapping supports `test_mock`, `process`, `claude_local`, `codex_local`, `gemini_local`, and `pi_local`; UI-listed runtimes like Cursor, OpenCode, OpenClaw Gateway, HTTP, and Hermes are not equivalently implemented server-side and fall back or behave generically.
- Original Paperclip's adapter packages include richer CLI process handling, session resume, skill sync, model catalogs, stdout parsing, billing extraction, and runtime-specific behavior.
- Current plugin support is much smaller: manifest loading plus Smithers `defineTool()`/sandbox execution. Original Paperclip has a full plugin SDK, worker process manager, JSON-RPC host protocol, event bus, job scheduler, stream/log handling, dev watcher, and host services.
- Current MCP is embedded and direct-DB oriented. Original `@paperclipai/mcp-server` is a separate package using the official MCP SDK and the public Paperclip HTTP API.
- Current auth is simpler: local trusted board, scrypt email/password routes, sessions, board keys, and agent keys. Original has Better Auth, cookie/session resolution, local agent JWTs, board claim/bootstrap flows, private-hostname guard, and fuller access services.
- Current CLI is a small Bun script with `dev`, `doctor`, `heartbeat`, `backup`, `onboard`, `companies`, `issues`, and `agents`. Original has a full Commander CLI with onboarding, configure, env, DB backup, allowed hostnames, auth, company import/export/delete, issue, approval, plugin, feedback, activity, dashboard, routines, and worktree commands.
- Current storage exposes a provider interface but only implements local disk. Original includes S3 support.
- Current secrets are local AES-256-CBC with an instance-derived key. Original has stricter provider abstractions and external provider paths.

## Validation

I ran:

```bash
pnpm --filter @paperclipai/server typecheck
```

It fails currently.

The first root cause is `apps/server/tsconfig.json` extending `../tsconfig.base.json`, which resolves to missing `apps/tsconfig.base.json` after the move. After that, TypeScript reports module resolution issues for `smithers-orchestrator`, missing `drizzle-orm/sqlite-core`, target/lib issues, several union/type errors, and an unresolved `routineDispatchConcurrencyPolicy`.

The root worktree is dirty, so this is a report on the current filesystem snapshot, not a clean commit.

## Bottom Line

This is not a faithful internal port of Paperclip. It is a compatibility clone that reuses the UI and shared types while replacing much of Paperclip's backend, adapter, plugin, DB, MCP, and CLI infrastructure with a smaller Smithers-centered backend.

The benefit is a much smaller backend surface and a unified durable workflow model. The tradeoff is that the original implementation is more complete, more production-hardened, and has substantially richer adapter/plugin/auth/CLI/database behavior today.

## Smithers Features Original Paperclip Did Not Have

I read the Smithers full LLM docs at the end of the comparison as requested: https://smithers.sh/llms-full.txt

Smithers gives this build access to platform features original Paperclip did not have as generalized runtime primitives:

- JSX-authored durable workflows with render-driven execution, persisted task outputs, replay, retries, typed output tables, and completed-task reuse across crashes/restarts.
- Built-in workflow components like `Task`, `Sequence`, `Parallel`, `Branch`, `Loop`, `Timer`, `Approval`, `HumanTask`, `Signal`, `Sandbox`, `Worktree`, `ReviewLoop`, `CheckSuite`, and related orchestration primitives.
- A standard Gateway control plane for workflow RPC, cron/scheduled runs, WebSocket progress, run control, approvals, and signal delivery.
- Generic schema-driven human input through `HumanTask`, not just Paperclip-specific approval records.
- Smithers memory and RAG primitives: working facts, thread memory, semantic recall, vector-backed retrieval, and per-task memory config.
- Built-in agent wrappers and operational tooling for multiple CLI/API agents, with common capabilities, diagnostics, and session hijack workflows.
- `defineTool()` as a common typed tool abstraction with side-effect/idempotency metadata, usable by agents, plugins, MCP, and workflows.
- Built-in sandbox/worktree primitives for isolated execution and file/worktree-oriented workflow steps.
- Smithers CLI/operator features such as run inspection, logs, chat/debugging, approval/human inbox commands, memory inspection, agent diagnostics, scoring, and workflow introspection.

The current repo uses some of these already: Gateway, JSX workflows, typed workflow outputs, Smithers agents, `defineTool()`, memory/RAG helpers, and sandboxed plugin tool execution. Several others are available from Smithers but are not yet deeply wired into product behavior.
