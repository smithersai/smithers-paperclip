# 049 - Smithers Gateway Realtime Events

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `045-smithers-native-server-boundary.md`

References:

- `apps/server/src/events/compatibility-translator.ts`
- `apps/server/src/events/live-events.ts`
- `apps/server/src/api/compatibility-routes/ws-events.ts`
- `apps/server/src/index.ts`
- `https://smithers.sh/integrations/gateway`
- `https://smithers.sh/integrations/server`
- `https://smithers.sh/runtime/events`

## Goal

Replace the custom in-memory live event runtime and private Gateway monkey-patch with Smithers durable events and Gateway streaming.

## Scope

- Remove or retire `attachGatewayLiveEventBridge`.
- Do not patch `Gateway.handleSmithersEvent` or any private Smithers method.
- Use a supported Smithers event surface:
  - Gateway WebSocket subscriptions for live run events.
  - Smithers HTTP SSE run event endpoint where appropriate.
  - Persisted `_smithers_events` for catch-up and reconnect.
- Keep a compatibility translator for copied UI event names, but feed it from Smithers events or product projection changes through a documented subscription path.
- Add `afterSeq` or equivalent resume support so clients can reconnect without losing events.
- Make event sequence numbers durable per run/company rather than process-local.
- Remove duplicate heartbeat ping/pong code if Gateway already covers the connection used by the UI.

## Out of Scope

- Changing UI event names in this ticket.
- Removing product activity records.

## Acceptance Criteria

- No code references private `handleSmithersEvent`.
- Live run status, node output, tool events, approval events, and cron events come from Smithers event streams.
- Reconnecting clients can catch up from durable events.
- Restarting the server does not reset event ordering in a way that breaks clients.
- Company scoping is enforced either by Gateway auth/scopes or a documented compatibility filter.

## Verification

- Test UI SSE/WebSocket receives Smithers run status without private monkey-patching.
- Test reconnect after missed events returns only events after the requested sequence.
- Test company A does not receive company B events.
- Test server restart does not lose persisted run events.
