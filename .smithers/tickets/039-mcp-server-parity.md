# 039 - MCP Server Parity

Status: todo
Owner: mcp-platform
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 033
- 035
- 040

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/mcp`
- `paperclip/packages/mcp-server`
- `paperclip/packages/mcp-server/src/tools.test.ts`

## Original Paperclip Source Areas

- `paperclip/packages/mcp-server/src/index.ts`
- `paperclip/packages/mcp-server/src/stdio.ts`
- `paperclip/packages/mcp-server/src/client.ts`
- `paperclip/packages/mcp-server/src/tools.ts`
- `paperclip/packages/mcp-server/src/format.ts`

## Parity Test Sources

- `paperclip/packages/mcp-server/src/tools.test.ts`
- `paperclip/packages/mcp-server/vitest.config.ts`
- `paperclip/tests`

## Goal

Restore Paperclip's separate MCP server package using the official MCP SDK and Paperclip's public HTTP API. The MCP surface should behave like an external client, not like privileged direct database code.

## Scope

- Recreate `packages/mcp-server` as an active workspace package.
- Use the official MCP SDK transport and stdio behavior from original Paperclip.
- Use Paperclip HTTP API client calls for all product operations.
- Restore MCP config loading, auth handling, board URL handling, formatting helpers, and errors.
- Restore tools for listing companies, agents, projects, issues, routines, approvals, and starting safe long-running operations.
- Ensure MCP tools respect the same auth, company scoping, permissions, validation, and rate limits as the UI and CLI.
- Keep any Smithers-native MCP integration as optional internal wiring, not the canonical Paperclip MCP package.

## Acceptance Criteria

- `packages/mcp-server` builds and exposes the expected bin/entrypoint.
- Original MCP tool tests pass or are ported with equivalent assertions.
- MCP operations can run against a live Paperclip server using only public API routes.
- Direct database access is removed from the canonical MCP path.

## Verification

- Port and run `paperclip/packages/mcp-server/src/tools.test.ts`.
- Add a stdio smoke test that starts the MCP server and calls a read-only tool.
- Run MCP auth failure, company scope failure, and happy path tests.
