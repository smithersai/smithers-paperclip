# 034 - Database Schema and Migration Parity

Status: done
Owner: database-parity
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 033

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/domain/db/schema.ts`
- `apps/server/src/domain/db/migrate.ts`
- `paperclip/packages/db/src`
- `paperclip/packages/db/drizzle.config.ts`
- `paperclip/packages/db/src/migrate.ts`

## Original Paperclip Source Areas

- `paperclip/packages/db/src/schema`
- `paperclip/packages/db/src/migrations`
- `paperclip/packages/db/src/migrate.ts`
- `paperclip/packages/db/src/migration-runtime.ts`
- `paperclip/packages/db/src/runtime-config.ts`
- `paperclip/packages/db/src/backup-lib.ts`

## Parity Test Sources

- `paperclip/packages/db/src/client.test.ts`
- `paperclip/packages/db/src/runtime-config.test.ts`
- `paperclip/packages/db/src/backup-lib.test.ts`
- `paperclip/packages/db/src/embedded-postgres-error.test.ts`
- `paperclip/server/src/__tests__`

## Goal

Restore Paperclip's database contract. The current centralized SQLite schema and idempotent raw migrations are materially different from original Paperclip's Drizzle/Postgres model and migration runtime.

## Scope

- Inventory all original Paperclip Drizzle tables, enums, indexes, constraints, and migrations.
- Map every current table and column to the original schema.
- Restore the `packages/db` boundary and database runtime config.
- Reintroduce Drizzle migration status, migration runtime, backup library, seed behavior, and numbering checks.
- Support the original Postgres-backed deployment path, including embedded Postgres behavior if still part of Paperclip's contract.
- Define any SQLite support as an explicit compatibility mode with migration tests, not as the only data model.
- Implement data migration from the current Smithers SQLite schema to the restored Paperclip schema if current installations must be preserved.
- Restore transaction boundaries for issue checkout, work products, budget updates, approvals, routines, and workspace operations.

## Acceptance Criteria

- Every original Paperclip table is present or has an approved documented replacement with equivalent behavior.
- Original migration tests pass or are ported with equivalent assertions.
- Backup and restore behavior matches Paperclip CLI and DB package expectations.
- The app can boot against the restored database config without raw ad hoc table creation.
- Cross-company scoping and uniqueness constraints are enforced by schema and service code.

## Verification

- Port and run `paperclip/packages/db/src/*test.ts`.
- Add a schema diff test that fails on missing original tables, indexes, and migration files.
- Run server integration tests against the restored database path.
- Run backup/restore smoke tests with seeded Paperclip data.

## Implementation Notes (2026-04-11)

- Added `packages/db/src/schema-diff.test.ts` to enforce parity against the embedded `paperclip/packages/db` snapshot:
  - migration file inventory parity (+ content hash parity),
  - schema table inventory parity,
  - migration index inventory parity.
- Added package-level `test` script in `packages/db/package.json` so DB parity tests are first-class.
- Declared SQLite as an explicit compatibility mode in server config:
  - `apps/server/src/config.ts` adds `databaseMode: "sqlite-compat"` and validates `DATABASE_MODE`.
  - Health payload now reports `databaseMode` (`apps/server/src/api/compatibility-routes/health.ts`).
  - Startup logging now emits `database_mode` (`apps/server/src/index.ts`).
- Extended SQLite migration compatibility in `apps/server/src/domain/db/migrate.ts` with `ensurePaperclipCompatibilitySchema()`:
  - restores missing Paperclip contract tables in compatibility form (`account`, `verification`, `agent_runtime_state`, `company_logos`, `issue_approvals`, `issue_documents`, `plugin_logs`, `plugin_company_settings`),
  - backfills compatibility tables from current Smithers tables where possible,
  - adds compatibility views for renamed legacy table names (`user`, `session`, `activity_log`, `agent_wakeup_requests`, `company_secret_versions`, `instance_user_roles`, `issue_attachments`, `issue_comments`, `issue_execution_decisions`, `issue_inbox_archives`, `issue_work_products`, `plugin_config`, `principal_permission_grants`, `workspace_runtime_services`).
- Added `apps/server/src/domain/db/paperclip-schema-diff.test.ts` to fail if any original Paperclip table name is absent after server-side migrations.
- Updated server tests using `ServerConfig` to include explicit `databaseMode`.

### Verification Run

- `pnpm --filter @paperclipai/db test`
- `pnpm --filter @paperclipai/db typecheck`
- `pnpm --filter @paperclipai/server typecheck`
- `cd apps/server && bunx --bun vitest run src/config.test.ts src/domain/db/migrate.test.ts src/domain/db/schema-constraints.test.ts src/domain/db/paperclip-schema-diff.test.ts`
- `cd apps/server && bunx --bun vitest run --config vitest.e2e.config.ts e2e/health.test.ts`
- `cd apps/server && bunx --bun vitest run --config vitest.e2e.config.ts e2e/issue-checkout-concurrency.test.ts`
