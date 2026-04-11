# 069 - Workflow Graph Hygiene and Legacy Cleanup

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `061-smithers-native-server-boundary.md`

References:

- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `apps/server/src/workflows/company-import-apply.workflow.tsx`
- `apps/server/src/workflows/agent-heartbeat.workflow.tsx`
- `apps/server/src/workflows/issue-execution-policy.workflow.tsx`
- `apps/server/src/workflows/UNIFIED_WORKFLOW_PROPOSAL.md`
- `https://smithers.sh/components/decision-table`
- `https://smithers.sh/components/subflow`
- `https://smithers.sh/reference/types`

## Goal

Make the workflow tree idiomatic Smithers: declarative, typed, inspectable, and free of legacy files that can drift from the unified app.

## Scope

- Replace the local `DecisionTable` implementation in `paperclip-unified.workflow.tsx` with Smithers native `<DecisionTable>`.
- Add labels/IDs to route table rules so frames and debug output are auditable.
- Split large branch bodies into internal Smithers components or `<Subflow>` boundaries as recommended by `UNIFIED_WORKFLOW_PROPOSAL.md`.
- Keep one public workflow key for new calls, with old workflow names only as temporary drain aliases if needed.
- Retire or clearly quarantine unregistered legacy workflow files:
  - `agent-heartbeat.workflow.tsx`
  - `approval-bridge.workflow.tsx`
  - `budget-evaluate.workflow.tsx`
  - `routine-dispatch.workflow.tsx`
  - `issue-execution-policy.workflow.tsx`
  - company import/export standalone workflows
- Fix any remaining `output="string"` task output usage to `output={outputs.name}`.
- Ensure company import apply uses the typed output wrapper from the unified branch.
- Add render-frame tests that assert the top-level route table and key branch nodes are mounted as expected.

## Out of Scope

- Rewriting business logic unrelated to workflow shape.
- Removing compatibility aliases before waiting old runs are drained or cancelled.

## Acceptance Criteria

- The top-level route dispatch uses native Smithers `<DecisionTable>`.
- Workflow output props use registered Zod schemas, not string keys.
- Legacy workflows are either removed, converted to thin imports of unified branches, or documented as drain-only.
- Render-frame output is readable enough to identify route, branch, approval, signal, cron, and heartbeat nodes.
- The unified workflow is no longer a single monolithic ownership boundary for all branch implementation details.

## Verification

- Render-frame tests for `agent.heartbeat`, `issue.executionPolicy`, `routine.schedulerTick`, and `company.importApply`.
- Typecheck catches string-output regressions.
- Test no unregistered legacy workflow file is referenced by active code except documented drain aliases.
