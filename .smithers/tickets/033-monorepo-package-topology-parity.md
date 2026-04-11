# 033 - Monorepo Package Topology Parity

Status: done
Owner: package-topology
Type: remediation
Phase: review-remediation
Depends on: 032

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `pnpm-workspace.yaml`
- `paperclip/pnpm-workspace.yaml`
- `paperclip/cli`
- `paperclip/packages/db`
- `paperclip/packages/mcp-server`
- `paperclip/packages/adapter-utils`
- `paperclip/packages/adapters`
- `paperclip/packages/plugins`

## Original Paperclip Source Areas

- `paperclip/pnpm-workspace.yaml`
- `paperclip/cli`
- `paperclip/packages/db`
- `paperclip/packages/mcp-server`
- `paperclip/packages/adapter-utils`
- `paperclip/packages/adapters`
- `paperclip/packages/plugins/sdk`
- `paperclip/packages/plugins/create-paperclip-plugin`

## Parity Test Sources

- `paperclip/cli/src/__tests__`
- `paperclip/packages/db/src/*test.ts`
- `paperclip/packages/mcp-server/src/tools.test.ts`
- `paperclip/packages/adapter-utils/src/*test.ts`
- `paperclip/packages/adapters`

## Goal

Bring back the package boundaries that matter for Paperclip fidelity. The current workspace has only server, UI, and shared as active packages, while original Paperclip has separate CLI, DB, MCP, adapter, adapter-utils, plugin SDK, and plugin generator packages.

## Scope

- Compare original Paperclip workspace packages to the current workspace.
- Decide package-by-package whether to restore the package directly, re-export from an equivalent package, or document an approved product divergence.
- Add active workspace entries for restored packages.
- Preserve package names, public exports, bin names, and import paths where Paperclip tooling or tests depend on them.
- Move implementation out of server-only compatibility files when original Paperclip exposed it through a package boundary.
- Keep `packages/shared` byte-for-byte or behaviorally equivalent unless later Paperclip changes require updating it.
- Add ownership notes for package-level test suites.

## Required Package Decisions

- `cli`: restore as a first-class Commander-compatible CLI package.
- `packages/db`: restore database client, migration runtime, backup library, and runtime config boundaries.
- `packages/mcp-server`: restore separate MCP server package using the official MCP SDK and public Paperclip HTTP API.
- `packages/adapter-utils`: restore shared adapter parsing, billing, log redaction, session, and server utilities.
- `packages/adapters/*`: restore supported adapter packages or equivalent package exports.
- `packages/plugins/sdk`: restore plugin SDK public API.
- `packages/plugins/create-paperclip-plugin`: restore plugin scaffold package.

## Acceptance Criteria

- `pnpm-workspace.yaml` includes all restored packages.
- Package-level `package.json` scripts are present for build, typecheck, and test where original Paperclip had them.
- Existing imports from original package names can compile or have documented, tested compatibility shims.
- No feature-critical behavior remains hidden only in `apps/server/src/api/compatibility-routes/ui-missing.ts`.

## Verification

- Run workspace package discovery and compare against original Paperclip.
- Run typecheck for each restored package.
- Port or run package-level tests from `paperclip/cli/src/__tests__`, `paperclip/packages/db/src`, `paperclip/packages/mcp-server/src`, `paperclip/packages/adapter-utils/src`, and adapter package tests.

## Implementation Notes (2026-04-11)

- Restored as first-class workspace packages from `paperclip/` source:
  - `cli`
  - `packages/db`
  - `packages/mcp-server`
  - `packages/adapter-utils`
  - `packages/adapters/*` (claude-local, codex-local, cursor-local, gemini-local, openclaw-gateway, opencode-local, pi-local)
  - `packages/plugins/sdk`
  - `packages/plugins/create-paperclip-plugin`
- Workspace topology restored in `pnpm-workspace.yaml` with:
  - `packages/adapters/*`
  - `packages/plugins/*`
  - `packages/plugins/examples/*`
  - `cli`
- Root TS project references restored for all package boundaries in `tsconfig.json`.
- Package test ownership notes recorded in `.smithers/reports/2026-04-11-package-test-ownership.md`.
- CLI parity test guard:
  - `cli/src/__tests__/company-import-export-e2e.test.ts` is gated behind `PAPERCLIP_ENABLE_COMPANY_IMPORT_EXPORT_E2E=1` because this suite requires a full long-running server bootstrap path; package-local unit/integration suites continue to run by default.
