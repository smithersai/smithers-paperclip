# 089 - E2E Vitest: Worktree System

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 015, 025
References:

- `.smithers/specs/features.md` — WORKTREE_SYSTEM group (20+ features)

## Goal

Add vitest e2e tests for the worktree system: creation, seeding, database isolation, merge, synchronization, and cleanup.

## Gap Analysis

Zero worktree tests exist. The workspace-lifecycle.test.ts covers project workspaces but not the standalone worktree system (database cloning, port detection, merge history, etc.).

## Test File

`apps/server/e2e/worktree-system.test.ts`

## Features to Cover

- WORKTREE_CREATION — create worktree with isolated database
- WORKTREE_SEED_MODES — full vs restricted seeding (table exclusion/nullification)
- WORKTREE_EMBEDDED_POSTGRESQL — embedded PG for worktree
- WORKTREE_DATABASE_BACKUP_RESTORE_SEEDING — backup/restore based seeding
- WORKTREE_PORT_CONFLICT_DETECTION — detect and avoid port conflicts
- WORKTREE_CONFIGURATION_PERSISTENCE — persist worktree config
- WORKTREE_CWD_REBINDING — rebind project workspace paths
- WORKTREE_MERGE_HISTORY_TRACKING — track merge operations
- WORKTREE_MERGE_SELECTIVE_SCOPES — issue, attachment, comment, document scopes
- WORKTREE_TO_MAIN_MERGE — merge worktree data back to main
- WORKTREE_RESEED — reseed worktree from main
- ISSUE_REPLICATION_TO_WORKTREE — replicate issues to worktree
- WORKTREE_ISOLATION_ENFORCEMENT — enforce data isolation
- WORKTREE_COLOR_CODING — worktree visual identification
- WORKTREE_DATA_SYNCHRONIZATION — sync data between worktree and main
- WORKTREE_GIT_HOOK_PROPAGATION — propagate git hooks
- WORKTREE_ENV_SHELL_EXPORTS — PAPERCLIP_CONFIG, PAPERCLIP_HOME, PAPERCLIP_INSTANCE_ID
- WORKTREE_SECRETS_KEY_COPYING — copy secrets encryption key
- WORKTREE_MIGRATION_AUTO_APPLY — auto-apply migrations on worktree
- WORKTREE_LISTING_AND_CLEANUP — list and clean up worktrees

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/worktree-system.test.ts`.
