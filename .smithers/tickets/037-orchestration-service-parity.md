# 037 - Orchestration Service Parity

Status: todo
Owner: orchestration-parity
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 034
- 035
- 036

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `apps/server/src/workflows/schemas.ts`
- `paperclip/server/src`
- `paperclip/server/src/__tests__/heartbeat-*.test.ts`
- `paperclip/server/src/__tests__/issue-execution-policy*.test.ts`
- `paperclip/server/src/__tests__/routines*.test.ts`
- `paperclip/server/src/__tests__/approvals-service.test.ts`
- `paperclip/server/src/__tests__/execution-workspaces-service.test.ts`

## Original Paperclip Source Areas

- `paperclip/server/src`
- `paperclip/server/src/services`
- `paperclip/server/src/services/heartbeat.ts`
- `paperclip/server/src/services/routines.ts`
- `paperclip/server/src/services/issue-execution-policy.ts`
- `paperclip/server/src/services/execution-workspaces.ts`

## Parity Test Sources

- `paperclip/server/src/__tests__/heartbeat-*.test.ts`
- `paperclip/server/src/__tests__/issue-execution-policy*.test.ts`
- `paperclip/server/src/__tests__/routines*.test.ts`
- `paperclip/server/src/__tests__/approvals-service.test.ts`
- `paperclip/server/src/__tests__/execution-workspaces-service.test.ts`

## Goal

Restore Paperclip's orchestration behavior for heartbeats, routines, execution policy, approvals, runtime sessions, logs, budgets, workspaces, and work products while using Smithers only as an implementation substrate where it preserves those contracts.

## Scope

- Split the monolithic `paperclip.unified` workflow into Paperclip-equivalent workflow/service boundaries where needed for clarity and testability.
- Restore heartbeat lifecycle: checkout, wake triggers, prompt/context construction, workspace/session selection, log streaming, transcript persistence, completion, recovery, cancellation, and summary.
- Restore execution policy state machine: review stages, approval stages, participant rotation, return-to-assignee behavior, and decision transitions.
- Restore approval idempotency, authorization, activity, comments, and linked issue behavior.
- Restore routine scheduling semantics: cron/timezone, webhook triggers, signing, variables, concurrency policies, catch-up policies, coalescing, idempotency keys, and run history.
- Restore budget, quota window, monthly spend, cost attribution, and budget incident side effects.
- Restore execution workspace lifecycle, runtime services, close readiness, audit logs, and artifact cleanup.
- Restore work product transaction behavior and review state transitions.
- Preserve Smithers Gateway, durable workflows, timers, approvals, and signals only behind Paperclip-compatible service APIs.

## Acceptance Criteria

- Original Paperclip orchestration tests pass or are ported with equivalent external assertions.
- Long-running operations expose Paperclip-compatible status, logs, cancellation, failure, and recovery behavior.
- Activity, inbox, dashboard, cost, and budget side effects match original Paperclip test expectations.
- Workflow output tables do not replace required Paperclip domain records.

## Verification

- Port heartbeat, routines, execution policy, approvals, budgets, costs, workspaces, work products, monthly spend, and quota window tests from `paperclip/server/src/__tests__`.
- Add workflow crash/restart recovery tests for active runs.
- Run E2E signoff policy and routine flows.
