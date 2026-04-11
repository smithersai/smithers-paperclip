# 084 - E2E Playwright: Routine Advanced Features

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 011, 020
References:

- `.smithers/specs/features.md` — ROUTINES_AND_SCHEDULING group

## Goal

Add Playwright browser tests for routine scheduling, webhook triggers, run history, pause/resume, and variable management beyond basic CRUD.

## Gap Analysis

Existing `routine-crud.spec.ts` only covers listing and opening a routine detail. Missing coverage:

- Routine cron expression scheduling UI (ROUTINE_CRON_EXPRESSION_SCHEDULING)
- Routine trigger types display (ROUTINE_TRIGGER_TYPES)
- Routine trigger webhook generation (ROUTINE_TRIGGER_WEBHOOK_GENERATION)
- Routine agent assignment UI (ROUTINE_AGENT_ASSIGNMENT)
- Routine concurrency policies UI (ROUTINE_CONCURRENCY_POLICIES)
- Routine variable types and management (ROUTINE_VARIABLE_TYPES)
- Routine pause/resume (ROUTINE_PAUSE_RESUME)
- Routine run history display (ROUTINE_RUN_HISTORY)
- Routine run linked issue (ROUTINE_RUN_LINKED_ISSUE)

## Spec File

`tests/e2e-browser/routine-advanced.spec.ts`

## Tests to Write

1. **Create routine with cron schedule** — fill in cron expression from UI, verify saved
2. **Routine agent assignment** — assign agent to routine, verify displayed on detail
3. **Routine webhook trigger** — create webhook-triggered routine, verify webhook URL generated
4. **Routine variables** — add variables with different types, verify they display on detail
5. **Routine pause/resume** — pause active routine, verify paused state, resume, verify active
6. **Routine run history** — trigger routine via API, verify run appears in history list
7. **Routine concurrency policy display** — set concurrency policy, verify it shows on detail

## Verification

All tests pass in `npx playwright test tests/e2e-browser/routine-advanced.spec.ts`.
