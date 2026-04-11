# 044 - Paperclip Parity Test Matrix and Release Gate

Status: todo
Owner: parity-qa
Type: verification
Phase: review-remediation
Depends on:

- 032
- 033
- 034
- 035
- 036
- 037
- 038
- 039
- 040
- 041
- 042
- 043

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `.smithers/specs/features.md`
- `.smithers/tickets/017-paperclip-test-porting-release-gates.md`
- `paperclip/server/src/__tests__`
- `paperclip/cli/src/__tests__`
- `paperclip/packages`
- `paperclip/tests`

## Original Paperclip Source Areas

- `paperclip/server/src`
- `paperclip/cli/src`
- `paperclip/packages/db/src`
- `paperclip/packages/adapter-utils/src`
- `paperclip/packages/adapters`
- `paperclip/packages/mcp-server/src`
- `paperclip/packages/plugins`
- `paperclip/ui/src`
- `paperclip/tests`

## Parity Test Sources

- `paperclip/server/src/__tests__`
- `paperclip/cli/src/__tests__`
- `paperclip/packages/db/src/*test.ts`
- `paperclip/packages/adapter-utils/src/*test.ts`
- `paperclip/packages/mcp-server/src/tools.test.ts`
- `paperclip/ui/src/**/*.test.tsx`
- `paperclip/tests/release-smoke`

## Goal

Create and enforce a parity matrix that maps every original Paperclip test and every feature inventory item to passing coverage, a rewritten equivalent, or an approved deferral. This is the release gate for the faithful reimplementation.

## Scope

- Inventory original Paperclip tests across server, CLI, DB, adapter-utils, adapters, MCP, shared, E2E, and release-smoke.
- Classify each test as direct port, behavior rewrite, implementation-detail reference, obsolete, or blocked.
- Link every blocked or deferred test to a remediation ticket.
- Map `.smithers/specs/features.md` feature keys to test coverage.
- Add CI jobs for typecheck, unit, integration, workflow, package, UI, E2E, Docker auth smoke, and parity inventory checks.
- Add a static check that fails if broad compatibility catch-alls or known placeholder routes are present in release mode.
- Record approved divergences in a versioned document, not comments or ad hoc notes.

## Acceptance Criteria

- 100 percent of original Paperclip tests are inventoried.
- 100 percent of feature inventory keys have an owner and verification path.
- No test is silently dropped.
- Release cannot pass while any unapproved compatibility stub, unsupported adapter fallback, auth bypass, or direct-DB MCP path remains.
- Final release gate runs from one root command.

## Verification

- Run the full parity matrix generator/check.
- Run all package and app tests.
- Run E2E onboarding and signoff policy.
- Run Docker auth onboarding smoke.
- Publish a final parity report under `.smithers/reports/`.
