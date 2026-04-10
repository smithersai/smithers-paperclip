# 011 - Routines and Gateway Cron

Status: todo
Owner: unassigned
Type: implementation
Phase: 10
Depends on:

- `009-heartbeat-runtime-completion.md`
- `010-costs-budgets-approvals.md`

References:

- `.smithers/specs/plan.md` section 13
- `.smithers/specs/design.md` section 18
- `.smithers/specs/prd.md` section 22

## Goal

Support scheduled, manual, API, and webhook automation using Gateway cron and Smithers workflows.

## Scope

- Implement routine CRUD.
- Implement routine variables and interpolation.
- Implement schedule trigger create/update/delete.
- Implement webhook trigger create/update/delete.
- Implement trigger secret rotation.
- Implement manual/API run.
- Implement public webhook fire route with signing modes.
- Implement `routine.dispatch` workflow.
- Register schedule triggers with Gateway cron.
- Implement schedule reconciliation for edited/disabled routines and missed catch-up windows.
- Implement concurrency policies.
- Implement catch-up policies.
- Implement routine run history.
- Implement copied routine UI bindings.

## Out of Scope

- Porting Paperclip's cron loop.
- Plugin-provided routine types.

## Implementation Notes

- Gateway cron is the scheduler.
- Routines remain product records so the UI can edit schedules and show recent runs.
- Dispatch creates or reuses issues and queues wakeups through domain services.
- Webhook signing must support the PRD modes and reject invalid signatures clearly.

## Acceptance Criteria

- Manual routine run creates an issue.
- Schedule trigger fires and creates an issue.
- Webhook trigger validates signature and creates an issue.
- Disabled routines do not run.
- Coalesce, skip, and enqueue policies behave correctly.
- Routine run history links to issues.
- No Paperclip cron loop is ported.

## Verification

- Routine service tests.
- Webhook signature tests.
- Gateway cron registration/reconciliation tests.
- Routine dispatch workflow tests.
- UI routine E2E.
