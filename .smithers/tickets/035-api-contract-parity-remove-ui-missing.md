# 035 - API Contract Parity and Removal of UI Missing Catch-All

Status: todo
Owner: api-parity
Type: remediation
Phase: review-remediation
Depends on:

- 032
- 034

References:

- `.smithers/reports/2026-04-11-paperclip-smithers-diff-report.md`
- `apps/server/src/api/compatibility-routes`
- `apps/server/src/api/compatibility-routes/ui-missing.ts`
- `paperclip/server/src`
- `paperclip/server/src/__tests__`
- `paperclip/packages/shared/src/api.ts`

## Original Paperclip Source Areas

- `paperclip/server/src`
- `paperclip/server/src/routes`
- `paperclip/server/src/services`
- `paperclip/packages/shared/src/api.ts`

## Parity Test Sources

- `paperclip/server/src/__tests__`
- `paperclip/tests`
- `paperclip/ui/src`

## Goal

Replace compatibility placeholders with real Paperclip API behavior. The broad `ui-missing.ts` route bundle may unblock copied UI screens during early development, but it cannot be part of a faithful reimplementation.

## Scope

- Inventory every route in `ui-missing.ts` and classify it as implemented, stubbed, incomplete, duplicate, or obsolete.
- For each route family, compare request shape, response shape, status codes, side effects, auth checks, activity events, and error payloads against original Paperclip.
- Move route behavior into domain-backed route modules that mirror Paperclip's contracts.
- Preserve public DTOs from `packages/shared` and original route tests.
- Remove fake stable responses that hide missing behavior.
- Remove generic fallback behavior that makes unsupported operations appear successful.
- Add explicit `501 Not Implemented` only for approved temporary gaps, each linked to a ticket and blocked from release.
- Delete `ui-missing.ts` once all route families are owned by real modules.

## Route Families to Cover

- Companies, members, branding, stats, import/export, and deletion.
- Agents, runtime config, instructions, permissions, skills, sessions, wakeups, and lifecycle.
- Goals, projects, project env, workspaces, runtime services, and work products.
- Issues, comments, documents, attachments, labels, relations, execution policy, checkout, release, interruption, feedback, and inbox.
- Approvals, routines, costs, budgets, activity, dashboard, assets, settings, metrics, webhooks, plugins, secrets, access, auth, and MCP-facing endpoints.

## Acceptance Criteria

- `apps/server/src/api/compatibility-routes/ui-missing.ts` is removed.
- Every original Paperclip API route used by the UI, CLI, MCP server, or tests has a real implementation or an approved deferral.
- API contract tests cover success, validation error, auth error, forbidden, not found, and idempotency cases where original Paperclip did.
- No copied UI screen depends on a fabricated placeholder response.

## Verification

- Port original server route tests from `paperclip/server/src/__tests__`.
- Add a route inventory test that fails when a catch-all compatibility route handles known Paperclip API paths.
- Run E2E onboarding, signoff-policy, and UI navigation flows against live data.
