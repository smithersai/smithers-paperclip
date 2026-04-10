# 012 - Execution Workspaces and Work Products

Status: todo
Owner: unassigned
Type: implementation
Phase: 11
Depends on: `009-heartbeat-runtime-completion.md`
References:

- `.smithers/specs/plan.md` section 14
- `.smithers/specs/design.md` section 19
- `.smithers/specs/prd.md` sections 16 and 17

## Goal

Make agent outputs and execution environments first-class while using Smithers workflow durability for provisioning and cleanup.

## Scope

- Implement execution workspace records and compatibility APIs.
- Implement project workspace runtime service controls.
- Implement workspace policy parsing/gating.
- Implement `workspace.realize` workflow.
- Implement git worktree provisioning.
- Implement managed checkout provisioning.
- Implement runtime service start/stop/reuse.
- Implement workspace operation queue/projections and logs.
- Implement issue workspace inheritance.
- Implement workspace close readiness.
- Implement workspace cleanup and artifact cleanup.
- Implement work product CRUD.
- Implement issue workspace/work product UI bindings.
- Implement project workspace and execution workspace pages.

## Out of Scope

- Multi-node/cloud workspace coordination.
- Full plugin workspace extensions.

## Implementation Notes

- Use Smithers `<Worktree>` when the work itself is Smithers-native.
- Keep product workspace records where the copied UI needs inspection, close readiness, runtime services, and workspace ownership.
- Workspace close must be conservative around dirty/untracked files, ahead/behind status, linked open issues, active runtime services, and destructive actions.
- Runtime services must be visible and recoverable.

## Acceptance Criteria

- Project can define a primary workspace.
- Issue can run in shared or isolated workspace.
- Runtime service can start and expose a URL.
- Work products show preview, branch, PR, artifact, document, or external URL outputs.
- Primary work product promotion is transactional.
- Unsafe workspace close is blocked with clear reasons.

## Verification

- Workspace policy unit tests.
- Git worktree integration tests.
- Runtime service lifecycle tests.
- Workspace close readiness tests.
- Work product transaction tests.
- UI E2E for workspace and work product.
