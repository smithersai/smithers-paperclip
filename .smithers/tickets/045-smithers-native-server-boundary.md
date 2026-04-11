# 045 - Smithers Native Server Boundary

Status: todo
Owner: unassigned
Type: architecture
Phase: smithers-native-correction
Depends on:

- `007-smithers-workflow-foundation.md`
- `017-paperclip-test-porting-release-gates.md`

References:

- `apps/server/src/index.ts`
- `apps/server/src/api/compatibility-routes/`
- `apps/server/src/workflows/gateway.ts`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `https://smithers.sh/integrations/gateway`
- `https://smithers.sh/integrations/server`

## Goal

Make Smithers the backend application boundary, not an auxiliary workflow engine beside a Hono application.

The target architecture is:

- Smithers Gateway is the primary control plane for runs, approvals, signals, cron, event streaming, and MCP.
- `paperclip.unified` is the primary product workflow entry point for mutations and long-running behavior.
- Hono/Bun code is a temporary transport compatibility edge only. It may authenticate, shape legacy DTOs, and call Smithers, but it must not own orchestration state or perform workflow-backed mutations directly.
- Product tables are projections, indexes, compatibility views, and domain invariant storage. They are not a second workflow runtime.

## Scope

- Write an implementation plan that classifies every server endpoint into one of:
  - Smithers Gateway RPC method.
  - Smithers built-in HTTP/server endpoint.
  - `paperclip.unified` workflow route.
  - Read-only projection endpoint.
  - Temporary compatibility adapter.
- Define the allowed non-Smithers backend surface. Keep this list small and explicit.
- Add a policy document for product code:
  - All mutations that affect product state, approvals, runs, routine dispatch, agent execution, plugin jobs, imports, costs, or events must be Smithers tasks/workflows/signals/approvals.
  - Compatibility routes may not write directly to product tables except for explicitly approved transport-only records.
  - No private Smithers runtime method monkey-patches.
  - No parallel scheduler, approval engine, event stream, MCP server, memory store, or cron loop when Smithers has the feature.
- Define a staged migration order that keeps the copied UI working while ownership moves to Smithers.
- Add a guardrail check that reports direct `INSERT`, `UPDATE`, and `DELETE` statements in `apps/server/src/api/compatibility-routes`.

## Out of Scope

- Rewriting every route in this ticket.
- Removing product projection tables.
- Changing UI behavior before replacement endpoints exist.

## Acceptance Criteria

- There is a checked-in architecture note that names Smithers as the backend source of truth.
- Every current compatibility route has an assigned Smithers-native destination or a documented exception.
- CI or a local script can flag new direct write SQL in compatibility routes.
- Follow-up tickets 046 through 053 have enough detail to implement the migration without re-deciding the architecture.

## Verification

- Run the direct-write scanner against `apps/server/src/api/compatibility-routes`.
- Review the endpoint map against all files in `apps/server/src/api/compatibility-routes`.
- Confirm no ticket in this correction batch asks for a new custom runtime when Smithers has the feature.
