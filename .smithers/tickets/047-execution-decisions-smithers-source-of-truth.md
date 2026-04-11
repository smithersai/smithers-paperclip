# 047 - Execution Decisions Use Smithers Signals and Approvals as Source of Truth

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `018-execution-policy-workflow.md`
- `045-smithers-native-server-boundary.md`

References:

- `apps/server/src/api/compatibility-routes/issues.ts`
- `apps/server/src/domain/services/issue-service.ts`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `https://smithers.sh/components/signal`
- `https://smithers.sh/integrations/gateway`

## Goal

Prevent execution policy decisions from advancing product state unless the waiting Smithers workflow receives the decision.

Currently the execution decision route tries Gateway `approvals.decide` or `signals.send`, catches failure, and then applies the decision directly through `issueService`. That can leave a Smithers run waiting on an approval or signal while the issue has already moved forward.

## Scope

- Remove direct decision fallback for issues with an active `workflowRunId`.
- Deliver review decisions only through Gateway `signals.send`.
- Deliver approval decisions only through Gateway `approvals.decide`.
- Add an idempotent decision outbox if the route must accept decisions while Gateway is temporarily unavailable.
- Let the workflow task that receives the signal/approval update `execution_state`, assignment, approval projections, and activity.
- Add reconciliation for stale pending workflow states:
  - Detect waiting workflow plus product state drift.
  - Prefer re-sending the decision to Smithers or marking the workflow failed, not silently advancing the product state.
- Return a clear retryable error when a workflow-backed decision cannot be delivered.

## Out of Scope

- Redesigning execution policy stages.
- Removing product `execution_state` projection.

## Acceptance Criteria

- An active workflow-backed execution decision never mutates issue state unless Smithers accepts the signal or approval decision.
- Duplicate decision submissions are idempotent and do not create duplicate `execution_decisions`.
- Gateway downtime does not produce divergence between Smithers waiting state and product issue state.
- Product `execution_state.workflowRunId`, `approvalNodeId`, and stage metadata remain enough to resume through Smithers.

## Verification

- Test Gateway `signals.send` failure and verify issue state is unchanged or queued in an outbox.
- Test Gateway `approvals.decide` failure and verify approval/issue projections do not advance.
- Test duplicate review approval submission.
- Test resume after decision delivery.
