# Ticket Index

Status: todo
Owner: unassigned
Type: index
References:

- `.smithers/specs/prd.md`
- `.smithers/specs/design.md`
- `.smithers/specs/plan.md`
- `.smithers/specs/features.md`
- `.smithers/specs/smithers.md`

## Purpose

Implement the Paperclip clone end to end by copying the reusable Paperclip UI and replacing most custom Paperclip server/package infrastructure with Smithers.

Product behavior is defined by `prd.md`. Architecture is defined by `design.md`. The feature checklist is `features.md`. This ticket set breaks the implementation into ordered units that can be assigned independently once their dependencies are complete.

## Global Rules

- Copy and adapt `paperclip/ui` instead of rebuilding screens from scratch.
- Preserve Paperclip-compatible DTOs and route shapes where that reduces UI churn.
- Do not port Paperclip's heartbeat loop, adapter packages, approval engine, execution orchestration, realtime server, cost engine, cron scheduler, plugin worker sandbox, database migration framework, Express route stack, or MCP server unless a required behavior has no Smithers equivalent.
- Define product data as Zod schemas registered with `createSmithers()`.
- Use Smithers Gateway for REST compatibility, WebSocket/SSE, workflows, cron, approvals, events, and MCP.
- Use Smithers built-in agents and thin runtime mapping instead of Paperclip adapter architecture.
- Keep domain services thin and limited to product invariants, compatibility projections, redaction, scoping, auth checks, and business rules.
- Every company-scoped mutation must enforce company boundaries.
- Every long-running operation must have visible status, logs, cancellation/failure state, and idempotency.

## Ticket Order

1. `001-foundation-ui-smithers-scaffold.md`
2. `002-product-schemas-compatibility-dtos.md`
3. `003-thin-domain-services-invariants.md`
4. `004-auth-access-local-authenticated.md`
5. `005-compatibility-api-core-crud.md`
6. `006-copy-paperclip-ui-live-data.md`
7. `007-smithers-workflow-foundation.md`
8. `008-smithers-agent-runtime-mapping.md`
9. `009-heartbeat-runtime-completion.md`
10. `010-costs-budgets-approvals.md`
11. `011-routines-gateway-cron.md`
12. `012-workspaces-work-products.md`
13. `013-realtime-inbox-feedback-dashboard.md`
14. `014-plugins-tools-sandbox-skills.md`
15. `015-portability-cli-worktrees-mcp.md`
16. `016-deployment-release-hardening.md`
17. `017-paperclip-test-porting-release-gates.md`

## Milestone 1

Milestone 1 is complete after tickets 001 through 009:

- Local trusted mode starts.
- Copied Paperclip UI loads.
- Company, goal, project, agent, issue, comments, dashboard, and activity work from live data.
- Smithers Gateway runs.
- Fake Smithers agent and at least one real runtime mapping can run.
- Heartbeat runs stream transcript and update issue/activity/dashboard state.
- Atomic checkout is enforced.

## Final Release Gate

Final release is complete only after all tickets pass their verification and ticket 017 confirms:

- Typecheck passes.
- Unit tests pass.
- Integration tests pass.
- E2E tests pass.
- Build passes.
- Docker smoke passes if Docker is in scope.
- Reused Paperclip black-box tests are either passing or explicitly documented as intentionally changed product behavior.
