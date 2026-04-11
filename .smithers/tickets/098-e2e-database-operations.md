# 098 - E2E Vitest: Database Operations

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 034
References:

- `.smithers/specs/features.md` — DATABASE_LAYER group

## Goal

Add vitest e2e tests for user-facing database operations: backup/restore, migration management, and PostgreSQL support.

## Gap Analysis

No database operation tests exist. These are user-facing operations triggered via CLI or API.

## Test File

`apps/server/e2e/database-operations.test.ts`

## Features to Cover

- DATABASE_BACKUP_RESTORE — backup and restore database
- DATABASE_MIGRATIONS — migration listing and status
- MIGRATION_AUTO_APPLY — auto-apply pending migrations on startup
- MIGRATION_HISTORY_RECONCILIATION — reconcile migration history

## Tests to Write

1. **Database backup** — trigger backup, verify backup file created
2. **Database restore** — restore from backup, verify data integrity
3. **Migration status** — verify all migrations applied
4. **Migration auto-apply** — verify migrations run on startup

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/database-operations.test.ts`.
