# 064 - Smithers Native Approvals and Inbox

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `061-smithers-native-server-boundary.md`
- `063-execution-decisions-smithers-source-of-truth.md`

References:

- `apps/server/src/api/compatibility-routes/approvals.ts`
- `apps/server/src/domain/services/approval-service.ts`
- `apps/server/src/mcp/tools.ts`
- `apps/server/src/workflows/approval-bridge.workflow.tsx`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `https://smithers.sh/concepts/approvals`
- `https://smithers.sh/integrations/gateway`

## Goal

Use Smithers `<Approval>` and Gateway approval APIs as the approval lifecycle for workflow-backed approvals.

The product `approvals` table should be a UI projection and domain metadata view, not a parallel approval engine with separate approve/reject/resubmit semantics for the same workflow gate.

## Scope

- Classify approval types:
  - Workflow-backed approvals that must be Smithers `<Approval>` nodes.
  - Pure product records that should become short Smithers approval workflows or be explicitly documented as non-workflow exceptions.
- Store company, issue, approval type, participant, and UI metadata in the Smithers approval request metadata.
- Replace workflow-backed `approvalService.approve/reject` calls with Gateway `approvals.decide`.
- Make API approval routes resolve Smithers approvals first, then update product projections from Smithers events or follow-up tasks.
- Update MCP `approve` and `reject` tools to call Smithers approval resolution for workflow-backed approvals.
- Build inbox/dashboard pending approval counts from Smithers pending approvals plus product projection metadata.
- Remove `approval.bridge` if it only mirrors product approvals into Smithers. If a bridge remains temporarily, mark it as compatibility-only and one-way.

## Out of Scope

- Removing comments or UI-specific approval metadata.
- Removing projection rows needed by existing UI screens.

## Acceptance Criteria

- Workflow-backed approvals cannot be approved in the product table while the Smithers approval remains pending.
- Smithers denial handling is declared in the workflow with `onDeny` and downstream branches.
- Pending approval lists include Smithers `runId`, `nodeId`, `iteration`, request metadata, and product identifiers.
- Approval decisions are auditable through Smithers run events and visible through the existing UI projection.

## Verification

- Test API approve/reject resumes a waiting Smithers approval.
- Test MCP approve/reject resumes a waiting Smithers approval.
- Test duplicate approval decision is rejected or idempotently mapped by Smithers.
- Test dashboard/inbox counts reflect Smithers pending approvals.
