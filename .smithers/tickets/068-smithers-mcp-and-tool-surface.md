# 068 - Smithers MCP and Tool Surface

Status: todo
Owner: unassigned
Type: implementation
Phase: smithers-native-correction
Depends on:

- `061-smithers-native-server-boundary.md`
- `064-smithers-native-approvals-inbox.md`

References:

- `apps/server/src/mcp/server.ts`
- `apps/server/src/mcp/tools.ts`
- `apps/server/src/tools/registry.ts`
- `apps/server/src/plugins/loader.ts`
- `https://smithers.sh/integrations/mcp-server`
- `https://smithers.sh/integrations/tools`
- `https://smithers.sh/concepts/openapi-tools`

## Goal

Stop maintaining a product-only hand-rolled MCP protocol server and expose a Smithers-native MCP surface that includes both workflow operations and Paperclip product tools.

## Scope

- Replace custom JSON-RPC framing in `mcp/server.ts` with Smithers' MCP server or a composition around Smithers semantic tools.
- Expose Smithers semantic tools:
  - `list_workflows`
  - `run_workflow`
  - `watch_run`
  - `get_run_events`
  - `list_pending_approvals`
  - `resolve_approval`
  - relevant run cancellation/revert tools
- Keep Paperclip product tools, but register them through Smithers `defineTool` metadata.
- Make product MCP approval tools call Smithers approval APIs for workflow-backed approvals.
- Consider generating agent-facing product API tools from an OpenAPI spec once route schemas exist, instead of hand-writing duplicate request/response glue.
- Preserve structured `{ ok, data, error }` envelopes for product tools.

## Out of Scope

- Removing all product-specific MCP tools.
- Designing new UI-facing APIs.

## Acceptance Criteria

- MCP clients can inspect and control Smithers runs without shelling out or using custom product-only endpoints.
- Product tools and Smithers semantic tools are available from the same MCP server entrypoint.
- Product approval tools resolve Smithers approvals when applicable.
- The custom protocol implementation is removed or reduced to a tiny adapter around a supported MCP server.

## Verification

- Test MCP `tools/list` includes Smithers semantic tools and product tools.
- Test MCP can start `paperclip.unified`, watch it, and fetch events.
- Test MCP can list and resolve a pending Smithers approval.
- Test product tool structured responses remain compatible.
