# 088 - E2E Vitest: CLI Commands

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 015, 041
References:

- `.smithers/specs/features.md` — CLI group (40+ features)

## Goal

Add vitest e2e tests for the entire CLI surface: onboard, doctor, auth, issue management, company management, agent management, approval management, plugin management, routine management, adapter management, worktree management, and configuration commands.

## Gap Analysis

Zero CLI e2e tests exist. The CLI group has 40+ features spanning every major domain. This is the largest testing gap in the project.

## Test Files

- `apps/server/e2e/cli-onboard-doctor.test.ts`
- `apps/server/e2e/cli-auth.test.ts`
- `apps/server/e2e/cli-issues.test.ts`
- `apps/server/e2e/cli-companies.test.ts`
- `apps/server/e2e/cli-agents.test.ts`
- `apps/server/e2e/cli-approvals.test.ts`
- `apps/server/e2e/cli-routines-plugins-adapters.test.ts`
- `apps/server/e2e/cli-worktrees.test.ts`
- `apps/server/e2e/cli-context-config.test.ts`

## Features to Cover

### Onboarding & Diagnostics
- CLI_ONBOARD_WIZARD — interactive company/CEO setup
- CLI_DOCTOR_DIAGNOSTICS — health checks, dependency verification
- CLI_INIT — project initialization
- CLI_RESEED — database reseed

### Auth
- CLI_AUTH_BOOTSTRAP_CEO — bootstrap first CEO
- CLI_AUTH_LOGIN_LOGOUT_WHOAMI — login, logout, whoami
- CLI_AUTHENTICATION_CHALLENGE_RESPONSE — challenge/response flow

### Context & Configuration
- CLI_CONTEXT_PROFILES — show, list, use, set
- CLI_CONTEXT_SET_API_BASE — set API base URL
- CLI_CONTEXT_SET_API_KEY_ENV_VAR — set API key env var
- CLI_ENV_EXPORT — export env vars
- CLI_CONFIGURE — general configuration
- CLI_ALLOWED_HOSTNAME — hostname allowlist management
- CLI_DB_BACKUP — database backup

### Issue Management
- CLI_ISSUE_LIST_FILTERS — --status, --assignee-agent-id, --project-id, --match
- CLI_ISSUE_GET_BY_ID_OR_IDENTIFIER — UUID or PAP-42 style
- CLI_ISSUE_CREATE_WITH_ALL_FIELDS — full field creation
- CLI_ISSUE_UPDATE_WITH_COMMENT — update with attached comment
- CLI_ISSUE_CHECKOUT_RELEASE — checkout and release
- CLI_ISSUE_FEEDBACK_LIST_AND_EXPORT — ndjson/json export

### Company Management
- CLI_COMPANY_EXPORT_SELECTIVE — --include, --expand-referenced-skills
- CLI_COMPANY_IMPORT_INTERACTIVE — collision strategies
- CLI_COMPANY_DELETE_BY_ID_OR_PREFIX — deletion by ID or prefix
- CLI_COMPANY_FEEDBACK_LIST — feedback listing

### Agent Management
- CLI_AGENT_LIST_AND_GET — list and get agents
- CLI_AGENT_LOCAL_CLI_SETUP — API key + skill symlinks

### Approvals
- CLI_APPROVAL_CRUD — list, get, create, approve, reject, request-revision, resubmit, comment

### Other Domains
- CLI_DASHBOARD_GET — dashboard retrieval
- CLI_ROUTINE_CREATE_UPDATE_RUN — routine CRUD and manual run
- CLI_ROUTINE_DISABLE_ALL_DRY_RUN — bulk disable with dry run
- CLI_PLUGIN_INSTALL_NPM_OR_LOCAL — install plugins
- CLI_PLUGIN_LIST_STATUS_FILTER — list with status filter
- CLI_PLUGIN_ENABLE_DISABLE — enable/disable
- CLI_PLUGIN_UNINSTALL_WITH_FORCE_PURGE — uninstall with purge
- CLI_ADAPTER_MANAGEMENT — adapter listing and config
- CLI_HEARTBEAT_RUN — manual heartbeat invocation
- CLI_RUN_AGENT_ROUTINE — manual routine execution

### Worktree Management
- CLI_WORKTREE_MAKE_LIST_CLEANUP — create, list, cleanup worktrees
- CLI_WORKTREE_MERGE_HISTORY — merge history tracking
- CLI_WORKTREE_ENV_EXPORT — worktree env exports

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/cli-*.test.ts`.
