# 070 - Smithers Cost, Usage, and Budget Gates

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `061-smithers-native-server-boundary.md`
- `062-route-mutations-through-smithers.md`

References:

- `apps/server/src/domain/services/cost-service.ts`
- `apps/server/src/domain/services/budget-service.ts`
- `apps/server/src/workflows/budget-evaluate.workflow.tsx`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `apps/server/src/events/compatibility-translator.ts`
- `https://smithers.sh/concepts/aspects`
- `https://smithers.sh/runtime/events`
- `https://smithers.sh/guides/monitoring-logs`

## Goal

Use Smithers run events, token usage events, metrics, and aspects as the source for agent execution cost and budget enforcement.

The product can keep cost and finance projections for UI compatibility, but usage attribution should not depend on agents hand-returning cost fields or on a second accounting path outside Smithers.

## Scope

- Identify Smithers usage/cost events emitted by built-in agents and tools.
- Populate `cost_events` and finance projections from Smithers usage events or aspects.
- Replace manual cost parsing from agent output where Smithers already records usage.
- Move budget preflight and hard-stop checks into Smithers workflow gates:
  - Preflight budget checks as tasks/branches before expensive agent execution.
  - Soft threshold notifications as workflow outputs/events.
  - Hard stop as Gateway cancellation or skipped task behavior.
- Ensure budget override approvals use Smithers `<Approval>` and the unified approval inbox.
- Make budget enforcement idempotent on resume.
- Keep product budget policy tables as editable policy records and UI projections.

## Out of Scope

- Removing all finance tables.
- Implementing a new billing provider.

## Acceptance Criteria

- Agent/token usage from Smithers is enough to recreate product cost rows for completed runs.
- Budget gates run inside Smithers before expensive tasks execute.
- Budget hard stops cancel or prevent Smithers work, not only product `heartbeat_runs` rows.
- Budget override approvals use the Smithers approval path from ticket 064.
- Product dashboards still show cost and budget summaries.

## Verification

- Test a Smithers run with token usage creates product cost projection rows.
- Test a hard-stop budget prevents agent task execution.
- Test a soft budget threshold records notification activity once.
- Test budget override approval resumes the blocked workflow through Smithers.
