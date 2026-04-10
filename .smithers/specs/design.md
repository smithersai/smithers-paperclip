# Paperclip Clone Smithers Architecture

Date: 2026-04-10
Status: Engineering design
Inputs:

- `.smithers/specs/smithers.md`
- `.smithers/specs/prd.md`
- `.smithers/specs/features.md`
- `paperclip/` product docs, shared types, routes, services, schemas, and UI route inventory

## 1. Architecture Thesis

Build Paperclip as a normal product application whose durable execution engine is Smithers.

The domain model remains explicit: companies, agents, issues, projects, goals, approvals, budgets, costs, routines, workspaces, plugins, users, secrets, assets, and activity are first-class product tables with service-layer invariants. Smithers owns durable workflows: heartbeats, routine dispatch, approvals that block execution, workspace provisioning, plugin jobs, imports/exports, feedback exports, budget incident handling, and long-running maintenance.

This split is intentional:

- Product CRUD and queries need ordinary indexed domain tables.
- Smithers output tables are excellent for workflow state, retries, approvals, resumability, frame history, and task attempts.
- Atomic checkout, budget hard stops, auth boundaries, and company scoping need transactionally enforced domain services.
- Workflows should call domain services, not bypass them.

## 2. Primary Design Decisions

1. Use Smithers Gateway as the orchestration control plane.
2. Use a domain database side-by-side with Smithers internal tables.
3. Co-locate Smithers internal tables and domain tables in one instance database for the first build.
4. Prefix domain tables with `pc_` or keep a separate domain schema namespace to avoid collisions with `_smithers_*`.
5. Treat Smithers workflows as durable jobs invoked by the API, scheduler, webhooks, plugins, and agents.
6. Keep the REST/API surface product-oriented; do not expose Smithers primitives directly to the board UI except where run inspection needs them.
7. Use stable Smithers task IDs derived from immutable domain IDs.
8. Use idempotency keys for every retryable side effect.
9. Make the domain service layer the only path for mutating product state.
10. Use Smithers `<Approval>` only for workflow-blocking approvals; mirror those approvals to product approval rows.

## 3. Runtime Overview

```text
Board UI / CLI / Agent / Plugin / Webhook
                |
                v
        Product API Server
   auth -> routes -> domain services
                |
       +--------+---------+
       |                  |
       v                  v
 Domain Tables       Smithers Gateway
 pc_* tables         workflows + _smithers_*
       |                  |
       +--------+---------+
                |
                v
      Durable Instance Database
                |
                v
        Agent Runtimes / Tools
   Claude, Codex, Gemini, Process, HTTP, plugins
```

## 4. Technology Baseline

Use:

- TypeScript.
- Bun for Smithers workflow execution.
- React + Vite for the board UI.
- Smithers Gateway for workflow orchestration, cron, signals, approvals, and run streams.
- Drizzle or equivalent typed query layer for domain tables.
- A single persistent local database for default deployments.
- Local disk storage by default, with an S3-compatible storage provider interface.
- Local encrypted secrets by default, with provider interfaces for AWS, GCP, and Vault.

The first version should be single-node and persistent-filesystem oriented. Cloud and multi-node support require a later shared-artifact and scheduler-coordination design, especially for plugins and local CLI adapters.

## 5. Code Organization

Recommended structure:

```text
src/
  api/
    routes/
    middleware/
    validators/
    rpc/
  domain/
    db/
      schema/
      migrations/
      client.ts
    services/
    policies/
    events/
  workflows/
    smithers.ts
    agents.ts
    schemas/
    prompts/
    components/
    company-onboarding.workflow.tsx
    agent-heartbeat.workflow.tsx
    routine-dispatch.workflow.tsx
    budget-incident.workflow.tsx
    issue-execution-policy.workflow.tsx
    workspace-realize.workflow.tsx
    plugin-job.workflow.tsx
    plugin-webhook.workflow.tsx
    company-export.workflow.tsx
    company-import.workflow.tsx
    feedback-export.workflow.tsx
    maintenance.workflow.tsx
  adapters/
    registry.ts
    factory.ts
    process/
    http/
    external/
  plugins/
    registry.ts
    worker-manager.ts
    host-services.ts
    sdk-bridge.ts
  realtime/
    live-events.ts
    event-translator.ts
  storage/
  secrets/
  ui/
```

`.smithers/workflows/` can still contain developer workflows for building the product, but product runtime workflows should live in the application source tree and be registered into Gateway at startup.

## 6. Domain Database

### 6.1 Table Groups

The domain database needs these groups:

- Instance: settings, users, sessions, instance roles, board keys, CLI auth challenges.
- Access: company memberships, permission grants, invites, join requests.
- Company: companies, branding, logos, portability metadata.
- Agents: agents, API keys, config revisions, runtime state, task sessions, wakeup requests.
- Goals: goals, project-goal links.
- Projects: projects, project workspaces, runtime services.
- Issues: issues, labels, relations, comments, read states, inbox archives, approvals, execution decisions, documents, revisions, attachments, work products.
- Runs: heartbeat runs, run events, workspace operations, run log references.
- Costs: cost events, finance events, budget policies, budget incidents.
- Routines: routines, routine triggers, routine runs.
- Approvals: approvals, approval comments, approval links.
- Assets: assets and issue attachments.
- Secrets: company secrets and secret versions.
- Skills: company skills and skill invocation metadata.
- Plugins: plugin records, config, company settings, state, entities, jobs, job runs, webhooks, logs.
- Feedback: votes, traces, exports, bundles.
- Audit: activity log.

### 6.2 Smithers Tables

Smithers owns:

- `_smithers_runs`
- `_smithers_nodes`
- `_smithers_attempts`
- `_smithers_frames`
- `_smithers_approvals`
- `_smithers_events`
- `_smithers_cache`
- `_smithers_tool_calls`
- `_smithers_signals`
- `_smithers_cron`
- `_smithers_human_requests`
- other internal tables introduced by Smithers.

Product code may read Smithers run and event tables for diagnostics, but domain state must not depend on private table shape. Use Smithers APIs/Gateway where possible.

### 6.3 Data Ownership Rule

If the board UI needs to query, filter, sort, count, or join it as product data, store it in a product table.

If Smithers needs it only to resume a workflow, validate task output, inspect attempts, or replay workflow history, store it as Smithers output/internal data.

## 7. Domain Services

Every product mutation goes through a domain service. Workflows, REST routes, CLI commands, plugin host RPC, and agent APIs all call the same services.

Core services:

- `companyService`
- `accessService`
- `agentService`
- `agentInstructionService`
- `agentSkillService`
- `goalService`
- `projectService`
- `issueService`
- `documentService`
- `assetService`
- `heartbeatRunService`
- `wakeupService`
- `approvalService`
- `budgetService`
- `costService`
- `routineService`
- `workspaceService`
- `secretService`
- `pluginRegistryService`
- `pluginJobService`
- `activityService`
- `feedbackService`
- `instanceSettingsService`

Services enforce company scoping, authorization-independent invariants, idempotency, activity logging, redaction, and transaction boundaries.

## 8. Smithers Gateway Integration

Run one Gateway inside the product API process.

Gateway responsibilities:

- Register product workflows.
- Start/resume/cancel workflow runs.
- Expose WebSocket or HTTP RPC for internal clients.
- Host cron schedules for workflow-owned timers.
- Persist approvals and signals.
- Stream workflow events.
- Resume stale or waiting workflows through supervisor logic.

Registered workflow keys:

| Workflow | Purpose |
|---|---|
| `company.onboarding` | Seed company, goal, CEO, starter task, instructions, optional first run |
| `agent.heartbeat` | Execute one agent wakeup/run |
| `agent.wakeup-drain` | Claim queued wakeups and launch heartbeat runs |
| `routine.dispatch` | Turn a routine trigger into an issue and optional wakeup |
| `routine.scheduler-tick` | Evaluate due schedule triggers |
| `issue.execution-policy` | Drive review/approval stages for an issue |
| `workspace.realize` | Provision or attach execution workspace/runtime services |
| `workspace.close` | Check readiness, stop services, clean up artifacts |
| `budget.evaluate` | Evaluate one cost event or policy scope |
| `budget.incident` | Create approval, pause/cancel scope, resolve incident |
| `approval.bridge` | Mirror Smithers workflow approvals to product approvals and resume on decision |
| `plugin.job` | Execute one plugin job run |
| `plugin.webhook` | Process one plugin webhook delivery |
| `company.export` | Produce a portable company package |
| `company.import-preview` | Validate and preview a package |
| `company.import-apply` | Apply an import plan |
| `feedback.export` | Build and send redacted feedback envelopes |
| `maintenance.supervise` | Reap stale runs, resume timers, rotate maintenance jobs |

## 9. Workflow Schema Registry

Create one shared Smithers schema registry for product workflows where possible:

```ts
const { Workflow, Task, Sequence, Parallel, Loop, Approval, Signal, Timer, smithers, outputs } =
  createSmithers({
    input: inputSchema,
    preflight: preflightSchema,
    checkout: checkoutSchema,
    workspace: workspaceSchema,
    execution: executionSchema,
    runResult: runResultSchema,
    costRecord: costRecordSchema,
    approvalMirror: approvalMirrorSchema,
    routineDispatch: routineDispatchSchema,
    pluginJobResult: pluginJobResultSchema,
    importPreview: importPreviewSchema,
    exportPackage: exportPackageSchema,
  });
```

For output tables that are workflow-specific and high-volume, split registries by workflow family to avoid one giant schema file. Do not create new schema keys casually after production data exists, because Smithers schema keys become persisted tables.

## 10. Agent Heartbeat Workflow

### 10.1 Input

```ts
type AgentHeartbeatInput = {
  companyId: string;
  agentId: string;
  wakeupRequestId?: string | null;
  source: "timer" | "assignment" | "on_demand" | "automation";
  triggerDetail?: "manual" | "ping" | "callback" | "system" | null;
  reason?: string | null;
  contextSnapshot?: Record<string, unknown>;
  requestedBy?: { actorType: "user" | "agent" | "system"; actorId: string | null };
  idempotencyKey?: string | null;
};
```

### 10.2 Flow

```text
preflight
  -> claim wakeup request
  -> verify actor/company/agent
  -> check agent status
  -> check budget invocation block
  -> create heartbeat run row
  -> resolve issue/project/workspace context

execution lock
  -> lock issue if context points to issue
  -> or let agent choose assigned issue through API

workspace
  -> realize project or issue workspace
  -> start runtime services when configured
  -> resolve secrets and env

context
  -> build system instructions
  -> load company/goal/project/issue/comment context
  -> resolve adapter config and session

execute
  -> invoke dynamic AgentLike or adapter compute task
  -> stream logs/events
  -> capture result, usage, session IDs, work products

postprocess
  -> write comments/summary
  -> update issue state/execution policy
  -> record costs and finance events
  -> evaluate budgets
  -> update runtime state and task session
  -> release workspace services according to policy
  -> finish heartbeat run row
```

### 10.3 Pseudocode

```tsx
export default smithers((ctx) => {
  const preflight = ctx.outputMaybe(outputs.preflight, { nodeId: "preflight" });
  const workspace = ctx.outputMaybe(outputs.workspace, { nodeId: "workspace" });
  const execution = ctx.outputMaybe(outputs.execution, { nodeId: "execute" });

  return (
    <Workflow name="agent.heartbeat">
      <Sequence>
        <Task id="preflight" output={outputs.preflight}>
          {() => heartbeatDomain.preflight(ctx.input, ctx.auth)}
        </Task>

        {preflight?.blocked ? null : (
          <Sequence>
            <Task id="claim-locks" output={outputs.checkout}>
              {() => heartbeatDomain.claimLocks(preflight)}
            </Task>

            <Task id="workspace" output={outputs.workspace}>
              {() => workspaceDomain.realizeForRun(preflight)}
            </Task>

            <Task
              id="execute"
              output={outputs.execution}
              agent={agentFactory.fromAgentRecord(preflight.agent, workspace)}
              timeoutMs={preflight.timeoutMs}
              retries={preflight.retries}
            >
              {promptFactory.heartbeat(preflight, workspace)}
            </Task>

            {execution ? (
              <Task id="postprocess" output={outputs.runResult}>
                {() => heartbeatDomain.postprocess(preflight, workspace, execution)}
              </Task>
            ) : null}
          </Sequence>
        )}
      </Sequence>
    </Workflow>
  );
});
```

### 10.4 Important Implementation Notes

- `preflight` creates or claims the product `heartbeat_runs` row before any external side effect.
- `execute` uses a stable node ID because there is only one external invocation per heartbeat run.
- For agents that choose their own issue through API calls, checkout happens through the agent API during execution, not before execution.
- For issue-specific wakes, preflight can acquire an execution lock before agent invocation.
- Use `TryCatchFinally` or finalization tasks so run rows do not remain running after errors.
- Use `continueOnFail` only where the product can persist a failed run and surface it.
- Never let Smithers retry a non-idempotent adapter invocation unless the adapter supports idempotency or the retry creates a new domain run row linked to `retryOfRunId`.

## 11. Wakeup Queue

The domain wakeup queue stores wakeup requests.

Wakeup service behavior:

- Create request with company, agent, source, trigger detail, reason, payload, actor, and idempotency key.
- Coalesce compatible requests.
- Skip or defer requests when execution policy requires.
- Mark claimed by a Smithers heartbeat run.
- Mark completed, failed, cancelled, skipped, or coalesced.

`agent.wakeup-drain` runs as:

- On-demand after assignment/comment/manual wake.
- Timer loop for queued requests.
- Maintenance recovery for stale claimed requests.

Use a domain transaction to claim requests so concurrent drains cannot launch duplicate heartbeat workflows.

## 12. Dynamic Agent Factory

`agentFactory.fromAgentRecord(agent, runtimeContext)` maps product adapter config to Smithers agents.

Mapping:

- `claude_local` -> `ClaudeCodeAgent`
- `codex_local` -> `CodexAgent`
- `gemini_local` -> `GeminiAgent`
- `pi_local` -> `PiAgent`
- `process` -> compute task invoking process adapter service
- `http` -> compute task invoking HTTP adapter service
- `openclaw_gateway` -> compute task invoking OpenClaw gateway
- `cursor`, `opencode_local`, `hermes_local`, external adapters -> platform adapter wrapper until Smithers has first-class wrappers

Factory responsibilities:

- Resolve model.
- Resolve system prompt and instruction bundle.
- Inject company/project/issue env.
- Resolve secret refs only for runtime.
- Apply tool allowlist.
- Apply timeout and retry policy.
- Apply session ID and session params when supported.
- Return structured usage and session updates.

Do not serialize raw secret values into Smithers prompts, events, outputs, frames, or activity details.

## 13. Adapter Runtime Abstraction

Define an adapter interface compatible with product needs:

```ts
type AdapterExecutionContext = {
  companyId: string;
  agentId: string;
  runId: string;
  cwd: string | null;
  env: Record<string, string>;
  prompt: string;
  session: AdapterSession | null;
  signal: AbortSignal;
  emit: (event: AdapterEvent) => Promise<void>;
};

type AdapterExecutionResult = {
  status: "succeeded" | "failed" | "timed_out" | "cancelled";
  exitCode?: number | null;
  signal?: string | null;
  stdoutExcerpt?: string | null;
  stderrExcerpt?: string | null;
  usage?: UsageSummary | null;
  resultJson?: Record<string, unknown> | null;
  sessionAfter?: AdapterSession | null;
  workProducts?: WorkProductDraft[];
};
```

Smithers agent tasks and compute tasks should adapt to this shape. This keeps process, HTTP, local CLI, and plugin-provided adapters observable in the same product run model.

## 14. Issue Execution and Checkout

Atomic issue checkout stays in the domain service. Smithers does not own the lock.

Implementation rules:

- Use a transaction and single conditional update for normal checkout.
- Include expected statuses, assignee compatibility, and execution lock compatibility.
- Clear stale execution locks by checking linked run status.
- Allow same-run idempotent checkout.
- Allow safe adoption of stale run locks only when the old run is terminal or provably detached.
- Return conflict details for UI and agent clients.
- All issue status changes go through `issueService.update`.

Smithers workflows call `issueService.checkout` and persist the result as task output for resumability. On resume, Smithers will not rerun a finished checkout task; the domain issue remains locked by the original run.

## 15. Issue Execution Policy Workflow

Use a workflow when an issue requires ordered review/approval stages.

Flow:

1. Read issue execution policy and state.
2. If no current stage, initialize state.
3. For a review stage, assign or wake the reviewer and wait for a decision signal.
4. For an approval stage, create a product approval and Smithers `<Approval>` or `<WaitForEvent>`.
5. On approved, mark stage complete and advance.
6. On changes requested, return work to the configured assignee and wake them.
7. When all stages are complete, mark execution state completed and optionally transition issue.

Use `<Loop>` with a max iteration bound and `ContinueAsNew` for long approval chains.

## 16. Approval Bridge

There are two approval kinds:

- Domain-only approvals: hire requests, budget overrides, general board requests not blocking a Smithers run.
- Workflow-blocking approvals: a Smithers run must wait for a human decision.

Bridge pattern:

1. Workflow creates a product approval row with `smithersRunId`, `nodeId`, and `iteration` in metadata.
2. Workflow mounts `<Approval>` or waits on a named signal.
3. Board UI lists product approvals.
4. Board decision updates the product approval.
5. Approval service resolves the Smithers approval or sends the Smithers signal.
6. Smithers resumes.
7. Workflow finalizes product side effects.

All approval payloads are redacted before persistence.

## 17. Budget Enforcement

Budget enforcement has two checkpoints.

### 17.1 Pre-Invocation

Before a heartbeat run starts external work:

- Load company, agent, and project budget policies.
- Aggregate current window spend.
- If any hard-stop policy is already exceeded, block invocation.
- Mark wakeup skipped or failed with budget metadata.

### 17.2 Post-Cost Event

After usage is recorded:

- Create cost event and optional finance event.
- Evaluate policies.
- Create or update incidents.
- Pause affected company, project, or agent.
- Cancel active work for the paused scope when configured.
- Create budget override approval when required.
- Publish activity and live events.

Smithers `<Aspects>` can provide a secondary per-task guard and cost metadata, but product budget policies are authoritative.

## 18. Routines

Routines are domain records. Smithers executes dispatch.

### 18.1 Schedule Triggers

Use Gateway cron or a `routine.scheduler-tick` workflow:

- Query due enabled schedule triggers.
- Lock each trigger.
- Dispatch routine run.
- Compute and persist next run time.
- Apply catch-up policy.

Gateway cron is preferred for simple recurring workflow starts. Domain scheduler tick is preferred when routine definitions are user-created records that change at runtime.

### 18.2 Webhook Triggers

Webhook route behavior:

1. Resolve trigger by public ID.
2. Validate routine and trigger are active.
3. Validate bearer/HMAC/GitHub-HMAC/none signing mode.
4. Create routine run row.
5. Start `routine.dispatch` workflow with idempotency key.

### 18.3 Dispatch Workflow

Dispatch workflow:

- Resolves variables.
- Applies concurrency policy.
- Creates or reuses issue.
- Links routine run to issue.
- Queues agent wakeup when assigned.
- Marks routine run status.

## 19. Execution Workspaces

Workspace services own provisioning and cleanup. Smithers provides durable orchestration.

Modes:

- Agent default.
- Shared workspace.
- Isolated workspace.
- Operator branch.
- Reuse existing.
- Inherit.

Strategies:

- Project primary.
- Git worktree.
- Adapter managed.
- Cloud sandbox.

Implementation:

- `workspace.realize` provisions or attaches a workspace before agent execution.
- Use Smithers `<Worktree>` for git-worktree isolation when the work itself is Smithers-native.
- Use product workspace records for agent-driven local CLI runs so the UI can inspect and close them.
- Runtime services are product records tied to project workspace, execution workspace, issue, run, or agent.
- Service start/stop operations are queued, logged, and recoverable.
- `workspace.close` checks dirty files, untracked files, ahead/behind status, linked open issues, runtime services, and destructive action safety before cleanup.

## 20. Plugins

Plugins are instance-wide extensions managed by product services.

### 20.1 Management

Plugin manager:

- Installs from npm or local path.
- Validates manifest.
- Validates capabilities.
- Stores manifest snapshot.
- Manages status.
- Manages config.
- Supports enable, disable, reload, upgrade, downgrade, uninstall.
- Starts/stops worker processes.
- Captures plugin logs.

### 20.2 Worker and Host RPC

Plugins run out of process where possible.

Host services enforce declared capabilities:

- Entity read/write.
- State read/write.
- Event subscribe/emit.
- Job scheduling.
- Webhook handling.
- Outbound HTTP.
- Secret reference access.
- Tool registration.
- UI registration.

Plugin UI remains trusted same-origin code in the first build unless a future iframe/sandbox design is added.

### 20.3 Plugin Jobs and Webhooks

Plugin jobs run through Smithers:

- `plugin.job` creates a job run row.
- Invokes worker method.
- Streams logs.
- Persists duration, result, and error.
- Retries only if the plugin job is idempotent or explicitly retry-safe.

Plugin webhooks:

- Record delivery.
- Start `plugin.webhook`.
- Worker handles payload.
- Delivery status and logs are persisted.

### 20.4 Plugin Tools

Plugin-contributed agent tools are registered as Smithers `defineTool()` wrappers. The wrapper checks:

- Plugin status.
- Tool declaration.
- Capability.
- Agent/company scope.
- Input JSON schema.
- Side-effect/idempotency metadata.

## 21. Company Import and Export

Use workflows because import/export can be long-running, validated, and resumable.

Export workflow:

1. Snapshot selected company entities.
2. Redact secrets and local-only paths.
3. Build markdown package.
4. Build `.paperclip.yaml` fidelity map.
5. Optionally include projects, starter tasks, routines, workspaces, and skills.
6. Persist package artifact and audit event.

Import preview workflow:

1. Parse package.
2. Validate schemas.
3. Resolve collisions.
4. Plan entity creation/update/skips.
5. Report warnings, especially unpinned refs and missing secrets.

Import apply workflow:

1. Re-read preview or package.
2. Apply idempotently in dependency order.
3. Remap IDs.
4. Recreate workspaces.
5. Disable imported timers by default.
6. Log import summary.

## 22. API Layer

Expose product-oriented REST routes for the board UI, CLI, agents, and plugins. The route shape should mirror the PRD feature groups rather than Smithers internals.

Route families:

- Health and status.
- Auth, board claim, CLI auth, invites, members, join requests.
- Companies and portability.
- Agents, org chart, instructions, skills, API keys, runtime state, wakeups, runs.
- Projects and workspaces.
- Execution workspaces and workspace operations.
- Goals.
- Issues, labels, comments, documents, approvals, attachments, work products, feedback, read state.
- Routines and triggers.
- Approvals and comments.
- Costs, finance, budgets, quota windows.
- Activity and dashboard.
- Assets and logos.
- Secrets.
- Adapters.
- Plugins.
- Instance settings.
- MCP bridge if included.

Routes do:

- Authenticate actor.
- Authorize actor against company/scope.
- Validate request body.
- Call domain service or start Smithers workflow.
- Return product DTOs.
- Never expose raw secrets.

## 23. Auth and Authorization

Actors:

- `none`
- `board`
- `agent`
- `plugin`
- `system`

Board auth:

- Local trusted implicit board in local mode.
- Authenticated session in authenticated mode.
- Board API key for programmatic use.
- Instance admin flag and company ID set.

Agent auth:

- Bearer API key hashed at rest.
- Local JWT for adapter subprocesses.
- Agent actor always has exactly one company.
- Pending approval and terminated agents cannot authenticate for work.

Plugin auth:

- Worker connection identity maps to plugin ID.
- Host RPC checks manifest capabilities.
- Plugin UI is trusted in first build and must still call product APIs as a normal board session unless using host bridge.

Gateway auth:

- Internal product API calls can use trusted in-process calls.
- External Gateway RPC, if exposed, uses token/JWT/trusted-proxy scopes.
- `ctx.auth` receives actor, company, scopes, and source metadata for audit.

## 24. Realtime Events

Use a product live event bus that subscribes to both domain events and Smithers events.

Event translator maps:

- Smithers run started/finished/failed -> heartbeat run status events.
- Smithers node output -> live transcript chunks.
- Smithers approval requested/decided -> approval badge events.
- Smithers token usage -> cost update events.
- Domain activity log insert -> activity live event.
- Agent status change -> agent status live event.
- Issue update/comment -> issue live event.
- Plugin worker crash/restart -> plugin live event.

Events are company-scoped except instance-level settings/plugin events. Clients subscribe by company prefix/ID and authenticated actor scope.

## 25. UI Architecture

The board UI reads product APIs and live events.

Required top-level surfaces:

- Dashboard.
- Onboarding.
- Companies.
- Company settings, export, import, skills.
- Org chart.
- Agents list/detail/new.
- Projects list/detail/workspaces/configuration/budget.
- Issues list/detail.
- Routines list/detail.
- Execution workspace detail.
- Goals list/detail.
- Approvals list/detail.
- Costs.
- Activity.
- Inbox.
- Instance settings: general, heartbeats, experimental, plugins, adapters.
- Plugin pages/settings.
- Auth, board claim, CLI auth, invite landing.
- Design/UX test pages if needed for development.

UI principles:

- Show summaries first, logs underneath.
- Always expose raw run transcripts but do not lead with them.
- Show conflict and background failures clearly.
- Keep company selection visible.
- Prefer optimistic UI only when conflict recovery is clear.
- Render plugin UI as trusted extensions with explicit status/error containment.

## 26. CLI and MCP

CLI responsibilities:

- Onboard.
- Run/doctor/configure.
- Export env.
- Manage allowed hostnames.
- Bootstrap CEO/admin.
- Auth challenge flow.
- Run agent heartbeat/routine commands.
- Backup database.
- Manage adapters/plugins.
- Worktree init/reseed/env.

MCP server:

- Expose selected product and workflow operations as tools.
- Provide company/agent/issue context to clients.
- Use the same auth and domain services.
- Do not expose raw secrets.
- Map long-running operations to Smithers workflow runs.

## 27. Observability

Persist:

- Product activity log.
- Heartbeat run rows.
- Heartbeat run events.
- Run log references and excerpts.
- Workspace operation logs.
- Plugin logs.
- Smithers events, frames, attempts, and tool calls.
- Cost/finance events.
- Feedback traces when enabled.

Expose:

- Health endpoint.
- Dependency health checks.
- Dev server status.
- Metrics endpoint.
- Run transcript view.
- Plugin health diagnostics.
- Adapter environment tests.

Redaction must be applied before data enters logs, activity, feedback exports, approval payloads, and user-visible config history.

## 28. Reliability and Recovery

Use Smithers durability for:

- Resume after crash.
- Waiting approvals.
- Waiting signals.
- Timers/cron.
- Retried workflow tasks.
- Stale run supervision.
- Continue-as-new for unbounded loops.

Use product recovery for:

- Stale checkout locks.
- Orphaned adapter subprocesses.
- Detached process warnings.
- Wakeup request claims.
- Workspace operation recovery.
- Plugin worker restart.
- Routine run status sync from linked issue.
- Budget incident idempotency.

Every long-running external side effect needs:

- Domain row before action starts.
- Idempotency key.
- Timeout.
- Cancellation strategy.
- Finalizer.
- Visible failure state.

## 29. Security

Required controls:

- Company boundary checks for every entity.
- Actor scoping in all routes/services.
- Hashed agent and board API keys.
- Session auth for authenticated board mode.
- Trusted-origin guard for browser board mutations.
- Private hostname guard for authenticated private exposure.
- Secret redaction and runtime-only resolution.
- Webhook signature verification.
- Plugin capability enforcement.
- Plugin worker process isolation.
- No plugin override of core invariants.
- Attachment type validation.
- Request body validation.
- Log redaction.
- Rate limiting for auth and key-management endpoints before public exposure.

## 30. Testing Strategy

### 30.1 Unit Tests

- Company prefix generation.
- Agent org cycle prevention.
- Agent shortname collisions.
- Issue status side effects.
- Issue checkout conflicts and stale lock adoption.
- Goal fallback.
- Budget policy evaluation.
- Secret redaction.
- Routine variable interpolation and trigger validation.
- Plugin manifest/capability validation.
- Adapter config parsing.

### 30.2 Workflow Tests

- Render frames for every workflow with representative input.
- Run heartbeat workflow with fake adapters.
- Resume heartbeat workflow after interruption.
- Approval bridge resume.
- Routine dispatch idempotency and coalescing.
- Budget incident hard stop.
- Plugin job success/failure.
- Import preview/apply idempotency.

### 30.3 Integration Tests

- Board creates company -> CEO -> issue -> invoke -> comment -> cost.
- Agent auth reads own company and cannot cross company.
- Concurrent checkout returns exactly one winner.
- Mention comment wakes mentioned agent.
- Routine webhook validates signatures and creates issue.
- Budget hard stop pauses agent and blocks invocation.
- Approval approve/reject/request-revision/resubmit.
- Workspace close readiness blocks destructive cleanup when unsafe.
- Plugin worker crash surfaces status without crashing API.

### 30.4 E2E Tests

- Empty instance onboarding.
- Authenticated bootstrap and login.
- Company switcher and prefixed routes.
- Agent detail run transcript.
- Issue documents, attachments, and work products.
- Costs and budget incident UI.
- Routine schedule/webhook/manual run.
- Plugin install/config/page.
- Company export/import preview/apply.

## 31. Feature Inventory Coverage

`.smithers/specs/features.md` lists 298 features. The architecture maps them as follows:

- Agent management -> domain agent services, adapter factory, heartbeat workflows.
- Issue management -> issue service, checkout service, document/work-product services, execution policy workflow.
- Company/organization -> company service, access service, portability workflows, org chart rendering.
- Project/workspace -> project service, workspace workflows, runtime services.
- Routines/scheduling -> routine service, Gateway cron, routine dispatch workflow.
- Auth/access -> auth middleware, access service, Gateway auth context.
- Instance settings -> settings service and instance settings UI.
- Secrets -> secret service and runtime resolution layer.
- Plugins -> plugin registry, worker manager, host services, plugin job/webhook workflows.
- Adapters -> adapter registry and Smithers agent factory.
- Budgets/costs -> cost service, budget service, budget workflows.
- Approvals -> approval service and approval bridge.
- Goals -> goal service and goal fallback rules.
- Activity/dashboard/inbox/realtime -> event bus, activity service, dashboard aggregations, live subscriptions.
- Heartbeat runtime -> agent heartbeat workflow and run services.
- Feedback/documents/assets/skills -> corresponding domain services and background workflows.
- CLI/worktree/MCP/deployment/database/telemetry/health -> operational services and CLI/MCP adapters.

## 32. Known Risks

1. Smithers SQLite durability is ideal for local-first workflows, but multi-node cloud deployment needs a later coordination story.
2. Dynamic external adapters may not map cleanly to Smithers `AgentLike`; preserve product adapter wrappers.
3. Retrying external agent invocations can duplicate work unless idempotency is strict.
4. Plugin UI is trusted same-origin code in the first build; this must be explicit to operators.
5. One shared Smithers schema registry can become unwieldy; split workflow families if schema churn grows.
6. Real-time event duplication can occur when both domain and Smithers events describe the same transition; use event IDs and client dedupe.
7. Import/export fidelity can lag schema changes; portability tests must run against every schema migration.

