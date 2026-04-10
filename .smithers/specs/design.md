# Paperclip Clone Smithers Architecture

Date: 2026-04-10
Status: Engineering design
Inputs:

- `.smithers/specs/smithers.md`
- `.smithers/specs/prd.md`
- `.smithers/specs/features.md`
- `paperclip/` product docs, shared types, routes, services, schemas, and UI route inventory

## 1. Architecture Thesis

Build the clone as a Paperclip-compatible product shell on top of Smithers, not as a server rewrite.

The Paperclip UI is largely reusable product code. The primary engineering job is to preserve its screens, route concepts, forms, and behavioral contracts while replacing most of Paperclip's custom server and package infrastructure with Smithers primitives.

Smithers absorbs the orchestration-heavy areas: heartbeat loops, agent adapters, adapter utilities, workflow-blocking approvals, execution policy state machines, run persistence and resume, workflow events, timers/cron, plugin tool isolation, WebSocket/RPC workflow control, and MCP exposure.

The remaining product-specific work is the domain layer: companies, agents as company employees, org hierarchy, issues, projects, goals, instructions, permissions, portability, secrets, auth wiring, onboarding, budgets, cost conversion, and Paperclip-compatible `/api` JSON routes. These models live in a normal product-owned database schema with ordinary IDs, foreign keys, unique constraints, indexes, and migrations. Smithers `createSmithers()` schemas are workflow-output schemas, not product domain tables.

This split is intentional:

- Copy and adapt UI instead of recreating screens.
- Keep Paperclip-compatible DTOs where that minimizes UI changes.
- Store business entities in product-owned domain tables.
- Use Smithers output/internal tables for workflow state, retries, approvals, resumability, frame history, task attempts, run events, token usage, and lifecycle activity.
- Keep only the domain invariants that are unique to the product: company scoping, atomic issue checkout, org rules, permissions, import/export semantics, secret redaction, and user-facing compatibility.
- Workflows should call domain services for business mutations, but domain services should stay thin and avoid rebuilding Smithers capabilities.

## 2. Primary Design Decisions

1. Copy Paperclip UI code first and adapt it to a compatibility API instead of rebuilding the UI from scratch.
2. Use Smithers Gateway as the workflow control plane: RPC, WebSocket progress, cron, workflow control, workflow approvals, workflow events, and MCP.
3. Use a product Hono/HTTP API beside Gateway for Paperclip-compatible `/api` JSON routes.
4. Define product domain entities in a normal Drizzle schema or equivalent typed database layer; use `createSmithers()` only for workflow input/output schemas.
5. Do not rebuild Paperclip's adapter system. Map product agent runtime settings to Smithers built-in agents such as `ClaudeCodeAgent`, `CodexAgent`, `GeminiAgent`, and any supported custom `defineTool()`/agent extension points.
6. Do not rebuild Paperclip's heartbeat, approval, routine, event, cost, plugin-worker, route-server, MCP, or run-resume subsystems unless a product behavior has no Smithers equivalent.
7. Use stable Smithers task IDs derived from immutable domain IDs.
8. Use idempotency keys for every retryable product side effect.
9. Make the domain service layer the only path for product business mutations.
10. Prefer Smithers-native approvals, timers, workflow events, and tool sandboxing where current Smithers supports them. Keep product-owned budget/cost enforcement until Smithers has verified budget enforcement and cost events.

## 3. Runtime Overview

```text
Copied Paperclip UI / CLI / Agent / Plugin / Webhook
                |
                v
          Product Hono/HTTP API
   auth -> /api routes -> domain services
                |
       +--------+---------+
       |                  |
       v                  v
 Product Domain DB    Smithers Gateway
 pc_* tables          workflows + _smithers_*
       |                  |
       +--------+---------+
                |
                v
      Durable Instance Database
                |
                v
      Smithers Agents / Tools / Sandbox
   ClaudeCodeAgent, CodexAgent, GeminiAgent, custom tools
```

## 4. Technology Baseline

Use:

- TypeScript.
- Bun for Smithers workflow execution.
- React + Vite for the board UI, copied from Paperclip where practical.
- Product Hono/HTTP app for Paperclip-compatible `/api` JSON routes.
- Smithers Gateway for workflow RPC, cron, signals, approvals, run streams, WebSocket workflow events, and MCP.
- Drizzle or equivalent typed query layer for product domain tables.
- `createSmithers()` for workflow input/output schemas only.
- A single persistent local database for default deployments.
- Local disk storage by default, with an S3-compatible storage provider interface.
- Local encrypted secrets by default, with provider interfaces for AWS, GCP, and Vault.

The first version should be single-node and persistent-filesystem oriented. Cloud and multi-node support require a later shared-artifact and scheduler-coordination design, especially for local CLI agents and workspace files.

## 5. Code Organization

Recommended structure:

```text
src/
  ui/                         # copied/adapted Paperclip React app
  api/
    compatibility-routes/
    middleware/
    validators/
    rpc/
  domain/
    db/
      schema/
      migrations/
      client.ts
    schemas/                  # validation and DTO schemas
    services/
    policies/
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
  agents/
    factory.ts                # maps domain agent settings to Smithers built-in agents
    prompts.ts
  tools/
    registry.ts               # defineTool() wrappers and domain capability checks
  plugins/                    # only product manifest/config/UI-slot metadata
    registry.ts
    host-services.ts
  events/
    compatibility-translator.ts
  storage/
  secrets/
```

`.smithers/workflows/` can still contain developer workflows for building the product, but product runtime workflows should live in the application source tree and be registered into Gateway at startup.

### 5.1 Paperclip Code Reuse and Replacement Boundary

Reuse directly:

- `paperclip/ui` should be copied as the UI baseline.
- UI tests that assert user-visible behavior should be ported with minimal selector/client changes.
- Shared product type names and DTO shapes should be preserved where they reduce UI churn.

Replace with Smithers:

| Paperclip area                       | Smithers replacement                                                       |
| ------------------------------------ | -------------------------------------------------------------------------- |
| Heartbeat system                     | `<Loop>`, `<Timer>`, Gateway cron, durable workflow runs                   |
| Agent adapters and adapter utilities | Smithers built-in agents and agent/tool wrappers                           |
| Approval system                      | `<Approval>`, `<ApprovalGate>`, `<HumanTask>`                              |
| Execution orchestration              | `<Sequence>`, `<Parallel>`, `<Loop>`, `<Branch>`                           |
| Run persistence and resume           | Smithers SQLite durability and completed-task replay semantics             |
| Realtime events                      | Gateway WebSocket/SSE and `onProgress` events                              |
| Cost/token tracking                  | Smithers `<Aspects>` and `TokenUsageReported` events                       |
| Cron/routines                        | Gateway scheduled workflow registration                                    |
| Plugin worker sandbox                | `defineTool()` and `<Sandbox>`                                             |
| Activity log internals               | `_smithers_events` plus UI projections                                     |
| Database schema/migrations           | `createSmithers()` Zod schema registration                                 |
| Express route stack                  | Smithers `startServer()`/Gateway route support plus compatibility handlers |
| MCP server                           | Smithers MCP support                                                       |

Still build as product code:

- Domain schemas for companies, agents, org hierarchy, issues, projects, goals, secrets, instructions, permissions, and portability.
- Domain services for company scoping, auth checks, checkout, import/export, redaction, UI projections, and compatibility DTOs.
- Auth/session integration around Gateway modes.
- Domain-specific CLI onboarding commands.

## 6. Product Domain Database

### 6.1 Table Groups

The product owns normal domain tables through Drizzle or an equivalent typed database layer. These tables need ordinary `id` columns, foreign keys, unique constraints, indexes, and migrations. Smithers-generated output tables are not a safe replacement because they are keyed by workflow coordinates such as `run_id`, `node_id`, and `iteration`.

- Instance: settings, users, sessions, instance roles, board keys, CLI auth challenges.
- Access: company memberships, permission grants, invites, join requests.
- Company: companies, branding, logos, portability metadata.
- Agents: agents, API keys, config revisions, runtime settings, task sessions, wakeup requests.
- Goals: goals, project-goal links.
- Projects: projects, project workspaces, runtime services.
- Issues: issues, labels, relations, comments, read states, inbox archives, approvals, execution decisions, documents, revisions, attachments, work products.
- Runs: UI-facing run summaries, workspace operations, run log references.
- Costs: UI-facing cost summaries, finance events, budget policies, budget incidents.
- Routines: routines, routine triggers, routine runs.
- Approvals: UI-facing approval summaries, approval comments, approval links.
- Assets: assets and issue attachments.
- Secrets: company secrets and secret versions.
- Skills: company skills and skill invocation metadata.
- Plugins: plugin records, config, company settings, state, entities, jobs, webhooks, UI slots.
- Feedback: votes, traces, exports, bundles.
- Audit: activity projections only where the UI needs filters or compatibility fields.

Do not duplicate Smithers internals into product tables unless the reused Paperclip UI needs a stable compatibility DTO or query shape. For example, Smithers workflow events are a source for run lifecycle information, while the product may expose a denormalized activity feed projection.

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

Product code may read Smithers run and event data through Smithers APIs/Gateway for diagnostics and compatibility projections. Domain state must not depend on private table shape.

### 6.3 Data Ownership Rule

If the copied Paperclip UI needs to query, filter, sort, count, or join it as product data, expose a compatibility projection backed by product tables or Smithers APIs.

If Smithers needs it only to resume a workflow, validate task output, inspect attempts, or replay workflow history, store it as Smithers output/internal data.

## 7. Domain Services

Every product business mutation goes through a domain service. Workflows, compatibility routes, CLI commands, plugin host RPC, and agent-facing tools all call the same services.

Services should stay smaller than Paperclip's current server services. They enforce product invariants and prepare Smithers calls; they do not rebuild orchestration, retries, event persistence, approvals, budgets, runtime execution, plugin isolation, or cron.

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

Services enforce company scoping, authorization-independent invariants, idempotency, redaction, compatibility projections, and transaction boundaries. Smithers provides lifecycle events and durable run state; product activity rows are projections when the UI needs them.

## 8. Smithers Gateway Integration

Run one Smithers Gateway beside the product Hono/HTTP API in the same process for the first build.

Gateway responsibilities:

- Register product workflows.
- Start/resume/cancel workflow runs.
- Host cron schedules for workflow-owned timers.
- Persist approvals and signals.
- Stream workflow events.
- Resume stale or waiting workflows through supervisor logic.
- Expose MCP through Smithers when enabled.

Product API responsibilities:

- Host Paperclip-compatible `/api/*` JSON routes for the copied UI and CLI.
- Authenticate browser sessions, board keys, agent keys, and plugin calls.
- Authorize company-scoped product access.
- Validate request bodies and return Paperclip-compatible DTOs.
- Start Smithers workflows and query Smithers run/event state through Gateway/RPC where needed.

The product API may proxy or translate selected Gateway events to the copied UI. Do not assume Gateway can register arbitrary `/api/companies` or `/api/issues` routes unless a Smithers route-extension feature is added.

Registered workflow keys:

| Workflow                 | Purpose                                                                        |
| ------------------------ | ------------------------------------------------------------------------------ |
| `company.onboarding`     | Seed company, goal, CEO, starter task, instructions, optional first run        |
| `agent.heartbeat`        | Execute one agent wakeup/run                                                   |
| `agent.wakeup-drain`     | Claim queued wakeups and launch heartbeat runs                                 |
| `routine.dispatch`       | Turn a routine trigger into an issue and optional wakeup                       |
| `routine.scheduler-tick` | Evaluate due schedule triggers                                                 |
| `issue.execution-policy` | Drive review/approval stages for an issue                                      |
| `workspace.realize`      | Provision or attach execution workspace/runtime services                       |
| `workspace.close`        | Check readiness, stop services, clean up artifacts                             |
| `budget.evaluate`        | Evaluate one cost event or policy scope                                        |
| `budget.incident`        | Create approval, pause/cancel scope, resolve incident                          |
| `approval.bridge`        | Mirror Smithers workflow approvals to product approvals and resume on decision |
| `plugin.job`             | Execute one plugin job run                                                     |
| `plugin.webhook`         | Process one plugin webhook delivery                                            |
| `company.export`         | Produce a portable company package                                             |
| `company.import-preview` | Validate and preview a package                                                 |
| `company.import-apply`   | Apply an import plan                                                           |
| `feedback.export`        | Build and send redacted feedback envelopes                                     |
| `maintenance.supervise`  | Reap stale runs, resume timers, rotate maintenance jobs                        |

## 9. Workflow Schema Registry

Create one shared Smithers schema registry for workflow input/output schemas where possible:

```ts
const {
  Workflow,
  Task,
  Sequence,
  Parallel,
  Loop,
  Approval,
  Signal,
  Timer,
  smithers,
  outputs,
} = createSmithers({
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

These tables are workflow output tables keyed by run/node/iteration. They must not be used as normal company, agent, issue, project, goal, budget, or secret domain tables.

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
  requestedBy?: {
    actorType: "user" | "agent" | "system";
    actorId: string | null;
  };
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
  -> resolve runtime config and session

execute
  -> invoke Smithers AgentLike or task/tool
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
                {() =>
                  heartbeatDomain.postprocess(preflight, workspace, execution)
                }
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
- Never let Smithers retry a non-idempotent runtime invocation unless the runtime supports idempotency or the retry creates a new domain run row linked to `retryOfRunId`.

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

`agentFactory.fromAgentRecord(agent, runtimeContext)` maps product agent runtime settings to Smithers built-in agents. This is not a Paperclip-style adapter framework; it is a small compatibility mapper.

Mapping:

- `claude_local` -> `ClaudeCodeAgent`
- `codex_local` -> `CodexAgent`
- `gemini_local` -> `GeminiAgent`
- `pi_local` -> `PiAgent`
- `process` -> first-class Smithers task/tool wrapper for configured local commands
- `http` -> first-class Smithers task/tool wrapper for configured HTTP callbacks
- future or external runtimes -> Smithers custom agent/tool extension points, not a re-created adapter package

Factory responsibilities:

- Resolve model.
- Resolve system prompt and instruction bundle.
- Inject company/project/issue env.
- Resolve secret refs only for runtime.
- Apply tool allowlist.
- Apply timeout and retry policy.
- Apply session ID and session params when supported.
- Return structured usage and session updates.
- Translate Smithers token usage and progress events into UI-compatible run summaries.

Do not serialize raw secret values into Smithers prompts, events, outputs, frames, or activity details.

## 13. Agent Runtime Compatibility

Do not port `packages/adapters/`, `packages/adapter-utils/`, or `server/adapters/` as architectural layers.

Runtime compatibility is a translation problem:

- Product agent records keep user-facing settings such as runtime type, model, instructions, session preferences, permissions, env bindings, workspace policy, and budget policy.
- The agent factory converts those settings to Smithers agent/task configuration.
- Smithers built-in agents own command invocation, streaming, cancellation, usage extraction, session handling, retry semantics, and diagnostics.
- Smithers `onProgress` and token usage events become run transcript and cost projections for the copied UI.
- Only runtimes that Smithers does not support should receive a thin wrapper, and that wrapper must target Smithers agent/tool interfaces rather than the old Paperclip adapter interface.

The compatibility layer may keep Paperclip runtime enum values in DTOs so copied UI code and reusable tests need minimal changes.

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

Smithers owns durable approval waits through `<Approval>`, `<ApprovalGate>`, and related human-task primitives. The product owns only approval policy, permissions, and UI-compatible projections.

There are two approval kinds:

- Domain-only approvals: hire requests, budget overrides, general board requests not blocking a Smithers run.
- Workflow-blocking approvals: a Smithers run must wait for a human decision.

Bridge pattern:

1. Workflow mounts `<Approval>`, `<ApprovalGate>`, or `<HumanTask>` with a redacted payload.
2. Smithers persists the pending approval.
3. Board UI lists product approvals.
4. Compatibility projection exposes Paperclip-style approval rows and links.
5. Board decision resolves the Smithers approval or sends the Smithers signal through the approval service.
6. Smithers resumes.
7. Workflow finalizes product side effects.

All approval payloads are redacted before persistence.

## 17. Budget Enforcement

Budget enforcement is product-owned for the first build. Current Smithers `TokenUsageReported` events report token fields, not product cost, and current `<Aspects>` metadata should be treated as advisory until engine enforcement and cost events are verified. Product budget records, cost conversion, hard stops, incidents, and budget override flows remain domain service/workflow responsibilities.

Budget enforcement has two product checkpoints.

### 17.1 Pre-Invocation

Before a heartbeat run starts external work:

- Load company, agent, and project budget policies.
- Aggregate current window spend.
- If any hard-stop policy is already exceeded, block invocation.
- Mark wakeup skipped or failed with budget metadata.

### 17.2 Post-Usage Event

After usage is recorded:

- Consume Smithers token usage events and runtime usage metadata.
- Convert tokens/usage to product cost using product-owned pricing tables or runtime-provided cost data when trusted.
- Create UI-facing cost projection and optional finance event.
- Evaluate policies.
- Create or update incidents.
- Pause affected company, project, or agent.
- Cancel active work for the paused scope when configured.
- Create budget override approval when required.
- Publish activity and live events.

Smithers `<Aspects>` can be recorded as workflow metadata for future enforcement, but release behavior must not depend on it until tests prove the engine carries and enforces it through task execution.

## 18. Routines

Routines are domain records. Smithers executes dispatch.

### 18.1 Schedule Triggers

Use Gateway cron triggers for routine dispatch where possible:

- `gateway.register("routine.<id>", routine.dispatch, { schedule })` for stable enabled schedules.
- A maintenance workflow reconciles changed schedules, disabled routines, missed schedules, and catch-up policy.
- Runtime dispatch still uses a product routine record so the UI can edit schedules and view recent runs.

Do not port Paperclip's cron loop. Gateway cron is the scheduler.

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
- Runtime managed.
- Cloud sandbox.

Implementation:

- `workspace.realize` provisions or attaches a workspace before agent execution.
- Use Smithers `<Worktree>` for git-worktree isolation when the work itself is Smithers-native.
- Use product workspace records for agent-driven local CLI runs so the UI can inspect and close them.
- Runtime services are product records tied to project workspace, execution workspace, issue, run, or agent.
- Service start/stop operations are queued, logged, and recoverable.
- `workspace.close` checks dirty files, untracked files, ahead/behind status, linked open issues, runtime services, and destructive action safety before cleanup.

## 20. Plugins

Plugins are instance-wide extensions managed by product metadata and Smithers tool/sandbox primitives.

### 20.1 Management

Plugin manager:

- Installs from npm or local path.
- Validates manifest.
- Validates capabilities.
- Stores manifest snapshot.
- Manages status.
- Manages config.
- Supports enable, disable, reload, upgrade, downgrade, uninstall.
- Registers tools through `defineTool()`.
- Runs isolated work through Smithers `<Sandbox>` when isolation is required.
- Captures plugin status and logs from Smithers/tool execution events.

### 20.2 Tool, Sandbox, and Host RPC

Do not port Paperclip's plugin worker manager as the default architecture. Use Smithers `defineTool()` for custom tools and `<Sandbox>` for isolated execution. A worker process is only needed for a plugin compatibility case that cannot run as a Smithers tool or sandboxed task.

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
- Invokes a registered tool or sandboxed task.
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

Expose a product-oriented compatibility API for the copied Paperclip UI, CLI, agents, and plugins. Implement it as a product Hono/HTTP app beside Smithers Gateway. Gateway currently exposes workflow control routes such as health/metrics/RPC/webhooks and WebSocket RPC; it should not be treated as an arbitrary `/api/*` route host unless that feature is upstreamed.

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
- Agent runtime settings.
- Plugins.
- Instance settings.
- MCP exposure through Smithers when enabled.

Routes do:

- Authenticate actor.
- Authorize actor against company/scope.
- Validate request body.
- Call a thin domain service or start Smithers workflow.
- Return Paperclip-compatible product DTOs where that lets copied UI code remain unchanged.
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
- Local JWT for Smithers agent subprocesses or tools that call back into product APIs.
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

Use Gateway WebSocket/SSE and Smithers `onProgress` events as the realtime source. Add only a compatibility translator for the copied UI event shapes.

Event translator maps:

- Smithers run started/finished/failed -> heartbeat run status events.
- Smithers node output -> live transcript chunks.
- Smithers approval requested/decided -> approval badge events.
- Smithers token usage -> cost update events.
- Smithers lifecycle event -> activity feed projection.
- Agent status change -> agent status live event.
- Issue update/comment -> issue live event.
- Plugin tool/sandbox failure -> plugin live event.

Events are company-scoped except instance-level settings/plugin events. Clients subscribe by company prefix/ID and authenticated actor scope.

## 25. UI Architecture

The board UI should be copied from `paperclip/ui` as the starting point. Preserve component structure, route concepts, and tests where possible, then adapt data clients to the Smithers-backed compatibility API and Gateway live streams.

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
- Instance settings: general, heartbeats, experimental, plugins, runtimes.
- Plugin pages/settings.
- Auth, board claim, CLI auth, invite landing.
- Design/UX test pages if needed for development.

UI principles:

- Prefer preserving Paperclip UI behavior over redesigning surfaces.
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
- Manage agent runtime settings and plugins.
- Worktree init/reseed/env.

MCP server:

- Use Smithers MCP support, such as `smithers --mcp`, rather than porting `packages/mcp-server/`.
- Expose selected product and workflow operations as tools.
- Provide company/agent/issue context to clients.
- Use the same auth and domain services.
- Do not expose raw secrets.
- Map long-running operations to Smithers workflow runs.

## 27. Observability

Persist:

- Product activity projections where needed for UI filters.
- Heartbeat run summary projections.
- Run log references and excerpts.
- Workspace operation logs.
- Plugin status/log projections.
- Smithers events, frames, attempts, and tool calls.
- Smithers token/cost events and product finance projections.
- Feedback traces when enabled.

Expose:

- Health endpoint.
- Dependency health checks.
- Dev server status.
- Metrics endpoint.
- Run transcript view.
- Plugin health diagnostics.
- Agent runtime diagnostics.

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
- Orphaned runtime subprocesses.
- Detached process warnings.
- Wakeup request claims.
- Workspace operation recovery.
- Plugin tool/sandbox recovery.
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
- Plugin tool/sandbox isolation.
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
- Runtime config parsing.

### 30.2 Workflow Tests

- Render frames for every workflow with representative input.
- Run heartbeat workflow with a fake Smithers agent.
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
- Plugin tool or sandbox failure surfaces status without crashing Gateway.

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

`.smithers/specs/features.md` lists the current feature inventory. The architecture maps it as follows:

- Agent management -> domain agent services, Smithers agent factory, heartbeat workflows.
- Issue management -> issue service, checkout service, document/work-product services, execution policy workflow.
- Company/organization -> company service, access service, portability workflows, org chart rendering.
- Project/workspace -> project service, workspace workflows, runtime services.
- Routines/scheduling -> routine service, Gateway cron, routine dispatch workflow.
- Auth/access -> auth middleware, access service, Gateway auth context.
- Instance settings -> settings service and instance settings UI.
- Secrets -> secret service and runtime resolution layer.
- Plugins -> plugin metadata, host services, Smithers `defineTool()`, `<Sandbox>`, plugin job/webhook workflows.
- Agent runtimes -> Smithers built-in agents plus thin runtime compatibility mapping.
- Budgets/costs -> product policy schemas, Smithers `<Aspects>`, token/cost event projections, budget workflows.
- Approvals -> product approval policy/projections and Smithers `<Approval>`/`<ApprovalGate>`/`<HumanTask>`.
- Goals -> goal service and goal fallback rules.
- Activity/dashboard/inbox/realtime -> Smithers events, compatibility projections, dashboard aggregations, Gateway live subscriptions.
- Heartbeat runtime -> agent heartbeat workflow and run services.
- Feedback/documents/assets/skills -> corresponding domain services and background workflows.
- CLI/worktree/MCP/deployment/database/telemetry/health -> operational services and Smithers MCP/tool registration.

## 32. Known Risks

1. Smithers SQLite durability is ideal for local-first workflows, but multi-node cloud deployment needs a later coordination story.
2. Some Paperclip runtime enum values may not have first-class Smithers agents yet; support them with thin Smithers-compatible wrappers only when product compatibility requires it.
3. Retrying external agent invocations can duplicate work unless idempotency is strict.
4. Plugin UI is trusted same-origin code in the first build; this must be explicit to operators.
5. One shared Smithers schema registry can become unwieldy; split workflow families if schema churn grows.
6. Real-time event duplication can occur when both domain and Smithers events describe the same transition; use event IDs and client dedupe.
7. Import/export fidelity can lag schema changes; portability tests must run against every product schema evolution.
