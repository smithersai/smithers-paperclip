# Paperclip Clone Implementation Plan

Date: 2026-04-10
Status: End-to-end implementation plan
Inputs:

- `.smithers/specs/prd.md`
- `.smithers/specs/design.md`
- `.smithers/specs/features.md`
- `.smithers/specs/smithers.md`

## 1. Delivery Strategy

Build the clone by copying the Paperclip UI and replacing the custom backend/package infrastructure with Smithers. The product should reach compatibility through vertical slices, but the default move is reuse UI and delete server/package machinery that Smithers already provides.

The first working loop is:

1. A company exists.
2. An agent exists.
3. An issue exists.
4. A Smithers heartbeat run executes work.
5. The board can see the run, output, cost, and activity.

Do not start with plugins, marketplace-like surfaces, or advanced workspace cleanup. Those depend on the core loop being stable.

Do not rebuild these Paperclip areas unless a required behavior has no Smithers equivalent:

- Heartbeat loop and poller.
- Agent adapters and adapter utilities.
- Approval persistence and blocking gates.
- Execution policy orchestration.
- Run persistence/resume/session tracking.
- WebSocket/live-events server.
- Cost/token accounting engine.
- Cron/routine scheduler.
- Plugin worker sandbox.
- Activity-log event store.
- Database schema/migration framework.
- Express route stack.
- MCP server.

The implementation order is:

1. Foundation.
2. Copy Paperclip UI and preserve DTO contracts.
3. Domain model and thin services.
4. Auth and access.
5. Company onboarding.
6. Agents and Smithers runtime mapping.
7. Issues, comments, goals, and projects.
8. Smithers heartbeat runtime.
9. Smithers costs, budgets, and approvals.
10. Routines and scheduling.
11. Workspaces and work products.
12. UI compatibility and realtime completion.
13. Plugins, tools, sandboxing, and MCP.
14. Import/export, CLI, deployment, and hardening.

## 2. Working Rules

- Treat `.smithers/specs/features.md` as the feature coverage checklist.
- Treat `.smithers/specs/prd.md` as product behavior authority.
- Treat `.smithers/specs/design.md` as architecture authority.
- Every mutation must go through a domain service.
- Every domain service must enforce company scoping.
- Every workflow side effect must be idempotent or explicitly non-retried.
- Every long-running operation must have visible status, logs, and failure state.
- Tests should land in the same phase as the behavior they verify.
- Copy Paperclip UI first; only rebuild UI where copied code is tightly coupled to eliminated internals.
- Preserve Paperclip-compatible DTOs and route shapes when that is cheaper than changing copied UI.
- Treat product activity, run, approval, and cost rows as compatibility projections unless they represent business state Smithers cannot own.

## 3. Phase 0 - Scaffold and Decisions

Goal: create a runnable skeleton that can host the copied UI, Smithers Gateway, product schemas, compatibility routes, and local instance storage.

Tasks:

- Create application package structure.
- Copy `paperclip/ui` as the initial UI package and keep its test setup where practical.
- Add TypeScript, Bun, React/Vite, test runner, linter/formatter, and build scripts around the copied UI.
- Add Smithers dependency and base config.
- Add `createSmithers()` bootstrap and product Zod schema registration.
- Decide the first database backend:
  - recommended: single local persistent SQLite file managed by Smithers.
  - keep product schema definitions isolated so Postgres or another Smithers-supported backend can be added later.
- Add local instance directory resolution.
- Add config loader for deployment mode, exposure, storage, secrets, host/port, and telemetry.
- Add health endpoint with static liveness response.
- Add empty Gateway registration and startup/shutdown lifecycle.
- Add minimal compatibility route stubs needed for copied UI boot.

Acceptance:

- `dev` starts API, UI, database, and Gateway.
- `health` returns ok.
- Copied UI loads against compatibility stubs.
- Smithers initializes its internal and product tables on an empty instance.
- Tests can run in CI/local.

Verification:

- Unit test config parsing.
- Unit test instance path resolution.
- Integration test Smithers bootstrap/table creation.
- Smoke test API/UI startup.

## 4. Phase 1 - Product Schemas and Compatibility DTOs

Goal: create the product data model before business workflows, using Smithers-managed typed tables instead of porting Paperclip's database package.

Tasks:

- Define Zod schemas for instance settings, users/sessions abstraction, roles, board API keys, and CLI auth challenges.
- Define Zod schemas for company access: memberships, permission grants, invites, and join requests.
- Define Zod schemas for companies, logos, branding, and portability metadata.
- Define Zod schemas for agents, runtime settings, API keys, config revisions, task sessions, and wakeup requests.
- Define Zod schemas for goals, projects, project goals, project workspaces, runtime services, and workspace metadata.
- Define Zod schemas for issues, labels, relations, comments, read states, inbox archives, documents, revisions, attachments, work products, and execution decisions.
- Define compatibility projection schemas for UI-facing runs, run summaries, approval summaries, cost summaries, activity feed entries, plugin status, and budget incidents.
- Define Zod schemas for routines, triggers, routine runs, assets, secrets, skills, plugins, feedback, and finance events.
- Register schemas with `createSmithers()`.
- Add indexes or query helpers for company-scoped queries, issue filters, run lists, cost windows, budget policies, and activity feeds.
- Define Paperclip-compatible DTO serializers for copied UI clients.

Acceptance:

- Schema represents all feature groups in `.smithers/specs/features.md`.
- Every company-scoped table has `companyId` unless explicitly instance-scoped.
- Smithers initializes product tables from Zod schemas.
- DTO snapshots match the copied UI's expected shapes for core entities.

Verification:

- Schema unit test for table coverage.
- Smithers bootstrap/table creation test.
- Foreign key and unique constraint tests for critical invariants.
- DTO compatibility snapshot tests for companies, agents, projects, goals, issues, comments, runs, approvals, and dashboard summaries.

## 5. Phase 2 - Thin Domain Services and Invariants

Goal: centralize product-specific behavior before exposing compatibility routes or workflows. Keep these services thin; Smithers owns orchestration, retries, approvals, events, budgets, cron, runtime execution, and durability.

Tasks:

- Implement `companyService`.
- Implement `agentService`.
- Implement `goalService`.
- Implement `projectService`.
- Implement `issueService`.
- Implement `documentService`.
- Implement `assetService`.
- Implement `approvalService`.
- Implement `costService`.
- Implement `budgetService`.
- Implement `routineService`.
- Implement `secretService`.
- Implement `activityService`.
- Implement `instanceSettingsService`.
- Implement `pluginRegistryService` data-only subset.
- Implement shared redaction utilities.
- Implement Smithers event/progress projection helpers for UI-facing activity, runs, costs, approvals, and dashboard data.
- Implement actor-independent invariant checks:
  - company boundary ownership.
  - agent reporting cycle prevention.
  - agent shortname uniqueness.
  - terminated/pending approval restrictions.
  - single assignee issues.
  - in-progress requires assignee.
  - checkout conflict behavior.
  - blocking relation cycle prevention.
  - goal fallback.
  - secret redaction.
  - budget incident idempotency.

Acceptance:

- Services can create a company, CEO, project, goal, issue, comment, routine, and compatibility projections.
- Concurrent checkout produces exactly one winner.
- Services delegate durable execution, approval waits, cost events, scheduling, and run events to Smithers.
- Services emit compatibility activity projections for mutating actions that need UI/audit display.

Verification:

- Unit tests for each invariant.
- Transactional concurrency test for checkout.
- Redaction snapshot tests.

## 6. Phase 3 - Auth and Access

Goal: support board, agent, and system actors with company scoping.

Tasks:

- Implement actor model: none, board, agent, plugin, system.
- Implement local trusted board actor.
- Implement authenticated mode session adapter.
- Implement board API keys.
- Implement agent API keys with hashed storage.
- Implement local agent JWT creation/verification for Smithers agent subprocesses or tools that call back into product APIs.
- Implement company memberships and permission grants.
- Implement invites and join requests.
- Implement board claim/bootstrap flow.
- Implement CLI auth challenge flow.
- Implement trusted-origin board mutation guard.
- Implement private-hostname guard.
- Implement authorization helpers for routes and services.

Acceptance:

- Local trusted mode works without login.
- Authenticated mode blocks unauthenticated board access.
- Board session can access allowed companies.
- Agent key can access only its company and cannot mutate board-only resources.
- Private exposure rejects unknown hostnames.

Verification:

- Auth middleware tests.
- Board key tests.
- Agent key/JWT tests.
- Cross-company denial tests.
- Invite/join request tests.

## 7. Phase 4 - Compatibility API Surface: Core CRUD

Goal: expose enough Paperclip-compatible API behavior for the copied UI to drive onboarding and the first company loop, using Smithers Gateway/startServer route support plus thin domain services.

Tasks:

- Add health/status routes.
- Add companies routes: list, get, create, update, branding, archive, delete if enabled, stats.
- Add goals routes.
- Add projects routes with workspaces.
- Add agents routes: list, detail, create, update, pause, resume, terminate, delete, keys, permissions, config revisions.
- Add issue routes: list, detail, create, update, delete, checkout, release, labels.
- Add comments routes.
- Add documents routes.
- Add assets/attachments routes.
- Add activity and dashboard routes.
- Add instance settings routes.
- Add validation schemas and consistent error response shape.
- Prefer Paperclip-compatible response DTOs over frontend rewrites.

Acceptance:

- API can drive a complete manual company setup.
- All route mutations call domain services.
- All route reads enforce company access.
- Route implementation runs in Smithers Gateway/startServer, not a port of Paperclip's Express stack.
- Error semantics distinguish validation, unauthorized, forbidden, not found, conflict, unprocessable, and server errors.

Verification:

- Route integration tests for each family.
- API contract tests for validation failures.
- Cross-company route guard tests.

## 8. Phase 5 - Copy Paperclip Board UI with Live Data

Goal: make the core product visible by copying Paperclip UI code and adapting its data clients to the Smithers-backed compatibility API.

Tasks:

- Copy Paperclip layout, company rail/switcher, sidebar, mobile nav, breadcrumbs, and route tree.
- Copy onboarding wizard and adapt API clients.
- Copy dashboard and bind to compatibility dashboard DTOs.
- Copy companies page and company settings.
- Copy agents list/detail/new and adapt runtime configuration fields to Smithers agent settings.
- Copy org chart page.
- Copy goals list/detail.
- Copy projects list/detail/workspaces.
- Copy issues list/detail.
- Copy comments thread.
- Copy documents section.
- Copy attachments section.
- Copy activity page and bind to Smithers event projections.
- Copy inbox base views.
- Copy instance settings general/experimental pages.
- Keep shared UI error/toast handling unless it is tightly coupled to removed server internals.

Acceptance:

- Empty instance routes to onboarding.
- User can create a company and agent from UI.
- User can create and edit an issue from UI.
- Dashboard counts reflect API data.
- UI does not silently swallow API errors.
- Copied Paperclip UI tests pass or are marked with explicit compatibility gaps.

Verification:

- Component tests for key forms.
- E2E test empty onboarding.
- E2E test create company/agent/issue/comment.

## 9. Phase 6 - Smithers Workflow Foundation

Goal: register workflows and run a fake heartbeat end to end.

Tasks:

- Add shared Smithers registry and workflow schemas.
- Add Gateway startup and workflow registration.
- Add workflow run service wrapper.
- Add compatibility translator from Smithers events/progress to copied UI live event shapes.
- Add run finalizer utilities.
- Add idempotency helpers for workflow tasks.
- Add fake/test Smithers agent.
- Implement `agent.heartbeat` with fake Smithers agent.
- Implement `agent.wakeup-drain`.
- Add heartbeat run summary projections and event streaming.
- Add run transcript compatibility API.
- Add active run compatibility API.
- Add run cancellation compatibility API.

Acceptance:

- Manual wakeup starts a Smithers run.
- Fake Smithers agent produces output.
- Heartbeat run row moves queued -> running -> succeeded.
- Run events appear in API/UI.
- Re-running/resuming does not duplicate finished tasks.

Verification:

- Workflow render-frame tests.
- Workflow run test with fake Smithers agent.
- Resume-after-crash test.
- UI run transcript smoke test.

## 10. Phase 7 - Smithers Agents and Runtime Mapping

Goal: execute real agents through Smithers built-in agents and a thin Paperclip-compatible runtime settings mapper.

Tasks:

- Implement Smithers agent factory.
- Map Paperclip runtime enum values and UI config fields to Smithers agents.
- Wire `ClaudeCodeAgent`, `CodexAgent`, `GeminiAgent`, and other Smithers built-ins available in the installed Smithers version.
- Add thin process/http compatibility wrappers only if needed for black-box tests or development fixtures.
- Implement runtime model listing/detection through Smithers capabilities.
- Implement runtime diagnostics.
- Implement runtime config schemas and UI field compatibility.
- Implement session state persistence.
- Implement task sessions.
- Implement session reset.
- Implement instruction bundle loading/editing.
- Implement default agent instructions.
- Implement skills list/sync preferences where Smithers runtimes expose the needed metadata.
- Map Smithers usage/quota events into product quota-window projections where supported.

Acceptance:

- At least one local LLM CLI runtime can run if installed.
- Session state updates after a run.
- Runtime environment failures are clear and non-fatal to Gateway.
- No Paperclip adapter package or adapter-utils layer is ported as a dependency.

Verification:

- Runtime mapping unit tests.
- Smithers agent integration tests with fake binaries/endpoints where needed.
- Manual smoke with a real local CLI where available.

## 11. Phase 8 - Heartbeat Runtime Completion

Goal: match the Paperclip execution loop.

Tasks:

- Complete heartbeat preflight:
  - agent status.
  - budget block.
  - wake policy.
  - per-agent concurrency.
  - issue/project context.
- Implement issue-specific execution locks.
- Implement agent-driven issue checkout API usable from runtime.
- Implement context assembly: company, goal, project, issue, ancestors, comments, workspaces, budget, tools.
- Implement secret/runtime env resolution.
- Implement log storage and excerpts.
- Implement Smithers usage/progress/result projection persistence.
- Implement run summary comment generation.
- Implement work product creation from run result.
- Implement agent status transitions during run.
- Implement cancellation and orphan recovery.
- Implement Smithers retry/cancellation policy for supported runtimes.
- Implement run transcript UI.
- Implement live run widget.

Acceptance:

- Assignment wakeup causes agent to run.
- Agent can checkout, comment, update issue, and finish.
- Logs stream live.
- Failures are visible.
- Cancellation updates run and agent state.
- Stale locks do not permanently block issues.

Verification:

- End-to-end fake Smithers agent issue execution.
- Concurrent checkout and run lock tests.
- Cancellation tests.
- Orphan recovery tests.
- UI transcript tests.

## 12. Phase 9 - Costs, Finance, Budgets, and Approvals

Goal: add governance controls using Smithers `<Aspects>`, token/cost events, and approval primitives.

Tasks:

- Map Smithers `TokenUsageReported` and cost events to UI-facing cost projections.
- Configure Smithers `<Aspects>` for per-agent, per-project, and per-company budget guards.
- Implement cost event compatibility APIs.
- Implement finance event APIs.
- Implement cost aggregation endpoints.
- Implement budget policy CRUD.
- Implement budget overview.
- Implement budget incident detection.
- Implement hard-stop pause/cancel enforcement.
- Implement budget incident resolution.
- Implement approval compatibility routes and copied UI bindings.
- Implement approval comments.
- Implement approval revision request/resubmit.
- Implement hire-agent approval flow.
- Implement budget override approval flow.
- Implement Smithers `<Approval>`, `<ApprovalGate>`, and `<HumanTask>` usage for workflow-blocking approvals.
- Add dashboard budget/approval cards.

Acceptance:

- Cost event updates spend.
- Hard budget stop pauses affected scope and blocks new heartbeat.
- Board can raise budget and resume.
- Board can approve/reject hire request.
- Workflow-blocking approval resumes a waiting Smithers run.
- No Paperclip approval persistence/orchestration subsystem is ported.

Verification:

- Budget unit tests.
- Cost aggregation integration tests.
- Hard-stop e2e.
- Approval bridge workflow test.
- Approval UI e2e.

## 13. Phase 10 - Routines and Scheduling

Goal: support scheduled/API/webhook automation.

Tasks:

- Implement routine CRUD.
- Implement routine variables and interpolation.
- Implement schedule trigger creation/update/delete.
- Implement webhook trigger creation/update/delete.
- Implement trigger secret rotation.
- Implement manual/API run.
- Implement public webhook fire route with signing modes.
- Implement `routine.dispatch` workflow.
- Register schedule triggers with Gateway cron.
- Implement schedule reconciliation for edited/disabled routines and missed catch-up windows.
- Implement concurrency policies.
- Implement catch-up policies.
- Implement routine run history.
- Implement routine UI.

Acceptance:

- Manual routine run creates issue.
- Schedule trigger fires and creates issue.
- Webhook trigger validates signature and creates issue.
- Coalesce/skip/enqueue policies behave correctly.
- Routine run history links to issues.
- No Paperclip cron loop is ported.

Verification:

- Routine service tests.
- Webhook signature tests.
- Gateway cron registration/reconciliation tests.
- UI routine e2e.

## 14. Phase 11 - Execution Workspaces and Work Products

Goal: make agent outputs and isolated environments first-class.

Tasks:

- Implement execution workspace records and APIs.
- Implement project workspace runtime service controls.
- Implement workspace policy parsing/gating.
- Implement `workspace.realize` workflow.
- Implement git worktree provisioning.
- Implement managed checkout provisioning.
- Implement runtime service start/stop/reuse.
- Implement workspace operation queue and logs.
- Implement issue workspace inheritance.
- Implement workspace close readiness.
- Implement workspace cleanup and artifact cleanup.
- Implement work product CRUD.
- Implement issue workspace/work product UI.
- Implement project workspace and execution workspace pages.

Acceptance:

- Project can define a primary workspace.
- Issue can run in shared or isolated workspace.
- Runtime service can start and expose URL.
- Work products show preview/branch/PR/artifact/document outputs.
- Unsafe workspace close is blocked with clear reasons.

Verification:

- Workspace policy unit tests.
- Git worktree integration tests.
- Runtime service lifecycle tests.
- Workspace close readiness tests.
- UI e2e for workspace and work product.

## 15. Phase 12 - Realtime, Inbox, Feedback, and Analytics

Goal: complete operator visibility.

Tasks:

- Use Gateway WebSocket/SSE live event streaming.
- Implement company-scoped subscriptions.
- Implement live issue updates.
- Implement live transcript streaming.
- Implement sidebar badges.
- Implement inbox dismissals and badge counts.
- Implement unread/read/archive behavior.
- Implement activity aggregation/analytics.
- Implement dashboard charts.
- Implement feedback votes.
- Implement feedback traces.
- Implement feedback redaction and bundle creation.
- Implement feedback export workflow.
- Implement telemetry consent/config.

Acceptance:

- UI updates active run status without refresh.
- Inbox counts are correct.
- Read/unread/archive are user-specific.
- Feedback traces can be captured and redacted.
- Dashboard charts reflect live data.

Verification:

- Live updates provider tests.
- Inbox service tests.
- Feedback redaction tests.
- Gateway WebSocket/SSE integration test.
- Dashboard aggregation tests.

## 16. Phase 13 - Plugins, Tools, Sandbox, and Company Skills

Goal: add extensibility after core governance is stable.

Tasks:

- Implement plugin manifest validation.
- Implement plugin install from npm/local.
- Implement plugin status lifecycle.
- Implement plugin config CRUD.
- Implement Smithers `defineTool()` registration for plugin tools.
- Implement Smithers `<Sandbox>` execution for plugin work that needs isolation.
- Implement plugin host service handlers for product data access.
- Implement plugin capability enforcement.
- Implement plugin event/log projections from Smithers tool and sandbox events.
- Implement plugin job scheduling and `plugin.job` workflow.
- Implement plugin webhook delivery and `plugin.webhook` workflow.
- Implement plugin tool registry and dispatch.
- Implement plugin UI slots and launchers.
- Implement plugin manager/settings UI.
- Implement company skills CRUD.
- Implement skill JSON schema, HTTP endpoint config, invocation tracking, versioning, deactivation.
- Implement built-in skills registry endpoints.

Acceptance:

- Operator can install, configure, disable, enable, and uninstall a plugin.
- Plugin job runs and logs are visible.
- Plugin webhook delivery is recorded.
- Plugin-contributed UI slot renders or fails in an isolated error boundary.
- Company skill can be created and invoked with parameter validation.
- No Paperclip plugin worker manager is ported unless a documented compatibility plugin requires it.

Verification:

- Plugin manifest/capability tests.
- Plugin tool/sandbox failure test.
- Plugin job workflow test.
- Plugin UI smoke test.
- Company skill invocation tests.

## 17. Phase 14 - Company Portability, CLI, Worktrees, MCP

Goal: finish operational workflows and external interfaces.

Tasks:

- Implement company export workflow.
- Implement company import preview workflow.
- Implement company import apply workflow.
- Implement markdown package parser/writer.
- Implement `.paperclip.yaml` fidelity map.
- Implement collision strategies.
- Implement secret/path redaction.
- Implement import of recurring tasks as routines.
- Implement CLI onboard wizard.
- Implement CLI doctor/repair.
- Implement CLI env export/configure.
- Implement CLI DB backup.
- Implement CLI allowed hostname management.
- Implement CLI heartbeat/run routine commands.
- Implement worktree init/reseed/env.
- Implement worktree isolated instance creation and seed modes.
- Implement worktree UI branding.
- Register product MCP tools through Smithers MCP support.

Acceptance:

- Export/import round trip preserves selected company state without secrets.
- CLI can bootstrap and run local instance.
- Worktree instance is isolated from default instance.
- MCP can list companies/issues and start safe long-running operations.
- No Paperclip MCP server package is ported.

Verification:

- Import/export golden package tests.
- CLI smoke tests.
- Worktree isolation tests.
- MCP tool tests.

## 18. Phase 15 - Deployment, Health, Database, and Release Hardening

Goal: make the product shippable.

Tasks:

- Complete Docker build.
- Complete local persistent instance defaults.
- Complete external database mode if included in first release.
- Complete storage provider configuration.
- Complete secrets provider configuration.
- Complete Smithers schema evolution and auto-apply policy.
- Complete database backup/restore.
- Complete health dependency checks.
- Complete logging configuration and redaction.
- Add rate limiting for auth/key routes.
- Add deployment mode/exposure config.
- Add allowed hostname management.
- Add environment variable export.
- Add release smoke tests.
- Add operational docs.

Acceptance:

- Local run works from clean machine.
- Docker run persists data.
- Authenticated private and public modes work.
- Health endpoint reports dependency status.
- Backup and restore work for a demo instance.
- Release smoke passes.

Verification:

- Docker smoke.
- Authenticated deployment e2e.
- Backup/restore test.
- Smithers schema compatibility test.
- Full test suite.

## 19. Cross-Phase Test Matrix

Keep these tests green after the phase where they are introduced:

- Company boundary tests.
- Board auth tests.
- Agent auth tests.
- Checkout race test.
- Issue mention wakeup test.
- Heartbeat resume test.
- Run cancellation test.
- Budget hard-stop test.
- Approval bridge test.
- Routine webhook test.
- Workspace close-readiness test.
- Plugin tool/sandbox failure test.
- Import/export round trip test.
- Secret redaction tests.
- Realtime event subscription test.
- Empty onboarding e2e.

## 20. Reusable Paperclip Black-Box Tests

Paperclip has useful tests under `paperclip/tests`, `paperclip/server/src/__tests__`, and `paperclip/ui/src`. We should not copy tests that assert private functions, exact internal module layout, or implementation-specific command construction. We should reuse tests that assert user-visible UI behavior, HTTP/API contracts, durable product state, security boundaries, and end-to-end workflows.

Because the clone should copy Paperclip UI code, UI behavior tests are stronger reuse candidates than most server/package tests. Server tests should usually be ported as black-box API or workflow-contract tests against the Smithers-backed compatibility layer.

### 20.1 Reuse Directly as E2E Tests

These are already black-box Playwright tests and should be ported early, with selector/API adjustments only where the clone intentionally changes copy or route shape.

| Source | Reusable cases | Phase |
|---|---|---|
| `paperclip/tests/e2e/onboarding.spec.ts` | Complete local trusted onboarding wizard; creates company, CEO, starter issue, instruction bundle; optional LLM status assertion | Phase 5, extend in Phase 8 |
| `paperclip/tests/e2e/signoff-policy.spec.ts` | Execution policy happy path, changes requested, comment required, non-participant cannot advance, review-only policy completes | Phase 9 |
| `paperclip/tests/release-smoke/docker-auth-onboarding.spec.ts` | Authenticated login, onboarding, first CEO assignment wake/run in Docker-style deployment | Phase 15 |

### 20.2 Reuse as API Contract Tests

These route-level tests exercise externally observable HTTP behavior. Port them as API contract tests against the clone routes, even if the internal services and Smithers workflows differ.

| Source | Reusable behavior |
|---|---|
| `health.test.ts` | Health returns ok, database probe success, database probe failure returns unhealthy status |
| `activity-routes.test.ts` | Issue identifiers resolve for run lookups; company access is required for creating/listing activity |
| `companies-route-path-guard.test.ts` | Malformed/missing company ID issue route returns a clear error |
| `company-branding-route.test.ts` | CEO and board branding permissions; non-branding fields rejected |
| `company-portability-routes.test.ts` | CEO-safe export preview; board-only global import preview; instance-admin checks; replace strategy rejected for CEO-safe import |
| `company-skills-routes.test.ts` | Board skill mutations; public GitHub skill references; agents need management permission; deleting in-use skills is blocked |
| `agent-adapter-validation-routes.test.ts` | Dynamic external runtime types can create agents; unknown runtime types rejected |
| `agent-instructions-routes.test.ts` | Instruction bundle metadata, file writes, runtime switch preservation, config patch merge/replace behavior |
| `agent-permissions-routes.test.ts` | Default task assignment grant, timer heartbeat disabled by default, agent detail access state, inbox mine route, cross-company run cancellation rejected |
| `agent-skills-routes.test.ts` | Skill list/sync behavior, canonical desired skills, managed instruction materialization, hire approval payload skills |
| `approval-routes-idempotency.test.ts` | Repeated approve/reject does not duplicate side effects; cross-company decisions rejected; agents can create issue-linked board requests |
| `cli-auth-routes.test.ts` | CLI auth challenge creation, anonymous status, board approval, approval/revoke activity logging |
| `instance-settings-routes.test.ts` | Local board can read/update settings; non-admin read vs write boundaries; agents rejected |
| `issue-activity-events-routes.test.ts` | Blocker activity details and execution-policy participant activity |
| `issue-attachment-routes.test.ts` | Zip attachments accepted; HTML downloads use nosniff; image attachments remain inline |
| `issue-closed-workspace-routes.test.ts` | Closed isolated workspaces block comments and checkout while still allowing board moves |
| `issue-comment-reopen-routes.test.ts` | Comment edit reopen behavior, active-run interruption, execution decision persistence, changes-requested wakeups |
| `issue-dependency-wakeups-routes.test.ts` | Dependents wake when final blocker is done; parent wakes when all direct children are terminal |
| `issue-document-restore-routes.test.ts` | Revision snapshots, append-only restore, invalid key rejection |
| `issue-execution-policy-routes.test.ts` | Adding reviewers to already in-review issue does not auto-start execution review |
| `issue-feedback-routes.test.ts` | Shared feedback trace flush, board-only fetch, company access checks |
| `issue-update-comment-wakeup-routes.test.ts` | Assignment wake includes new comment; comment-only update wakes assignee |
| `issues-goal-context-routes.test.ts` | Project goal fallback appears in issue detail and heartbeat context; blocker summaries appear in heartbeat context |
| `project-routes-env.test.ts` | Env binding normalization and activity logging only env keys, not raw values |
| `routines-routes.test.ts` | `tasks:assign` permission required for routine create/retarget/reactivate/trigger/manual run; allowed with grant |
| `routines-e2e.test.ts` | Create/schedule/manual routine API, variable interpolation, draft routine overrides, manual execution workspace selections |
| `assets.test.ts` | Image upload, logo upload, SVG sanitization, size/type rejection |
| `inbox-dismissals.test.ts` | Dismissal upsert and resurfacing when item activity becomes newer |
| `private-hostname-guard.test.ts` | Private mode host allowlist and remediation behavior |
| `board-mutation-guard.test.ts` | Safe methods allowed; authenticated board mutations require trusted origin/referer; local implicit and board key mutations allowed without origin; agents not blocked by board guard |

### 20.3 Reuse as Domain Behavior Tests

These tests call Paperclip services or helpers, so they are not black-box at the code level. The behaviors are product contracts and should be rewritten against the clone's domain services or API. They are especially useful for edge cases.

| Source | Reusable behavior |
|---|---|
| `budgets-service.test.ts` | Hard-stop incident pauses agent; exceeded policy blocks new work even if not paused; budget-owned pause distinct from manual pause; live observed spend used when raising/resuming |
| `issues-service.test.ts` | Participation filters, search limits, identifier lookup, malformed refs, execution workspace filtering, archived inbox resurfacing, activity sorting, workspace inheritance, blocker summaries, blocking cycles, dependent/parent wake eligibility |
| `issue-execution-policy.test.ts` | Policy normalization, state parsing, review/approval transitions, changes requested, review-only and approval-only policies, access control, comment requirement, policy removal, reopening terminal issues, participant selection, user participants, policy edits mid-stage |
| `routines-service.test.ts` | Fresh issue creation vs coalescing, wakeup after routine issue creation, variable interpolation, workspace selections, draft overrides, schedule validation, concurrent dispatch serialization, cleanup on wakeup failure, webhook timestamp/signature modes |
| `company-portability.test.ts` | GitHub import URL parsing, skill export/import, sidebar order export, company logo export/import, project workspace metadata remapping, env inputs without values, routines as recurring packages, vendor-neutral package import, timer heartbeats disabled on imported agents, runtime override import behavior |
| `company-skills.test.ts` | skills.sh and GitHub skill source parsing, workspace skill discovery bounds, local skill missing reconciliation |
| `feedback-service.test.ts` | Local votes, consented sharing, document revision feedback, downvote reasons, sanitized shared bundle, session artifact capture, human-authored comment rejection, export success/failure states |
| `monthly-spend-service.test.ts` | Company and agent monthly spend is recomputed from current UTC month rather than stale stored values |
| `storage-local-provider.test.ts` | Storage round trip, cross-company object access block, idempotent delete |
| `execution-workspaces-service.test.ts` | Config merge/clear behavior, close readiness warnings for dirty/unmerged worktrees, shared runtime service visibility |
| `workspace-runtime.test.ts` | Git worktree realization/reuse, branch slugging, provision command execution, worktree config/branding, cleanup safety, runtime service reuse/isolation, stale service adoption, runtime-managed defaults |
| `work-products.test.ts` | Primary work product creation/promotion is transactional |
| `invite-*.test.ts` | Invite expiry, default grants, manager selection, OpenClaw gateway accept/replay defaults |
| `quota-windows*.test.ts` | Quota window normalization, timeout behavior, provider quota parsing, auth-file parsing for supported local runtimes |

### 20.4 Reuse as UI Behavior Tests

These should be reused when the clone keeps similar UI behavior. Do not require exact component names or CSS implementation; preserve the user-visible behavior.

| Source | Reusable behavior |
|---|---|
| `CommentThread.test.tsx` | Historical runs render in timeline; disabled comments warning; linked approvals inline; copy control fallback |
| `IssueProperties.test.tsx` | Add sub-issue action; run review/approval actions; changes-requested action remains available; active pending stage hides run action |
| `IssuesList.test.tsx` | Server search results, debounced search, inbox column controls, routine issues hidden by default |
| `NewIssueDialog.test.tsx` | Sub-issue context and parent/goal submission; mobile bounded layout; workspace mismatch warning |
| `IssueDocumentsSection.test.tsx` | Restored document body appears immediately; ignore mount-time editor noise; mobile header actions wrap |
| `RunTranscriptView.test.tsx` and `transcriptPresentation.test.ts` | Command output folding, markdown assistant/thinking/result rendering, noisy stderr suppression, human descriptions before raw commands |
| `IssueChatThread.test.tsx` and `issue-chat-messages.test.ts` | Chat messages built from events/comments/runs, noise suppression, tool/diff transcript formatting, live run to historical run continuity, transcript compaction |
| `MarkdownBody.test.tsx` and `MarkdownEditor.test.tsx` | Mention chips, relative image resolver, mention menu positioning, mention query behavior, caret placement |
| `inbox.test.ts` and `Inbox.test.tsx` | Badge count sources, dismissed/read item handling, approvals/join requests mixed into feed, workspace/label display rules, mobile swipe archive enablement |
| `activity-format.test.ts` | Human-readable blocker/reviewer/approver activity formatting |
| `assignees.test.ts` | Agent/current-user assignee encoding, backwards compatibility, suggested commenter assignee |
| `company-routes.test.ts` and `company-selection.test.ts` | Company-prefixed route normalization and selection sync |
| `issue-tree.test.ts` | Parent/child issue tree and descendant counts |
| `project-workspaces-tab.test.ts` | Isolated workspace issue summaries and default shared workspace hiding |
| `routine-trigger-patch.test.ts` and `Routines.test.tsx` | Schedule timezone preservation, project grouping, routine recent-run issue list |
| `zip.test.ts` | Portable zip archive creation/readback, binary image round trip, DEFLATE archive support |

### 20.5 Do Not Reuse as Black-Box Release Gates

These are useful as implementation references, but should not be copied as release gates unless the clone intentionally preserves the same internals:

- Adapter command-construction tests such as `codex-local-execute.test.ts`, `claude-local-execute.test.ts`, `cursor-local-execute.test.ts`, `gemini-local-execute.test.ts`, and similar. Reuse only the runtime contract outcomes: env injection, prompt delivery, session behavior, Smithers usage projection, and clear diagnostics.
- Dev-runner, HMR-port, dev-watch, startup banner, logger timezone, and repo-specific path tests. Reuse only if the clone implements the same dev-runner UX.
- Low-level UI style tests that assert accent hover classes, exact scrollbox structure, or internal component state. Keep the product behavior, not the CSS implementation.
- Tests for Paperclip-specific package names, generated file paths, or exact onboarded instruction file contents unless those are explicitly retained in the clone.

## 21. Release Gate

The first complete release is not done until:

- All acceptance criteria in `.smithers/specs/prd.md` pass.
- Every feature group in `.smithers/specs/features.md` has an implementation owner and at least one verification path.
- Typecheck passes.
- Unit tests pass.
- Integration tests pass.
- E2E tests pass.
- Build passes.
- Docker smoke passes if Docker is in release scope.
- Docs cover install, local run, auth modes, Smithers agent runtimes, plugins/tools, routines, budgets, import/export, and troubleshooting.
- A demo company can be created, run a fake or real agent, create work output, hit a budget, request approval, and export/import.

## 22. Suggested First Milestone Cut

For momentum, cut the first internally usable milestone after Phase 8.

Milestone 1 includes:

- Local trusted mode.
- Companies.
- Goals.
- Projects.
- Agents.
- Issues.
- Comments.
- Dashboard.
- Activity.
- Copied Paperclip UI for the core loop.
- Smithers Gateway.
- Fake Smithers agent and at least one real Smithers runtime mapping.
- Heartbeat runs.
- Live transcript.
- Atomic checkout.

Milestone 1 excludes:

- Plugins.
- Advanced workspaces.
- Authenticated deployment.
- Company import/export.
- MCP.
- Full feedback system.
- Full budget incidents.

Milestone 1 demo:

1. Start local instance.
2. Create company.
3. Create a Smithers-runtime-backed agent.
4. Create issue assigned to agent.
5. Invoke agent.
6. Watch run stream.
7. See comment/output on issue.
8. See activity and dashboard update.
