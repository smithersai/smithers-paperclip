# 100 - E2E Vitest: MCP Server Advanced

Status: todo
Owner: unassigned
Type: testing
Phase: e2e-coverage
Depends on: 015, 039
References:

- `.smithers/specs/features.md` — MCP_SERVER group

## Goal

Add vitest e2e tests for MCP server features beyond basic tool listing/calling: read tools, write tools, API escape hatch, and context provisioning.

## Gap Analysis

mcp-tools.test.ts covers basic MCP client init and tool calling. Missing coverage for the full MCP tool surface and advanced features.

## Test File

`apps/server/e2e/mcp-server-advanced.test.ts`

## Features to Cover

- MCP_READ_TOOLS — all read-only MCP tools (list issues, get agent, etc.)
- MCP_WRITE_TOOLS — all write MCP tools (create issue, update status, etc.)
- MCP_STDIO_MODE — MCP over stdio transport
- MCP_API_REQUEST_ESCAPE_HATCH — raw API request via MCP
- MCP_CONTEXT_PROVISIONING — provide context to MCP clients

## Tests to Write

1. **Read tools** — call each read tool, verify correct data returned
2. **Write tools** — call each write tool, verify mutations applied
3. **API escape hatch** — use escape hatch to make raw API request
4. **Context provisioning** — verify MCP provides expected context
5. **Tool error handling** — call tool with invalid params, verify error response

## Verification

All tests pass in `npx vitest run --config apps/server/vitest.e2e.config.ts apps/server/e2e/mcp-server-advanced.test.ts`.
