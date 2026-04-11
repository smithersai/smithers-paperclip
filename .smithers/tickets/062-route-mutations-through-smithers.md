# 062 - Route All Product Mutations Through Smithers

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `061-smithers-native-server-boundary.md`

References:

- `apps/server/src/api/compatibility-routes/`
- `apps/server/src/workflows/paperclip-unified.workflow.tsx`
- `apps/server/src/workflows/gateway.ts`
- `apps/server/src/tools/registry.ts`
- `https://smithers.sh/integrations/gateway`
- `https://smithers.sh/concepts/workflows-overview`

## Goal

Move product mutations out of Hono route handlers and into Smithers workflows/tasks, leaving route handlers as thin compatibility adapters until the UI can speak Smithers-native APIs directly.

## Scope

- Create a common route-to-workflow adapter that:
  - Builds the `paperclip.unified` trigger envelope.
  - Calls Gateway `runs.create`.
  - Supports synchronous compatibility responses by waiting for terminal output when needed.
  - Preserves idempotency keys, actor identity, company scope, and request metadata in `ctx.auth` or workflow input.
- Convert high-value mutation routes first:
  - Agent heartbeat invoke.
  - Issue create/update/checkout/status transitions.
  - Routine manual/webhook dispatch.
  - Budget evaluation and hard-stop actions.
  - Company import/export apply.
  - Plugin job/tool execution.
- Ensure route handlers do not directly mutate product state for workflow-backed behavior.
- Make all product state changes happen inside Smithers `<Task>` nodes with typed outputs and stable node IDs.
- Keep read endpoints as projection readers until there is a Smithers-native read API replacement.
- Use `defineTool` or generated Smithers/OpenAPI tools for agent-facing product actions instead of duplicating route logic.

## Out of Scope

- Removing all compatibility routes in one pass.
- Replacing auth/session storage.
- UI migration away from legacy paths.

## Acceptance Criteria

- The selected mutation routes call Smithers instead of directly writing product state.
- Product projections are updated by Smithers tasks and remain compatible with existing UI DTOs.
- A failed Smithers run returns an error response instead of applying the mutation outside Smithers.
- Route-level idempotency maps to Smithers run/task idempotency.
- Existing e2e coverage for converted routes still passes.

## Verification

- Add tests proving converted routes create Smithers runs.
- Add a test that a failed workflow does not partially mutate product state through route fallback.
- Run e2e suites covering agents, issues, routines, budgets, plugins, and portability.
