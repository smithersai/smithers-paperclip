# 010 - Costs, Finance, Budgets, and Approvals

Status: todo
Owner: unassigned
Type: implementation
Phase: 9
Depends on: `009-heartbeat-runtime-completion.md`
References:

- `.smithers/specs/plan.md` section 12
- `.smithers/specs/design.md` sections 15-17
- `.smithers/specs/prd.md` sections 21-23

## Goal

Add governance controls using Smithers `<Aspects>`, token/cost events, `<Approval>`, `<ApprovalGate>`, and `<HumanTask>`.

## Scope

- Map Smithers `TokenUsageReported` and cost events to UI-facing cost projections.
- Configure Smithers `<Aspects>` for per-agent, per-project, and per-company budget guards.
- Implement cost compatibility APIs.
- Implement finance event APIs.
- Implement cost aggregation endpoints.
- Implement budget policy CRUD.
- Implement budget overview.
- Implement budget incident detection.
- Implement hard-stop pause/cancel enforcement.
- Implement budget incident resolution.
- Implement approval compatibility routes and copied UI bindings.
- Implement approval comments.
- Implement approval revision request/resubmit.
- Implement hire-agent approval flow.
- Implement budget override approval flow.
- Implement Smithers approval primitives for workflow-blocking approvals.
- Add dashboard budget/approval cards.

## Out of Scope

- Rebuilding Paperclip's approval persistence/orchestration subsystem.
- Rebuilding Paperclip's token/cost accounting engine.
- Enterprise finance integrations.

## Implementation Notes

- Smithers owns durable approval waits.
- Product approval rows are policy/projection data for UI compatibility.
- Product budget records define business policy; Smithers enforces per-task/per-run guards and reports usage.
- All approval payloads must be redacted before persistence or display.
- Budget hard stops must block new heartbeat invocation.

## Acceptance Criteria

- Cost event updates spend projections.
- Hard budget stop pauses affected scope and blocks new heartbeat.
- Board can raise budget and resume paused scope.
- Board can approve/reject hire request.
- Workflow-blocking approval resumes a waiting Smithers run.
- Dashboard and inbox show approval/budget work.
- No Paperclip approval engine or cost engine is ported.

## Verification

- Budget unit tests.
- Cost aggregation integration tests.
- Hard-stop E2E.
- Approval bridge workflow test.
- Approval UI E2E.
- Port `paperclip/tests/e2e/signoff-policy.spec.ts`.
