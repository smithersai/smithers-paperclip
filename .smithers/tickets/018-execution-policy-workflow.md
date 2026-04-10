# 018 - Issue Execution Policy Workflow

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-1
Depends on: 007, 009

## Goal

Implement the multi-stage review/approval execution policy that gates issue completion. When an issue has an execution policy, completing work triggers ordered review and approval stages before the issue can move to done.

## Scope

- Parse execution policy from issue `execution_policy` JSON field (mode: normal|auto, stages with type: review|approval and participants)
- Track execution state in `execution_state` JSON field (currentStage, currentParticipant, completedStages, lastDecision)
- Implement `issue.execution-policy` Smithers workflow using `<Loop>`, `<Approval>`, `<WaitForEvent>`
- When agent completes work on an issue, check if execution policy exists and start the workflow
- Review stages: assign to reviewer agent/user, wait for decision signal
- Approval stages: create product approval + Smithers `<Approval>` gate
- Handle "approved" → advance to next stage
- Handle "changes_requested" → return work to assignee with wakeup
- When all stages complete, mark execution state completed and transition issue
- API routes: GET/PATCH issue execution policy, POST execution decision
- Activity logging for each stage transition

## Features Covered

- ISSUE_EXECUTION_POLICY_MULTI_STAGE
- ISSUE_EXECUTION_DECISIONS_AND_TRANSITIONS
- ISSUE_EXECUTION_PARTICIPANT_ROTATION
- ISSUE_EXECUTION_RETURN_ASSIGNEE
- EXECUTION_DECISION_TRACKING
- RETURN_TO_ASSIGNEE_WORKFLOW
- APPROVAL_TRIGGERING_ON_COMPLETION

## Verification

- Test: create issue with 2-stage policy (review + approval), complete work, verify reviewer is assigned, approve review, verify approver is assigned, approve, verify issue transitions
- Test: changes_requested returns work to original assignee
- Test: policy with auto mode auto-starts review on completion
