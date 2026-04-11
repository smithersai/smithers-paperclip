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

Implement Paperclip faithfully with Smithers where Smithers can preserve Paperclip behavior. The target is not a smaller compatibility clone; it is a Paperclip reimplementation with matching product contracts, operational behavior, package interfaces, and release gates.

Product behavior is defined by `prd.md`. Architecture is defined by `design.md`. The feature checklist is `features.md`. This ticket set breaks the implementation into ordered units that can be assigned independently once their dependencies are complete.

## Global Rules

- Copy and adapt `paperclip/ui` instead of rebuilding screens from scratch.
- Preserve Paperclip DTOs, route shapes, status codes, side effects, package exports, CLI commands, and operational semantics unless an approved divergence says otherwise.
- Port Paperclip infrastructure when it is part of observable behavior or a public/internal package contract, including adapter packages, DB package, MCP package, plugin SDK, CLI, auth, storage, and orchestration services.
- Use Smithers Gateway, workflows, agents, tools, memory, approvals, timers, and sandbox/worktree primitives only behind Paperclip-faithful APIs and tests.
- Do not treat broad compatibility fallbacks, generic runtime behavior, direct-DB MCP shortcuts, or placeholder stable responses as final product behavior.
- Keep domain services aligned with Paperclip invariants: redaction, scoping, auth checks, business rules, transactions, status transitions, and activity/audit side effects.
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

## Existing Tier 2 Tickets

18. `018-execution-policy-workflow.md`
19. `019-budget-enforcement-runtime.md`
20. `020-routine-cron-scheduling.md`
21. `021-agent-instructions-bundle.md`
22. `022-company-portability-import-export.md`
23. `023-realtime-websocket-events.md`
24. `024-plugin-system-core.md`
25. `025-workspace-provisioning.md`
26. `026-auth-modes-sessions.md`
27. `027-secrets-provider-abstraction.md`
28. `028-adapter-runtime-management.md`
29. `029-feedback-system.md`
30. `030-company-skills-registry.md`

## Review Remediation Wave

The April 11 diff review found that the current implementation is a compatibility clone rather than a faithful Paperclip reimplementation. Tickets 031 through 044 supersede any older ticket language that favored smaller Smithers replacements over Paperclip parity.

31. `031-paperclip-fidelity-remediation-program.md`
32. `032-typecheck-build-gate.md`
33. `033-monorepo-package-topology-parity.md`
34. `034-database-schema-migration-parity.md`
35. `035-api-contract-parity-remove-ui-missing.md`
36. `036-runtime-adapter-parity.md`
37. `037-orchestration-service-parity.md`
38. `038-plugin-sdk-host-parity.md`
39. `039-mcp-server-parity.md`
40. `040-auth-access-parity.md`
41. `041-cli-parity.md`
42. `042-storage-secrets-provider-parity.md`
43. `043-ui-workspace-parity.md`
44. `044-paperclip-parity-test-matrix.md`

## Smithers Native Correction Batch

The Smithers usage review found that the server currently mixes Smithers workflows with custom Hono mutations, custom realtime pub/sub, custom approval state, custom MCP protocol handling, custom routine scheduling, and custom memory persistence. These tickets supersede older remediation language wherever that language implies rebuilding Paperclip runtime infrastructure that Smithers already provides.

45. `045-smithers-native-server-boundary.md`
46. `046-route-mutations-through-smithers.md`
47. `047-execution-decisions-smithers-source-of-truth.md`
48. `048-smithers-native-approvals-inbox.md`
49. `049-smithers-gateway-realtime-events.md`
50. `050-routines-single-smithers-cron-path.md`
51. `051-smithers-memory-rag-service.md`
52. `052-smithers-mcp-and-tool-surface.md`
53. `053-workflow-graph-hygiene-and-legacy-cleanup.md`
54. `054-smithers-cost-budget-aspects.md`
55. `055-smithers-native-plugin-runtime.md`

Correction batch principle: if behavior can be represented as a Smithers workflow, task, approval, signal, timer, cron row, event stream, memory operation, tool, sandbox, or MCP surface, that is the default implementation. Non-Smithers backend code is a transport adapter or compatibility projection until it can be removed.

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
- Reused Paperclip black-box tests are passing, rewritten with equivalent behavioral assertions, or explicitly approved as product divergences.
- No broad compatibility catch-all, unsupported adapter fallback, auth bypass, direct-DB MCP shortcut, or placeholder success response remains in release mode.
