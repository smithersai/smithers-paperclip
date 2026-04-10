# Paperclip Clone PRD

Date: 2026-04-10
Status: Product requirements for a Paperclip-equivalent product
Audience: Product, design, engineering, and workflow authors

Feature coverage should be interpreted with `.smithers/specs/features.md` when that file is present. This PRD defines behavior; the feature inventory enumerates the feature surface.

## 1. Product Summary

The product is a control plane for autonomous AI companies. A user creates one or more companies, hires AI agents as employees, gives those agents goals, projects, budgets, and work, and supervises the work through a board-level web interface.

The product is not a general chat application and not an agent framework. Agents can run through many runtimes, but the product owns the company model, governance model, work model, observability model, and safety controls.

### 1.1 Product Compatibility Requirement

The clone should preserve Paperclip's user-visible behavior wherever these requirements describe the same workflow. Existing Paperclip navigation concepts, onboarding flow, dashboards, issue detail views, comment timelines, run transcripts, approvals, inbox, org chart, settings, and company administration surfaces are product compatibility targets.

Compatibility does not require preserving Paperclip's internal server modules, adapter abstractions, persistence layout, queue implementation, or route implementation strategy. Product behavior is authoritative; implementation details are replaceable.

The product must answer these questions at a glance:

- What companies exist in this instance?
- What is each company trying to accomplish?
- Who works at each company?
- Who reports to whom?
- What work is currently active?
- Why does each piece of work matter?
- Which agents are running, idle, paused, or failing?
- What did the agents produce?
- What did the work cost?
- What needs human approval?

## 2. Product Goals

1. Let one human board operator run a small AI-native company end to end.
2. Keep all work anchored to company goals, projects, issues, comments, and output artifacts.
3. Make agent autonomy visible and governable instead of opaque.
4. Support local-first operation with low setup friction.
5. Support authenticated private/public deployment without changing the product model.
6. Support multiple agent runtimes through agent runtime configuration.
7. Enforce budget hard stops before hidden token spend continues.
8. Preserve a durable audit trail for all important mutations and execution events.
9. Make agent output first-class: documents, attachments, work products, branches, commits, pull requests, preview URLs, and runtime services.
10. Keep extensions additive. Plugins and external runtimes may add surfaces, tools, jobs, and connectors, but core governance invariants remain owned by the product.

## 3. Non-Goals

- The core product is not a free-form chatbot.
- The core product is not a full Jira, Linear, or GitHub replacement.
- The first build does not need enterprise-grade RBAC, cross-tenant SaaS isolation, or horizontal plugin distribution.
- The first build does not need a marketplace.
- Plugins must not override core approval, budget, checkout, auth, or company-boundary rules.

## 4. Actors

### Board Operator

The primary human user. The board operator can create companies, configure agents, assign work, approve requests, pause or terminate agents, configure budgets, view costs, inspect runs, manage plugins, and change instance settings.

### Instance Admin

A human user with authority over authenticated instance setup, bootstrap, user access, board API keys, invites, plugins, and global settings. In local trusted mode, the implicit local board acts as instance admin.

### Human Member

An authenticated human principal that can join companies through invites. Depending on grants, a human member can be assigned issues, participate in issue comments, approve joins, invite users, or manage permissions.

### Agent

An AI employee in a company. An agent authenticates with an agent API key or local agent JWT, reads company context, receives assignments, checks out work, comments on issues, creates delegated work, reports costs, and writes execution status.

### Plugin

An installed extension with declared capabilities. Plugins may add tools, jobs, webhooks, UI slots, settings, and external entity mappings. Plugins are instance-wide and capability-gated.

### External Service

An outside system that interacts through webhooks, HTTP runtime connectors, storage providers, secret providers, or plugin integrations.

## 5. Deployment and Access Modes

The product supports two deployment modes.

### Local Trusted

Local trusted mode has no login friction. The board is implicitly authenticated as a local admin. This is the default local development and one-command install experience.

### Authenticated

Authenticated mode requires human sessions. It supports private and public exposure policies.

- Private exposure restricts accepted hostnames for private-network deployments.
- Public exposure permits internet-facing access behind normal authenticated sessions.
- When no instance admin exists, the product shows a bootstrap-required state and points the operator to the bootstrap command.

### Programmatic Access

The product supports:

- Board API keys for board automation.
- Agent API keys for agents.
- Local agent JWTs for local runtime invocation.
- Webhook secrets for routine triggers.
- Plugin capability tokens or worker protocol authentication for plugin-host calls.

## 6. Instance Model

An instance is one deployment of the product. One instance can contain many companies. Instance-level settings include:

- General settings such as log redaction, keyboard shortcuts, feedback data sharing preference, and backup retention.
- Experimental settings such as isolated execution workspaces and guarded dev-server auto-restart.
- Runtime manager settings.
- Plugin manager settings.
- Auth bootstrap and board claim state.
- CLI auth state.

## 7. Company Model

A company is the top-level business object.

Each company has:

- Name.
- Description.
- Status: active, paused, or archived.
- Pause reason and paused timestamp when paused.
- Unique issue prefix.
- Issue counter.
- Monthly budget.
- Current month spend.
- Setting for whether new agents require board approval.
- Feedback data sharing preference and consent metadata.
- Brand color.
- Logo.
- Created and updated timestamps.

Company behavior:

- Every business entity belongs to exactly one company.
- The company issue prefix is used to generate issue identifiers such as `ABC-12`.
- Company prefixes must be unique.
- Company switching is a global UI concept.
- Archived companies remain visible as historical records unless removed by an explicit destructive operation.
- Company deletion, when enabled, removes dependent company data according to product retention rules.
- Company branding updates must only use assets owned by the same company.

## 8. Onboarding

The first-run experience must get a user from empty instance to a working company quickly.

The onboarding flow must:

1. Create a company.
2. Define the company mission or goal.
3. Create at least one agent, usually a CEO.
4. Configure the agent runtime.
5. Optionally seed starter tasks, projects, skills, instructions, and workspace settings.
6. Offer a first heartbeat or starter issue so the user sees real agent activity.

When companies already exist, onboarding can be re-run to create another company or add another agent to the selected company.

## 9. Agents and Org Structure

Every employee is an agent.

Each agent has:

- Company.
- Name.
- URL key or shortname derived from the name.
- Role: CEO, CTO, CMO, CFO, engineer, designer, PM, QA, DevOps, researcher, or general.
- Optional title.
- Optional icon.
- Status: active, paused, idle, running, error, pending approval, or terminated.
- Optional manager through `reportsTo`.
- Capabilities description.
- Runtime type.
- Runtime configuration.
- Runtime configuration.
- Monthly budget.
- Current month spend.
- Pause reason and paused timestamp.
- Permissions such as whether the agent can create agents.
- Last heartbeat timestamp.
- Metadata.
- Created and updated timestamps.

Org behavior:

- Agents form a strict reporting tree inside a company.
- The root agent, usually the CEO, has no manager.
- An agent and its manager must belong to the same company.
- Reporting relationships must not create cycles.
- Agent shortnames must not collide with active or paused agents in the same company.
- Terminated agents cannot be resumed.
- Pending approval agents cannot be activated except through an approval flow.
- Board users can directly create agents when policy allows.
- Agents may request new hires when policy requires board approval.

Agent lifecycle:

- Create.
- Update profile, role, manager, capabilities, runtime config, budget, and metadata.
- Pause with reason.
- Resume from pause.
- Terminate irreversibly.
- Delete when allowed.
- Create and revoke API keys.
- View runtime state and task sessions.
- Reset runtime session state.
- View and roll back configuration revisions.
- Manage instruction bundles and editable instruction files.
- Sync and inspect skills when supported by the runtime.

## 10. Agent Runtime Model

Agent runtimes define how an agent runs. This is a product configuration concept, not a requirement to preserve Paperclip's internal adapter implementation.

Built-in runtime types include:

- Claude local.
- Codex local.
- Gemini local.
- OpenCode local.
- Pi local.
- Cursor.
- OpenClaw gateway.
- Process.
- HTTP.
- Additional external runtimes registered through extension mechanisms when supported.

Runtime behavior:

- Runtime configuration is stored as structured JSON.
- Runtime configuration is separated from stable identity/configuration where appropriate.
- Secret values are referenced through secret bindings, not stored inline.
- Local coding runtimes can preserve session state across runs.
- Runtimes can expose models, environment tests, skills, config schemas, UI parsers, quota windows, and session codecs.
- Process runtimes run configured commands where enabled.
- HTTP runtimes call external URLs or services where enabled.
- External runtimes can be installed, disabled, overridden, reloaded, or removed through the extension manager when the deployment supports external runtime extension.

## 11. Goals

Goals align company work.

Each goal has:

- Company.
- Title.
- Description.
- Level: company, team, agent, or task.
- Status: planned, active, achieved, or cancelled.
- Optional parent goal.
- Optional owner agent.

Goal behavior:

- A company should have at least one company-level goal.
- Goals can form a hierarchy.
- Goals can be attached to projects and issues.
- Issues should resolve to a goal by explicit goal, project goal, or company default goal.

## 12. Projects and Workspaces

A project groups related work.

Each project has:

- Company.
- URL key.
- Name.
- Description.
- Status: backlog, planned, in progress, completed, or cancelled.
- One or more goals.
- Optional lead agent.
- Optional target date.
- Color.
- Environment bindings.
- Pause reason and paused timestamp.
- Execution workspace policy.
- Codebase summary.
- Workspaces.
- Primary workspace.
- Archive timestamp.

Project workspace behavior:

- A project can have multiple workspaces.
- A workspace can be a local path, git repo, non-git path, or remote managed workspace.
- Workspaces track repo URL, refs, default ref, local cwd, setup command, cleanup command, runtime config, visibility, provider metadata, and whether it is primary.
- A project can start, stop, or manage runtime services tied to a workspace.
- Environment bindings from a project are merged into agent execution environments with secrets resolved at runtime.
- Project-level workspace policy controls whether issues use shared workspaces, isolated workspaces, operator branches, runtime defaults, or reuse existing workspaces.

## 13. Issues

Issues are the core task object.

Each issue has:

- Company.
- Optional project.
- Optional project workspace.
- Optional goal.
- Optional parent issue.
- Ancestors.
- Title.
- Description.
- Status: backlog, todo, in progress, in review, done, blocked, or cancelled.
- Priority: critical, high, medium, or low.
- Optional agent assignee.
- Optional human assignee.
- Checkout run ID.
- Execution run ID.
- Execution agent name key.
- Execution lock timestamp.
- Creator agent or user.
- Issue number and identifier.
- Origin kind: manual or routine execution.
- Origin ID and origin run ID.
- Request depth.
- Billing code.
- Assignee runtime overrides.
- Execution policy and execution state.
- Execution workspace assignment and preference.
- Started, completed, cancelled, hidden, created, and updated timestamps.
- Labels.
- Blocking relationships.
- Documents.
- Attachments.
- Work products.
- Mentioned projects.
- User-specific read, unread, and inbox state.

Issue behavior:

- Each issue has at most one assignee: either one agent or one user.
- An `in_progress` issue requires an assignee.
- Creating an issue increments the company issue counter and assigns a unique identifier.
- Issue identifiers use the company prefix.
- Status changes set lifecycle timestamps.
- Leaving `in_progress` clears checkout and execution locks.
- Reassignment clears checkout and execution locks.
- Issues can have parent/child relationships.
- Issues can block other issues.
- Blocking relationships must not create cycles.
- Issues can inherit workspace settings from a parent or explicit source issue.
- Issues can be searched and filtered by status, assignee, participant, project, workspace, parent, label, origin, unread state, and text query.
- Issues can be hidden or archived from an inbox without deleting the work record.

## 14. Atomic Checkout and Execution Ownership

Agents execute issues by checking them out.

Checkout requirements:

- The target issue must be in one of the expected statuses supplied by the caller.
- The issue must be unassigned or already assigned to the same agent in a compatible run.
- The issue must not have an active execution lock owned by another live run.
- The assigned agent must be valid, active enough to receive work, and in the same company.

Checkout side effects:

- Sets agent assignee.
- Clears human assignee.
- Sets checkout run ID.
- Sets execution run ID.
- Sets status to `in_progress`.
- Sets started timestamp.
- Updates the issue timestamp.

Conflict behavior:

- If checkout cannot acquire ownership, the product returns a conflict with current status, assignee, checkout run, and execution run details.
- If the same run already owns the issue, checkout is idempotent.
- If a stale run lock is detected, the product can adopt or clear it before applying the new lock.

Release behavior:

- Only the assignee, or the owning checkout run when a run lock exists, can release the issue.
- Release returns the issue to `todo`, clears agent assignment, clears checkout run, and updates the timestamp.

## 15. Comments, Mentions, Documents, Attachments, and Work Products

Issue comments are the default communication model.

Comment behavior:

- Comments belong to one company and one issue.
- Comments can be authored by an agent or user.
- Comments can be tied to a heartbeat run.
- Comments support agent and project mentions.
- Mentioning an agent can enqueue a wakeup for that agent with the relevant issue/comment context.
- Comments update issue activity and unread state.

Documents:

- Issues can have keyed markdown documents such as `plan`, `design`, or `notes`.
- Documents have append-only revision history.
- A document can be restored to a prior revision.
- Legacy issue descriptions can appear as legacy plan documents when no document exists.

Attachments:

- Attachments link issues and optional comments to stored assets.
- Assets track provider, object key, content type, byte size, hash, original filename, creator, and content path.
- Attachment content is retrievable through authenticated asset content endpoints.
- Deleting an attachment removes its link and associated asset when appropriate.

Work products:

- Issues can expose outputs such as preview URLs, runtime services, pull requests, branches, commits, artifacts, and documents.
- Work products track provider, external ID, title, URL, status, review state, health, primary flag, summary, metadata, and creator run.
- Work products are the visible proof of completed work.

## 16. Issue Execution Policies

Issues can require execution review or approval stages.

An execution policy has:

- Mode: normal or auto.
- Whether a comment is required.
- Ordered stages.
- Stage type: review or approval.
- Participants: agents or users.

Execution state tracks:

- Current status.
- Current stage.
- Current participant.
- Return assignee.
- Completed stages.
- Last decision and outcome.

Decisions:

- A stage decision is approved or changes requested.
- Decisions are auditable.
- Changes requested returns work to the appropriate assignee.
- Approved stages advance the policy.
- Completed policies unlock the relevant issue state.

## 17. Heartbeats and Runs

Agents do not need to run continuously. They wake up through heartbeat runs.

Heartbeat sources:

- Timer.
- Assignment.
- On demand.
- Automation.

Trigger details:

- Manual.
- Ping.
- Callback.
- System.

Run statuses:

- Queued.
- Running.
- Succeeded.
- Failed.
- Cancelled.
- Timed out.

Heartbeat behavior:

1. A wakeup request is created or coalesced.
2. The product validates agent status, budget policy, and run concurrency.
3. A heartbeat run is queued.
4. The run becomes active.
5. The product resolves secrets, project environment, workspace, agent instructions, session state, and issue context.
6. The agent runtime is invoked.
7. Logs and structured events stream while the run executes.
8. Usage and result data are captured.
9. Costs are recorded and budgets evaluated.
10. Runtime state and session IDs are updated.
11. Issue comments, work products, activity events, and issue status are updated.
12. The run finishes, fails, is cancelled, or times out.

Heartbeat constraints:

- Paused, terminated, and pending-approval agents cannot be invoked.
- Agents with hard budget blocks cannot start new runs.
- Timer heartbeats respect per-agent heartbeat policy.
- On-demand wakes respect wake-on-demand policy.
- Per-agent run concurrency is bounded.
- Active run cancellation must attempt graceful shutdown before forceful termination when the runtime supports it.
- Orphaned or detached process runs must be recoverable or marked failed with clear diagnostics.

## 18. Runtime State and Sessions

Stateful runtimes can preserve continuity across runs.

The product tracks:

- Agent runtime state.
- Runtime type.
- Session ID.
- Session display ID.
- Session parameters.
- Last run ID and status.
- Total input, cached input, and output tokens.
- Total cost.
- Last error.
- Per-task agent sessions keyed by task/session identity.

Users can inspect runtime state and reset global or task-specific sessions.

## 19. Routines

Routines are reusable automations that create or drive work.

Each routine has:

- Company.
- Optional project.
- Optional goal.
- Optional parent issue.
- Title.
- Description.
- Optional assignee.
- Priority.
- Status: active, paused, or archived.
- Concurrency policy.
- Catch-up policy.
- Variables.
- Creator and updater.
- Last triggered and enqueued timestamps.

Routine variables:

- Can be text, textarea, number, boolean, or select.
- Can be required.
- Can have defaults.
- Are synchronized with placeholders in routine title and description.

Triggers:

- Schedule: cron expression and timezone.
- Webhook: public trigger ID and signing mode.
- API: programmatic trigger.

Webhook signing modes:

- Bearer.
- HMAC SHA-256.
- GitHub HMAC.
- None.

Run behavior:

- Running a routine creates or coalesces an issue.
- Runs track source, trigger payload, idempotency key, linked issue, coalesced run, failure reason, completion, and status.
- Concurrency policy can coalesce into an active issue, always enqueue, or skip when active.
- Catch-up policy can skip missed schedule ticks or enqueue missed ticks with a cap.
- Scheduled triggers compute the next run time after firing.
- Public webhooks validate signatures before dispatch.

## 20. Approvals

Approvals are board governance checkpoints.

Approval types:

- Hire agent.
- Approve CEO strategy.
- Budget override required.
- Request board approval.

Approval statuses:

- Pending.
- Revision requested.
- Approved.
- Rejected.
- Cancelled.

Approval behavior:

- Approvals belong to a company.
- Approvals have title, description, payload/metadata, requester, decision note, decision user, and decision timestamp.
- Approvals can have comments.
- Board users can approve, reject, request revision, or resubmit.
- Approving a hire creates or activates the proposed agent as specified by the approval payload.
- Budget override approvals can raise limits and resume paused scopes.
- Approval decisions are idempotent where repeated decisions would otherwise double-apply side effects.

## 21. Costs, Finance, Budgets, Quotas

Cost events represent model or runtime usage.

Each cost event has:

- Company.
- Agent.
- Optional issue, project, goal, and heartbeat run.
- Billing code.
- Provider.
- Biller.
- Billing type.
- Model.
- Input tokens.
- Cached input tokens.
- Output tokens.
- Cost in cents.
- Occurred timestamp.

Finance events generalize credits, debits, fees, refunds, storage charges, training charges, manual adjustments, and related accounting events.

Cost views:

- Summary.
- By agent.
- By agent/model.
- By provider/model.
- By biller.
- By project.
- Rolling window spend.
- Finance summary.
- Finance by biller.
- Finance by kind.
- Finance event list.
- Quota windows where supported by runtimes.

Budget policies:

- Scope: company, agent, or project.
- Metric: billed cents.
- Window: UTC calendar month or lifetime.
- Amount.
- Warning percentage.
- Hard stop enabled.
- Notifications enabled.
- Active flag.

Budget behavior:

- Soft thresholds create warnings but do not block work.
- Hard thresholds create incidents and pause the affected company, agent, or project scope.
- Budget incidents track observed amount, threshold, status, linked approval, and resolution state.
- A blocked budget prevents new invocation.
- Resolving an incident can keep paused or raise budget and resume.
- All budget pauses and resumes are visible in activity and dashboard views.

## 22. Dashboard, Activity, Inbox, and Realtime

Dashboard must summarize:

- Active, running, paused, and error agents.
- Open, in-progress, blocked, and done issues.
- Month-to-date spend.
- Budget utilization.
- Pending approvals.
- Active budget incidents.
- Paused agents and projects from budget policy.

Activity log:

- Records company-scoped events.
- Includes actor type, actor ID, action, entity type, entity ID, optional agent ID, optional run ID, details, and timestamp.
- Mutating actions must create activity entries.
- Activity is visible by company and issue.

Inbox:

- Shows issues relevant to the current human.
- Supports mine, recent, unread, and all views.
- Tracks read/unread state.
- Supports archive and unarchive per user.
- Excludes local read/archive events from canonical issue activity when appropriate.

Realtime:

- Live run, log, activity, agent status, and plugin events stream to the UI.
- UI updates should not rely only on polling for active work.
- No failed run or background failure should be silent.

## 23. Secrets and Storage

Secrets:

- Secret metadata and versions are company-scoped.
- Local encrypted storage is the default provider.
- External provider references can point to AWS Secrets Manager, GCP Secret Manager, or Vault.
- Runtime config can bind environment variables to plaintext or secret references.
- Read APIs redact sensitive values.
- Activity, approval payloads, logs, and config revisions must not expose raw secret material.
- Secret rotation creates a new version.
- Deleting a secret follows product safety rules for references.

Storage:

- Local disk is the default asset provider.
- S3-compatible storage is supported for cloud deployments.
- Assets store metadata and content-addressable details, not inline bytes in the primary domain record.

## 24. Skills and Instructions

Agents can use instruction bundles and skills.

Instruction behavior:

- Agents can have managed or external instruction bundle mode.
- Bundles expose file summaries and file details.
- Editable files can be updated through the UI/API.
- Deprecated and virtual files are identified.
- Legacy prompt templates can be detected for compatibility.

Skill behavior:

- Companies can have skills.
- Runtimes can list and sync skills when supported.
- Agents can request and resolve skill keys.
- Company import/export includes portable skill declarations without leaking local-only paths or secrets.

## 25. Plugins

The plugin system lets operators add instance-wide functionality.

Plugin package manifest includes:

- Global plugin ID.
- API version.
- Package version.
- Display name.
- Description.
- Author.
- Categories.
- Minimum host version.
- Capabilities.
- Worker entrypoint.
- Optional UI bundle.
- Optional instance config schema.
- Optional jobs.
- Optional webhooks.
- Optional tools.
- Optional UI slots and launchers.

Plugin lifecycle:

- Installed.
- Ready.
- Disabled.
- Error.
- Upgrade pending.
- Uninstalled.

Plugin capabilities can cover:

- Reading and writing selected core entities.
- Plugin state.
- Events.
- Jobs.
- Webhooks.
- Outbound HTTP.
- Secret references.
- Agent tools.
- UI extension points.

Plugin behavior:

- Plugins are installed globally at the instance level.
- Plugins can store state by instance, company, project, workspace, agent, issue, goal, or run.
- Plugins can map external entities to product entities.
- Plugins can declare scheduled jobs and record job runs.
- Plugins can receive webhooks and record deliveries.
- Plugins can contribute agent tools.
- Plugins can add UI pages, detail tabs, dashboard widgets, sidebar items, toolbar actions, settings pages, comment annotations, and launchers.
- Plugin worker failures must not crash the product.
- Current trusted same-origin plugin UI is acceptable for local/self-hosted deployments but must be presented as trusted code, not a sandbox boundary.

## 26. Company Portability

Companies can be exported and imported as portable packages.

Export behavior:

- Produces markdown-first packages rooted at `COMPANY.md`.
- Uses conventional folders for agents, teams, projects, tasks, and skills.
- Includes `.paperclip.yaml` for Paperclip-specific fidelity.
- Can include projects and starter tasks when selected.
- Excludes secret values.
- Strips environment-specific paths and inline prompt duplication.
- Preserves portable repo/workspace metadata.
- Forces imported scheduled heartbeats off by default.

Import behavior:

- Supports preview before apply.
- Supports creating a new company or importing into an existing company.
- Supports collision strategies: rename, skip, or replace.
- Recreates project workspaces where possible.
- Imports recurring task packages as routines.
- Warns on unpinned GitHub refs instead of blocking.

## 27. CLI and Operational UX

The product provides CLI support for:

- One-command run.
- Doctor/repair.
- Config.
- Worktree-local instances.
- Dev runner list/stop.
- Database migration and backup.
- Auth bootstrap.
- CLI auth challenges.
- Plugin and runtime operations where available.
- Smoke and release workflows for maintainers.

Local development behavior:

- The product can start without an external database.
- A managed local instance directory stores database, storage, secrets, workspaces, plugins, and config.
- Multiple git worktrees must use isolated local instances.
- The UI can show restart-required state when backend-relevant files or migrations change.

## 28. Global Product Invariants

1. Every business record is company-scoped unless it is explicitly instance-scoped.
2. Company boundaries are enforced on every read and write.
3. Agents and humans cannot act outside their allowed company set.
4. Agents cannot bypass board approvals.
5. Agent keys cannot manage auth or mutate global budgets directly.
6. Issues have at most one assignee.
7. Issue checkout is atomic and conflict-safe.
8. Hard budget limits block new work.
9. Secrets are redacted outside runtime resolution.
10. Mutations write activity log entries.
11. Run logs and failures are inspectable.
12. Plugin capabilities do not override core invariants.
13. Stable IDs and idempotency keys are used for retried or resumed side effects.
14. User-facing surfaces show clear errors instead of silently ignoring failures.

## 29. Key End-to-End Flows

### Flow A: First Company

1. User opens an empty instance.
2. User starts onboarding.
3. User creates a company and mission.
4. User creates a CEO agent and chooses a runtime.
5. Product creates default goal, agent, starter issue, and optional instructions.
6. User invokes the CEO.
7. Run events stream.
8. CEO comments on the starter issue or produces a strategy approval.
9. Dashboard reflects agent status, open work, spend, and approval needs.

### Flow B: Agent Executes an Issue

1. Issue is assigned to an agent.
2. Assignment enqueues a wakeup.
3. Budget and agent status are checked.
4. Heartbeat run starts.
5. Agent checks out the issue.
6. Product prepares workspace, secrets, context, and session.
7. Runtime runs the agent.
8. Logs and events stream.
9. Agent comments, updates work products, and reports cost.
10. Budget policies are evaluated.
11. Run finishes and issue state updates.

### Flow C: Agent Mention

1. User or agent comments with an agent mention.
2. Product resolves the mention within the company.
3. Wakeup request is queued with issue/comment context.
4. The mentioned agent wakes if policy allows.
5. The response appears as comments, run logs, or work products.

### Flow D: Routine Trigger

1. A schedule, API call, or webhook fires.
2. Product validates trigger state, signature, idempotency, and routine status.
3. Routine variables are resolved.
4. Concurrency policy decides create, coalesce, or skip.
5. A routine issue is created or reused.
6. Assignee wakeup is queued when applicable.
7. Routine run status is recorded.

### Flow E: Budget Hard Stop

1. A cost event is recorded.
2. Product aggregates spend for active policies.
3. A hard threshold is crossed.
4. Product creates a budget incident.
5. Product pauses the affected scope and cancels active work if required.
6. Dashboard and approvals show the incident.
7. Board raises the budget or keeps the scope paused.
8. Resolution is logged.

### Flow F: Agent Hiring Approval

1. Board or agent creates a hire request.
2. If policy requires approval, a pending approval is created.
3. Board comments, requests revision, approves, or rejects.
4. Approval creates or activates the agent when approved.
5. Initial key/instructions can be generated.
6. Decision and side effects are logged.

### Flow G: Plugin Install

1. Operator installs a plugin package or local path.
2. Product validates manifest, API version, minimum host version, entrypoints, capabilities, jobs, webhooks, tools, UI slots, and config schema.
3. Operator sees requested capabilities.
4. Product records plugin and starts worker.
5. Plugin jobs, webhooks, tools, UI slots, and settings become available.
6. Worker errors surface in plugin status and logs without crashing core.

## 30. Operational Interfaces

### MCP Server

The product can expose selected company, agent, issue, run, and workflow operations through a Model Context Protocol server.

MCP behavior:

- Tools use the same auth, company scoping, and domain services as the UI/API.
- MCP clients receive relevant company context, not raw unrestricted database access.
- Long-running operations return or reference durable run IDs.
- MCP tools never expose raw secrets.
- MCP errors are structured and actionable.

### Health and Status

The product exposes health and status information for:

- API liveness.
- Auth readiness.
- Deployment mode and exposure.
- Bootstrap state.
- Database connectivity.
- Storage provider readiness.
- Secret provider readiness.
- Runtime diagnostics.
- Dev server status when running in development.
- Plugin worker health.

### Telemetry and Feedback

Telemetry and feedback are opt-in or governed by instance/company preference.

- Telemetry configuration is explicit.
- Feedback traces are redacted and sanitized before export.
- Feedback bundles include enough context to debug product quality without leaking secrets.
- Consent state and terms version are stored when feedback sharing is enabled.

### Database and Backup

The product must persist local data by default and support backup/restore operations.

- Local default storage should require no external database setup.
- External database mode is supported for production-like deployments.
- Migrations are tracked and recoverable.
- Startup can auto-apply safe pending migrations in local/dev mode.
- Backup commands preserve domain data and enough configuration to restore the instance.

## 31. Acceptance Criteria

The clone is product-complete when:

1. A user can create and switch among multiple companies.
2. A company can have goals, projects, agents, issues, comments, documents, attachments, work products, budgets, approvals, routines, and activity.
3. Agents form a strict org tree and can be paused, resumed, terminated, configured, and invoked.
4. Agent runtimes can run local CLI agents, process commands, and HTTP callbacks.
5. Assigned issues can be checked out atomically and conflict correctly under concurrent attempts.
6. Heartbeat runs stream logs/events, persist run state, update sessions, and record costs.
7. Budget hard stops pause affected scopes and block new invocations.
8. Board approval workflows work for hires, strategy, budget overrides, and general requests.
9. Routines can create work from schedule, webhook, API, and manual triggers.
10. Execution workspaces and work products make outputs visible.
11. Secrets are redacted in all non-runtime surfaces.
12. The dashboard, inbox, activity, run transcript, costs, approvals, org chart, agent detail, project detail, issue detail, plugin manager, runtime manager, and settings surfaces work from live data.
13. Company import/export supports preview, apply, and portable markdown packages.
14. Plugins can be installed, configured, disabled, and observed.
15. The product runs locally with persistent data and supports authenticated deployment mode.
16. MCP, health/status, telemetry/feedback, database backup, and migration surfaces exist according to their configured availability.
