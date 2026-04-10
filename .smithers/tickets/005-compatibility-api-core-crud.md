# 005 - Compatibility API Surface: Core CRUD

Status: todo
Owner: unassigned
Type: implementation
Phase: 4
Depends on:

- `003-thin-domain-services-invariants.md`
- `004-auth-access-local-authenticated.md`

References:

- `.smithers/specs/plan.md` section 7
- `.smithers/specs/design.md` section 22
- `.smithers/specs/prd.md` section 28

## Goal

Expose enough Paperclip-compatible API behavior for the copied UI to drive onboarding and the first company loop.

## Scope

- Implement health/status compatibility endpoints.
- Implement company routes: list, get, create, update, branding, archive, delete if enabled, stats.
- Implement goal routes.
- Implement project routes with workspace metadata.
- Implement agent routes: list, detail, create, update, pause, resume, terminate, delete, keys, permissions, config revisions, runtime settings.
- Implement issue routes: list, detail, create, update, delete, checkout, release, labels.
- Implement comment routes.
- Implement document routes.
- Implement asset/attachment routes.
- Implement activity and dashboard routes backed by projections.
- Implement instance settings routes.
- Implement validation schemas and a consistent error response shape.

## Out of Scope

- Real heartbeat execution.
- Full costs/approvals/routines/workspaces/plugins.
- Standalone Express route stack.

## Implementation Notes

- Prefer Paperclip-compatible request/response DTOs over frontend rewrites.
- Route handlers should live in Smithers Gateway/startServer compatibility support.
- Mutations call domain services.
- Reads enforce company access.
- Errors must distinguish validation, unauthorized, forbidden, not found, conflict, unprocessable, and server errors.

## Acceptance Criteria

- API can drive a complete manual company setup.
- Copied UI can read companies, agents, projects, goals, issues, comments, dashboard summaries, activity, and settings from live data.
- All route mutations go through domain services.
- All route reads enforce actor/company scope.
- Raw secrets are never returned.

## Verification

- Route integration tests for each family.
- API contract tests for validation failures.
- Cross-company route guard tests.
- Port reusable route tests listed in `.smithers/specs/plan.md` section 20.2 where covered by this ticket.
