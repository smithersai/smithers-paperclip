# 050 - Routines Use One Smithers Cron Path

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `020-routine-cron-scheduling.md`
- `045-smithers-native-server-boundary.md`

References:

- `apps/server/src/domain/services/routine-service.ts`
- `apps/server/src/api/compatibility-routes/routines.ts`
- `apps/server/src/workflows/index.ts`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `https://smithers.sh/integrations/gateway`

## Goal

Eliminate the mixed routine scheduler where Gateway cron rows trigger a Smithers workflow that then runs a separate product cron scanner.

Smithers Gateway cron should be the scheduler. Product routine tables can keep editable schedule metadata, catch-up policy, and run history, but there should be one clear path that fires routines.

## Scope

- Choose exactly one supported cron strategy:
  - Global tick: one Smithers scheduled workflow scans due product routine triggers.
  - Targeted cron: one Gateway cron per trigger, only if the cron can deliver static trigger input to `paperclip.unified`.
- Remove per-trigger `cron.add` rows that point at `paperclip.unified` without trigger input.
- Remove stale `registerActiveScheduleTriggers` paths if they are no longer used.
- Centralize cron parsing and `next_run_at` computation. Do not duplicate it in both `routine-service.ts` and `paperclip-unified.workflow.tsx`.
- Keep catch-up and concurrency policy as workflow task logic with idempotency keys.
- Make cron event/run projection rely on Smithers cron state and events.

## Out of Scope

- Removing routine product records.
- Removing webhook routine triggers.

## Acceptance Criteria

- Each schedule trigger can be explained as either part of the global tick or a targeted Gateway cron with explicit input.
- A schedule trigger does not create duplicate scheduler ticks for the same due time.
- Gateway `cron.list` reflects the expected cron rows and no ambiguous per-trigger rows.
- Product `next_run_at`, `last_fired_at`, and routine run history are projections of the chosen Smithers path.

## Verification

- Test a schedule trigger fires once per due instant.
- Test disabled/paused routines do not fire.
- Test catch-up cap and coalescing through Smithers workflow tasks.
- Test Gateway `cron.list` after create/update/delete routine trigger.
