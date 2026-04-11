# 034 - Database Schema and Migration Parity

Status: todo
Owner: unassigned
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
