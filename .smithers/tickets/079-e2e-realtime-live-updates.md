# 079 - E2E Playwright: Realtime & Live Updates

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 013, 023
References:

- `.smithers/specs/features.md` — REALTIME_AND_LIVE_UPDATES group

## Goal

Add Playwright browser tests verifying that WebSocket-driven live updates are reflected in the UI without page reload.

## Gap Analysis

No existing Playwright test covers realtime/live update behavior. Features missing coverage:

- WebSocket live event streaming (WEBSOCKET_LIVE_EVENT_STREAMING)
- Company scoped live events (COMPANY_SCOPED_LIVE_EVENTS)
- Realtime run status updates (REALTIME_RUN_STATUS_UPDATES)
- Realtime issue updates (REALTIME_ISSUE_UPDATES)
- Live transcript streaming (LIVE_TRANSCRIPT_STREAMING)

## Spec File

`tests/e2e-browser/realtime-live-updates.spec.ts`

## Tests to Write

1. **Issue update live reflection** — open issue detail, update issue via API, verify UI updates without reload
2. **Agent status live update** — view agent list, change agent status via API, verify badge updates live
3. **Activity feed live append** — open activity page, create entity via API, verify new event appears
4. **Run status live tracking** — open a run detail (if UI exists), verify status transitions appear live
5. **Company-scoped isolation** — verify events from other companies don't leak into current view

## Verification

All tests pass in `npx playwright test tests/e2e-browser/realtime-live-updates.spec.ts`.
