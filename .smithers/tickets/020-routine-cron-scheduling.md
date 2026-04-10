# 020 - Routine Cron Scheduling via Gateway

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-1
Depends on: 011

## Goal

Wire routine schedule triggers to Smithers Gateway cron so routines actually fire on schedule. Currently routines have cron expressions stored but no scheduler evaluates them.

## Scope

- On server startup, load all active routines with schedule triggers and register them with Gateway cron: `gateway.register("routine.<id>", routineDispatch, { schedule: cronExpression })`
- When a routine is created/updated/deleted, sync the cron registration with Gateway
- When a routine is paused, remove its cron job; when resumed, re-register
- Implement `routine.scheduler-tick` workflow that evaluates all due triggers
- Implement catch-up policies: skip_missed (default) or enqueue_missed_with_cap
- Implement concurrency policies in the dispatch workflow: coalesce_if_active, always_enqueue, skip_if_active
- Webhook trigger: validate signing (bearer, hmac_sha256, github_hmac, none) in the public webhook fire route
- Variable interpolation: replace `{{varName}}` in routine title/description with trigger payload values
- Compute and store `next_run_at` on routine triggers after each fire
- API: GET /routines/:id/runs shows linked issues, POST /webhooks/routines/:publicTriggerId fires webhook

## Features Covered

- ROUTINE_CRON_EXPRESSION_SCHEDULING
- ROUTINE_TIMEZONE_SUPPORT
- ROUTINE_TRIGGER_WEBHOOK_GENERATION
- ROUTINE_TRIGGER_SIGNING_MODES
- ROUTINE_TRIGGER_SECRET_ROTATION
- ROUTINE_CONCURRENCY_POLICIES
- ROUTINE_CATCH_UP_POLICIES
- ROUTINE_RUN_COALESCING
- ROUTINE_VARIABLE_INTERPOLATION
- ROUTINE_IDEMPOTENCY_KEY
- ROUTINE_WEBHOOK_DELIVERY
- ROUTINE_PUBLIC_WEBHOOK_FIRE
- ROUTINE_BULK_DISABLE

## Verification

- Test: create routine with cron "*/5 * * * *", verify Gateway has registered cron
- Test: manual run creates issue with interpolated title
- Test: webhook fire with HMAC signature succeeds, invalid signature returns 403
- Test: coalesce_if_active policy reuses existing in-progress issue
- Test: skip_if_active policy returns skip when active issue exists
- Test: paused routine does not fire
