# 025 - Workspace Provisioning and Close Readiness

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-2
Depends on: 012

## Goal

Implement execution workspace lifecycle: provision git worktrees or shared workspaces for agent execution, track workspace state, enforce close readiness checks before cleanup.

## Scope

- Implement `workspace.realize` Smithers workflow:
  - Parse workspace policy (shared, isolated, operator_branch, reuse_existing)
  - For isolated: create git worktree via `git worktree add`
  - For shared: reuse project primary workspace path
  - Record execution workspace in DB with status=active
- Implement `workspace.close` Smithers workflow:
  - Check close readiness: dirty files, untracked files, ahead/behind, linked open issues, active runtime services
  - Block destructive close with clear warnings
  - Clean up artifacts and worktree if safe
  - Update workspace status to archived
- Runtime services: start/stop services tied to workspaces
- Workspace operations audit log: record provision, close, cleanup events
- Wire workspace realization into heartbeat workflow (before agent execution)
- Issue workspace inheritance: child issues inherit parent's workspace
- API routes:
  - POST /execution-workspaces/:id/close
  - GET /execution-workspaces/:id/operations
  - POST /projects/:pid/workspaces/:wid/runtime-services/:action

## Features Covered

- EXECUTION_WORKSPACE_CREATION
- EXECUTION_WORKSPACE_STATUS_TRACKING
- EXECUTION_WORKSPACE_RUNTIME_CONTROL
- EXECUTION_WORKSPACE_PROVIDER_STRATEGIES
- EXECUTION_WORKSPACE_MODES
- WORKSPACE_RUNTIME_SERVICES
- WORKSPACE_OPERATIONS_AUDIT_LOG
- WORKSPACE_REUSE_ELIGIBILITY
- WORKSPACE_CLOSE_READINESS_CHECKS
- WORKSPACE_DESTRUCTIVE_CLOSE
- WORKSPACE_ARTIFACT_CLEANUP

## Verification

- Test: realize workspace for issue, verify execution_workspace record created
- Test: close workspace with dirty files returns warning
- Test: close clean workspace succeeds
- Test: workspace operations logged
- Test: child issue inherits parent workspace
