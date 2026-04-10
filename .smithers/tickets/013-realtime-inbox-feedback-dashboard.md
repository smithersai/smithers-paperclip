# 013 - Realtime, Inbox, Feedback, and Dashboard Analytics

Status: todo
Owner: unassigned
Type: implementation
Phase: 12
Depends on:

- `006-copy-paperclip-ui-live-data.md`
- `009-heartbeat-runtime-completion.md`
- `010-costs-budgets-approvals.md`

References:

- `.smithers/specs/plan.md` section 15
- `.smithers/specs/design.md` sections 24 and 27
- `.smithers/specs/prd.md` sections 19, 24, 26, and 31

## Goal

Complete operator visibility using Gateway WebSocket/SSE, Smithers progress events, compatibility projections, inbox state, feedback capture, and dashboard analytics.

## Scope

- Use Gateway WebSocket/SSE live event streaming.
- Implement company-scoped subscriptions.
- Implement live issue updates.
- Implement live transcript streaming.
- Implement sidebar badges.
- Implement inbox dismissals and badge counts.
- Implement unread/read/archive behavior.
- Implement activity aggregation/analytics.
- Implement dashboard charts.
- Implement feedback votes.
- Implement feedback traces.
- Implement feedback redaction and bundle creation.
- Implement feedback export workflow.
- Implement telemetry consent/config.

## Out of Scope

- Rebuilding Paperclip's live-events server.
- External telemetry submission beyond configured/consented behavior.

## Implementation Notes

- Smithers events and `onProgress` are the realtime source for runs.
- Domain mutations can publish product live events when they are not already represented by Smithers.
- Use event IDs and client dedupe to avoid duplicate UI updates.
- Feedback bundles must be sanitized and must not include raw secrets.

## Acceptance Criteria

- UI updates active run status without refresh.
- Live transcript chunks appear in the copied transcript UI.
- Inbox counts are correct and user-specific.
- Read/unread/archive/dismiss behavior persists.
- Feedback traces can be captured, redacted, bundled, and exported.
- Dashboard charts reflect live data/projections.

## Verification

- Live updates provider tests.
- Gateway WebSocket/SSE integration test.
- Inbox service tests.
- Feedback redaction tests.
- Dashboard aggregation tests.
- Port reusable inbox, activity-format, transcript, and issue-chat UI tests.
