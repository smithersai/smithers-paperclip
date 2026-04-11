# 081 - E2E Playwright: Heartbeat Agent Runtime UI

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 009
References:

- `.smithers/specs/features.md` — HEARTBEAT_AGENT_RUNTIME group

## Goal

Add Playwright browser tests covering run listing, run status display, transcript viewing, and run management in the browser UI.

## Gap Analysis

No existing Playwright test covers the heartbeat/runtime UI. Features missing coverage:

- Run status machine display (RUN_STATUS_MACHINE)
- Live runs listing (LIVE_RUNS_LISTING)
- Run transcript capture/viewing (RUN_TRANSCRIPT_CAPTURE)
- Run log retrieval display (RUN_LOG_RETRIEVAL)
- Run cancellation from UI (RUN_CANCELLATION)
- Run summary generation display (RUN_SUMMARY_GENERATION)
- Execution decision tracking display (EXECUTION_DECISION_TRACKING)
- Agent work product generation display (AGENT_WORK_PRODUCT_GENERATION)

## Spec File

`tests/e2e-browser/heartbeat-runtime.spec.ts`

## Tests to Write

1. **Runs list page loads** — navigate to runs/activity, verify run entries render
2. **Run status display** — create run via API with status, verify status badge renders correctly
3. **Run detail transcript** — open a run detail, verify transcript content displays
4. **Run log retrieval** — verify run logs section renders
5. **Run cancellation** — cancel an active run from UI (if supported), verify status changes
6. **Work product display** — run with work products shows them on detail page

## Verification

All tests pass in `npx playwright test tests/e2e-browser/heartbeat-runtime.spec.ts`.
