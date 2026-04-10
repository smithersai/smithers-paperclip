# 023 - Realtime WebSocket Event Delivery

Status: todo
Owner: unassigned
Type: implementation
Phase: tier-1
Depends on: 013

## Goal

Complete the realtime event system so the UI receives live updates via WebSocket without polling. The Codex agents built the pub/sub and SSE infrastructure — this ticket wires it end-to-end with the UI's LiveUpdatesProvider.

## Scope

- Implement WebSocket upgrade in Bun.serve for `/api/companies/:companyId/events/ws`
- Wire WebSocket connections to the live event pub/sub system
- Ensure all domain mutations publish events:
  - Issue created/updated/status changed → `activity.logged`
  - Agent status changed → `agent.status`
  - Heartbeat run queued/started/completed/failed → `heartbeat.run.status`, `heartbeat.run.queued`
  - Comment created → `activity.logged`
  - Approval created/decided → `activity.logged`
  - Run log entry → `heartbeat.run.log`
- Match the event shapes expected by `ui/ui/src/context/LiveUpdatesProvider.tsx`:
  - `{ type: "heartbeat.run.queued", data: { runId, agentId, ... } }`
  - `{ type: "heartbeat.run.status", data: { runId, status, agentId, ... } }`
  - `{ type: "agent.status", data: { agentId, status, ... } }`
  - `{ type: "activity.logged", data: { action, entityType, entityId, ... } }`
- Company-scoped subscriptions: only receive events for the connected company
- Authentication: validate WebSocket connection has access to the company
- Heartbeat ping/pong to keep connections alive

## Features Covered

- WEBSOCKET_LIVE_EVENT_STREAMING
- COMPANY_SCOPED_LIVE_EVENTS
- REALTIME_RUN_STATUS_UPDATES
- REALTIME_ISSUE_UPDATES
- LIVE_TRANSCRIPT_STREAMING

## Verification

- Test: connect WebSocket, create an issue, verify event received
- Test: connect to company A, create issue in company B, verify NO event received
- Test: SSE fallback works with same event shapes
- Test: heartbeat run status events flow through WebSocket
