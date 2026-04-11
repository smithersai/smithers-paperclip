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
Controlling rule: when Paperclip and Smithers-native simplifications diverge, release behavior must match Paperclip unless an explicit approved divergence is documented and tested.
Compile gate rule: ticket 032 must stay green before and during implementation of every remediation implementation ticket (033 through 043).
Precedence rule: this fidelity control rule remains authoritative even when later correction-batch tickets introduce Smithers-native implementation guidance.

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

61. `061-smithers-native-server-boundary.md`
62. `062-route-mutations-through-smithers.md`
63. `063-execution-decisions-smithers-source-of-truth.md`
64. `064-smithers-native-approvals-inbox.md`
65. `065-smithers-gateway-realtime-events.md`
66. `066-routines-single-smithers-cron-path.md`
67. `067-smithers-memory-rag-service.md`
68. `068-smithers-mcp-and-tool-surface.md`
69. `069-workflow-graph-hygiene-and-legacy-cleanup.md`
70. `070-smithers-cost-budget-aspects.md`
71. `071-smithers-native-plugin-runtime.md`

Correction batch principle: if behavior can be represented as a Smithers workflow, task, approval, signal, timer, cron row, event stream, memory operation, tool, sandbox, or MCP surface, that is the default implementation. Non-Smithers backend code is a transport adapter or compatibility projection until it can be removed.
This principle does not permit externally visible behavior changes that would break Paperclip parity rules from tickets 031 through 044.

## E2E Playwright Coverage Wave

Gap analysis of `features.md` against existing 21 Playwright browser test files (36 tests) identified 16 feature groups or sub-groups with no browser E2E coverage. Each ticket specifies the missing features, target spec file, and tests to write.

72. `072-e2e-auth-access-control.md` — AUTH_AND_ACCESS_CONTROL: login, invites, permissions, sessions
73. `073-e2e-instance-settings.md` — INSTANCE_SETTINGS: settings CRUD, feature flags, deployment config
74. `074-e2e-plugin-management.md` — PLUGIN_MANAGEMENT: install, config, enable/disable, health UI
75. `075-e2e-adapter-management.md` — ADAPTER_MANAGEMENT: listing, config, enable/disable, models
76. `076-e2e-feedback-system.md` — FEEDBACK_SYSTEM: traces, voting, sharing preferences
77. `077-e2e-company-skills.md` — COMPANY_SKILLS: registry, creation, deactivation, file listing
78. `078-e2e-assets-storage.md` — ASSETS_AND_STORAGE: upload, serving, logo, attachments
79. `079-e2e-realtime-live-updates.md` — REALTIME_AND_LIVE_UPDATES: WebSocket live UI updates
80. `080-e2e-org-chart.md` — ORG_CHART: SVG rendering, hierarchy, pan/zoom
81. `081-e2e-heartbeat-agent-runtime.md` — HEARTBEAT_AGENT_RUNTIME: runs, transcripts, cancellation
82. `082-e2e-issue-execution-relations.md` — ISSUE_MANAGEMENT advanced: execution policy, relations, sub-tasks
83. `083-e2e-company-portability.md` — COMPANY_AND_ORGANIZATION advanced: export/import, archival
84. `084-e2e-routine-advanced.md` — ROUTINES_AND_SCHEDULING advanced: cron, webhooks, variables, run history
85. `085-e2e-agent-advanced.md` — AGENT_MANAGEMENT advanced: instructions, memory, API keys, revisions
86. `086-e2e-ui-interaction-advanced.md` — UI_INTERACTION: command palette, shortcuts, kanban, themes
87. `087-e2e-documents-workproducts.md` — DOCUMENTS_AND_WORK_PRODUCTS: revisions, diffs, work products

## E2E Vitest API/CLI Coverage Wave

Second sweep found 14 user-facing surfaces with zero vitest e2e coverage. These are non-browser surfaces (CLI, adapters, MCP, middleware, etc.) that need vitest-based e2e tests in `apps/server/e2e/`.

88. `088-e2e-cli-commands.md` — CLI: 40+ commands across all domains (largest gap)
89. `089-e2e-worktree-system.md` — WORKTREE_SYSTEM: creation, seeding, merge, isolation
90. `090-e2e-builtin-adapters.md` — BUILTIN_ADAPTERS: 11 adapter runtimes
91. `091-e2e-builtin-skills.md` — BUILT_IN_SKILLS: 7 built-in skill registrations
92. `092-e2e-telemetry.md` — TELEMETRY: event tracking, consent management
93. `093-e2e-deployment-modes.md` — DEPLOYMENT: mode behaviors, hostname guard
94. `094-e2e-feedback-system-api.md` — FEEDBACK_SYSTEM: traces, voting, redaction, bundles
95. `095-e2e-plugin-execution.md` — PLUGIN_EXECUTION: jobs, tools, workers, webhooks
96. `096-e2e-plugin-host-services.md` — PLUGIN_HOST_SERVICES: RPC, event bus, lifecycle
97. `097-e2e-middleware-infrastructure.md` — MIDDLEWARE: Prometheus, guards, validation
98. `098-e2e-database-operations.md` — DATABASE_LAYER: backup/restore, migrations
99. `099-e2e-heartbeat-runtime-advanced.md` — HEARTBEAT_AGENT_RUNTIME: streaming, cancellation, summaries
100. `100-e2e-mcp-server-advanced.md` — MCP_SERVER: read/write tools, escape hatch, context
101. `101-e2e-llm-text-reflection.md` — LLM_TEXT_REFLECTION + GITHUB_INTEGRATION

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
