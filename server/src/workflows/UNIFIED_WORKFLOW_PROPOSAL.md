# Unified Smithers Workflow Proposal

## Goal

Consolidate Paperclip's Smithers orchestration behind one canonical workflow tree, while preserving the behavior of the existing branches:

- `agent.heartbeat`
- `routine.dispatch`
- `routine.scheduler-tick`
- `approval.bridge`
- `budget.evaluate`
- `issue.execution-policy`

There are also company portability workflow files (`company.export`, `company.import-preview`, `company.import-apply`) that exist in `server/src/workflows/` but are not currently registered in `index.ts`. They can be added as admin branches later, but they should not drive the first consolidation because they are outside the active Gateway surface.

The recommended target is one public Gateway key, for example `paperclip.unified`, whose input is a typed trigger envelope. The root workflow normalizes the trigger, routes it through a flat decision table, and mounts exactly one branch of Smithers work.

## Current Architecture

```text
server/src/workflows/index.ts
|
+-- gateway.register("agent.heartbeat", agentHeartbeat)
|   |
|   +-- Workflow "agent.heartbeat"
|       |
|       +-- TryCatchFinally
|           |
|           +-- preflight
|           +-- optional checkout
|           +-- optional execute agent
|           +-- postprocess or blocked postprocess
|           +-- catch handle-error
|
+-- gateway.register("routine.dispatch", routineDispatch)
|   |
|   +-- Workflow "routine.dispatch"
|       |
|       +-- dispatch routine by companyId/routineId/source/payload
|
+-- gateway.register("routine.scheduler-tick", routineSchedulerTick, { schedule: "* * * * *" })
|   |
|   +-- Workflow "routine.scheduler-tick"
|       |
|       +-- dispatchDueScheduleTriggers()
|
+-- routineService.registerActiveScheduleTriggers(gateway, routineSchedulerTick)
|   |
|   +-- gateway.register("routine.<triggerId>", routineSchedulerTick, { schedule: trigger.cron_expression })
|       |
|       +-- same Workflow "routine.scheduler-tick"
|           |
|           +-- scans all due schedule triggers, not only this trigger
|
+-- gateway.register("approval.bridge", approvalBridge)
|   |
|   +-- Workflow "approval.bridge"
|       |
|       +-- Smithers <Approval id="wait-for-decision">
|       +-- sync-decision to product approvals table
|
+-- gateway.register("budget.evaluate", budgetEvaluate)
|   |
|   +-- Workflow "budget.evaluate"
|       |
|       +-- budgetService.evaluate(companyId, costEventId)
|
+-- gateway.register("issue.execution-policy", issueExecutionPolicy)
    |
    +-- Workflow "issue.execution-policy"
        |
        +-- initialize
        +-- Loop execution-policy-stages
            |
            +-- prepare-stage
            +-- review stage: WaitForEvent issue.execution-decision
            +-- approval stage: <Approval>
            +-- apply-decision
```

Important current properties:

- All workflows already share one `createSmithers` registry in `schemas.ts`.
- Gateway registration, cron scheduling, and caller inputs are split across workflow names.
- API call sites currently invoke `agent.heartbeat` and `issue.execution-policy` directly through `invokeWorkflowRun`.
- Routine manual runs currently call `routineService.dispatchRoutine` directly, while scheduled runs use Smithers through `routine.scheduler-tick`.
- `approval.bridge` and `budget.evaluate` are registered, but no active call sites were found in the API/domain search.

## Proposed Unified Architecture

```text
Gateway
|
+-- gateway.register("paperclip.unified", paperclipUnified, { schedule: "* * * * *" })
    |
    +-- Workflow "paperclip.unified"
        |
        +-- route.normalize
        |   |
        |   +-- accepts a typed trigger envelope or legacy-shaped input
        |   +-- produces route name, trigger kind, source metadata, payload
        |
        +-- route.dispatch
            |
            +-- DecisionTable or ClassifyAndRoute
                |
                +-- agent.heartbeat branch
                |   |
                |   +-- preflight -> checkout -> execute -> postprocess
                |
                +-- routine.dispatch branch
                |   |
                |   +-- dispatch one routine trigger
                |
                +-- routine.schedulerTick branch
                |   |
                |   +-- scan due schedule triggers
                |
                +-- approval.bridge branch
                |   |
                |   +-- durable Approval -> sync product DB
                |
                +-- budget.evaluate branch
                |   |
                |   +-- evaluate budget policies
                |
                +-- issue.executionPolicy branch
                    |
                    +-- initialize -> Loop stages -> Signal or Approval -> apply decision
```

The root workflow should not become one giant function. Consolidate the public orchestration boundary, then keep the current business logic in branch components or internal Subflows. That gives one workflow tree from Gateway's perspective without losing local ownership boundaries.

Recommended input envelope:

```ts
type PaperclipTriggerKind =
  | "timer"
  | "assignment"
  | "webhook"
  | "manual"
  | "cron"
  | "api"
  | "cost_event"
  | "approval"
  | "signal";

type PaperclipRouteName =
  | "agent.heartbeat"
  | "routine.dispatch"
  | "routine.schedulerTick"
  | "approval.bridge"
  | "budget.evaluate"
  | "issue.executionPolicy"
  | "company.export"
  | "company.importPreview"
  | "company.importApply";

type PaperclipUnifiedInput = {
  route?: PaperclipRouteName;
  trigger: {
    kind: PaperclipTriggerKind;
    source?: string;
    detail?: string | null;
    idempotencyKey?: string | null;
    legacyWorkflow?: string | null;
  };
  payload: Record<string, unknown>;
};
```

Prefer explicit `route` from trusted server call sites. Use classification only as a compatibility layer for legacy inputs, webhook adapters, or future external event envelopes.

## JSX Pseudocode

This is implementation-shaped pseudocode. The exact `DecisionTable` and `ClassifyAndRoute` prop names should track the Smithers runtime API, but the tree shape is the intended architecture.

```tsx
/** @jsxImportSource smithers-orchestrator */
import {
  Approval,
  ClassifyAndRoute,
  ContinueAsNew,
  DecisionTable,
  Signal,
  Subflow,
  TryCatchFinally,
} from "smithers-orchestrator";
import {
  Workflow,
  Task,
  Sequence,
  Loop,
  Branch,
  smithers,
  outputs,
} from "./schemas.js";

type RouteOutput = {
  name: PaperclipRouteName;
  triggerKind: PaperclipTriggerKind;
  source: string | null;
  detail: string | null;
  idempotencyKey: string | null;
  payload: Record<string, unknown>;
};

export default smithers((ctx: any) => {
  const route = ctx.outputMaybe(outputs.workflowRoute, { nodeId: "route.normalize" }) as RouteOutput | undefined;

  return (
    <Workflow name="paperclip.unified">
      <Task id="route.normalize" output={outputs.workflowRoute}>
        {() => normalizePaperclipRoute(ctx.input, ctx.auth)}
      </Task>

      {route ? (
        <DecisionTable
          id="route.dispatch"
          value={route.name}
          default={
            <Task id="route.unsupported" output={outputs.runResult}>
              {{
                status: "failed",
                summary: `Unsupported Paperclip workflow route: ${route.name}`,
                costCents: 0,
                error: `Unsupported route: ${route.name}`,
              }}
            </Task>
          }
          rules={[
            {
              when: "agent.heartbeat",
              then: (
                <Subflow
                  id="flow.agent-heartbeat"
                  workflow={AgentHeartbeatFlow}
                  input={route.payload}
                  output={outputs.runResult}
                  mode="inline"
                />
              ),
            },
            {
              when: "routine.dispatch",
              then: (
                <Subflow
                  id="flow.routine-dispatch"
                  workflow={RoutineDispatchFlow}
                  input={route.payload}
                  output={outputs.routineDispatch}
                  mode="inline"
                />
              ),
            },
            {
              when: "routine.schedulerTick",
              then: (
                <Subflow
                  id="flow.routine-scheduler-tick"
                  workflow={RoutineSchedulerTickFlow}
                  input={route.payload}
                  output={outputs.routineDispatch}
                  mode="inline"
                />
              ),
            },
            {
              when: "approval.bridge",
              then: (
                <Subflow
                  id="flow.approval-bridge"
                  workflow={ApprovalBridgeFlow}
                  input={route.payload}
                  output={outputs.runResult}
                  mode="inline"
                />
              ),
            },
            {
              when: "budget.evaluate",
              then: (
                <Subflow
                  id="flow.budget-evaluate"
                  workflow={BudgetEvaluateFlow}
                  input={route.payload}
                  output={outputs.budgetResult}
                  mode="inline"
                />
              ),
            },
            {
              when: "issue.executionPolicy",
              then: (
                <Subflow
                  id="flow.issue-execution-policy"
                  workflow={IssueExecutionPolicyFlow}
                  input={route.payload}
                  output={outputs.runResult}
                  mode="inline"
                />
              ),
            },
          ]}
        />
      ) : null}
    </Workflow>
  );
});
```

The branch Subflows can initially preserve the current workflow logic almost verbatim. The main required code movement is converting public workflow files into internal workflow exports or branch components and namespacing node ids.

```tsx
const AgentHeartbeatFlow = smithers((ctx: any) => {
  const input = ctx.input as HeartbeatInput;
  const preflight = ctx.outputMaybe(outputs.preflight, { nodeId: "heartbeat.preflight" });
  const checkout = ctx.outputMaybe(outputs.checkout, { nodeId: "heartbeat.checkout" });
  const execution = ctx.outputMaybe(outputs.execution, { nodeId: "heartbeat.execute" });

  const checkoutRequired = Boolean(preflight && !preflight.blocked && preflight.issueId);
  const checkoutReady = !checkoutRequired || checkout?.acquired === true;
  const checkoutFailed = Boolean(checkoutRequired && checkout && !checkout.acquired);
  const shouldExecute = Boolean(preflight && !preflight.blocked && checkoutReady);
  const shouldFinalizeWithoutExecution = Boolean(preflight?.blocked || checkoutFailed);

  return (
    <Workflow name="paperclip.unified.agent-heartbeat">
      <TryCatchFinally
        try={
          <Sequence>
            <Task id="heartbeat.preflight" output={outputs.preflight}>
              {() => runHeartbeatPreflight(ctx.runId, input)}
            </Task>

            <Branch
              if={Boolean(preflight && !preflight.blocked && preflight.issueId)}
              then={
                <Task id="heartbeat.checkout" output={outputs.checkout}>
                  {() => checkoutHeartbeatIssue(ctx.runId, input, preflight)}
                </Task>
              }
            />

            <Branch
              if={shouldExecute}
              then={
                <Task
                  id="heartbeat.execute"
                  output={outputs.execution}
                  agent={agentForHeartbeat(input, preflight)}
                  timeoutMs={preflight?.timeoutMs}
                >
                  {buildHeartbeatPrompt(input, preflight, checkout)}
                </Task>
              }
            />

            <Branch
              if={shouldFinalizeWithoutExecution || Boolean(execution)}
              then={
                <Task id="heartbeat.postprocess" output={outputs.runResult}>
                  {() => postprocessHeartbeat(ctx.runId, input, preflight, checkout, execution)}
                </Task>
              }
            />
          </Sequence>
        }
        catch={(error: unknown) => (
          <Task id="heartbeat.handle-error" output={outputs.runResult}>
            {() => handleHeartbeatError(ctx.runId, input, error)}
          </Task>
        )}
      />
    </Workflow>
  );
});
```

Routine dispatch remains a small compute branch:

```tsx
const RoutineDispatchFlow = smithers((ctx: any) => {
  const input = ctx.input as RoutineDispatchInput;

  return (
    <Workflow name="paperclip.unified.routine-dispatch">
      <Task id="routine.dispatch" output={outputs.routineDispatch}>
        {() => dispatchRoutineAndReturnOutput(input)}
      </Task>
    </Workflow>
  );
});

const RoutineSchedulerTickFlow = smithers(() => (
  <Workflow name="paperclip.unified.routine-scheduler-tick">
    <Task id="routine.scheduler-tick" output={outputs.routineDispatch}>
      {() => dispatchDueRoutineSchedulesAndReturnOutput()}
    </Task>
  </Workflow>
));
```

Approval bridge remains a durable Smithers approval branch:

```tsx
const ApprovalBridgeFlow = smithers((ctx: any) => {
  const input = ctx.input as ApprovalBridgeInput;
  const decision = ctx.outputMaybe(outputs.approvalDecision, { nodeId: "approval.wait-for-decision" });

  return (
    <Workflow name="paperclip.unified.approval-bridge">
      <Sequence>
        <Approval
          id="approval.wait-for-decision"
          output={outputs.approvalDecision}
          request={{
            title: input.title,
            summary: input.description || "",
            metadata: { approvalId: input.approvalId, type: input.type },
          }}
          onDeny="continue"
        />

        <Branch
          if={Boolean(decision)}
          then={
            <Task id="approval.sync-decision" output={outputs.runResult}>
              {() => syncApprovalDecisionToProductDb(input, decision)}
            </Task>
          }
        />
      </Sequence>
    </Workflow>
  );
});
```

Issue execution policy is the best candidate to adopt typed `Signal` in place of the raw `WaitForEvent`, because the current branch manually parses JSON out of `runResult.summary`.

```tsx
const IssueExecutionPolicyFlow = smithers((ctx: any) => {
  const input = ctx.input as IssueExecutionPolicyInput;
  const initialized = ctx.outputMaybe(outputs.runResult, { nodeId: "policy.initialize" });
  const prepared = ctx.latest(outputs.runResult, "policy.prepare-stage");
  const applied = ctx.latest(outputs.runResult, "policy.apply-decision");
  const stage = parseStageSnapshot(prepared?.summary);
  const terminal = parseTerminal(applied?.summary) || stage?.terminal === true;

  return (
    <Workflow name="paperclip.unified.issue-execution-policy">
      <Sequence>
        <Task id="policy.initialize" output={outputs.runResult}>
          {() => initializeIssueExecutionPolicy(ctx.runId, input)}
        </Task>

        <Branch
          if={Boolean(initialized)}
          then={
            <Loop id="policy.stages" until={terminal} maxIterations={25} onMaxReached="fail">
              <Sequence>
                <Task id="policy.prepare-stage" output={outputs.runResult}>
                  {() => prepareIssueExecutionStage(ctx.runId, ctx.iteration, input)}
                </Task>

                <Branch
                  if={stage?.stageType === "review" && Boolean(stage.stageId)}
                  then={
                    <Signal
                      id={`policy.review-decision.${stage?.stageId}`}
                      schema={outputs.executionDecision}
                      async
                    >
                      {(decision) => (
                        <Task id="policy.apply-decision" output={outputs.runResult}>
                          {() => applyReviewDecision(input, stage, decision)}
                        </Task>
                      )}
                    </Signal>
                  }
                />

                <Branch
                  if={stage?.stageType === "approval" && Boolean(stage.stageId)}
                  then={
                    <Approval
                      id={`policy.approval.${stage?.stageId}`}
                      output={outputs.approvalDecision}
                      request={issuePolicyApprovalRequest(input, stage)}
                      onDeny="continue"
                    />
                  }
                />

                <Branch
                  if={stage?.stageType === "approval"}
                  then={
                    <Task id="policy.apply-decision" output={outputs.runResult}>
                      {() => applyApprovalDecision(input, stage)}
                    </Task>
                  }
                />
              </Sequence>
            </Loop>
          }
        />
      </Sequence>
    </Workflow>
  );
});
```

If Paperclip wants a single long-lived event receiver instead of one run per trigger, wrap the same router in a loop that waits for typed trigger signals and continues as new periodically:

```tsx
export const PaperclipEventPump = smithers((ctx: any) => {
  const iteration = ctx.iteration ?? 0;

  return (
    <Workflow name="paperclip.unified.event-pump">
      <Loop id="paperclip.trigger-loop" until={false} maxIterations={500} onMaxReached="return-last">
        <Signal id="paperclip.trigger" schema={outputs.paperclipTrigger} async>
          {(trigger) => <RoutePaperclipTrigger trigger={trigger} />}
        </Signal>

        {iteration > 0 && iteration % 250 === 0 ? (
          <ContinueAsNew state={{ lastIteration: iteration }} />
        ) : null}
      </Loop>
    </Workflow>
  );
});
```

This should be considered optional. The current product data model has meaningful per-trigger run ids, heartbeat run rows, approvals, and cost records. A one-run-per-trigger root workflow preserves those semantics better than a single eternal event pump.

## Smithers Primitives To Use

| Primitive | Use in unified design | Why |
|---|---|---|
| `<Task>` | Route normalization, service calls, DB synchronization, preflight, checkout, postprocess | Existing workflows are mostly compute tasks with durable outputs. Keep this pattern. |
| `<DecisionTable>` | Top-level route dispatch by `route.name` | Replaces nested route branches with one auditable rule table. This is the best fit for deterministic workflow names. |
| `<ClassifyAndRoute>` | Compatibility layer for untrusted or legacy raw trigger shapes | Useful when the caller cannot provide `route`; otherwise explicit route is safer and easier to test. |
| `<Branch>` | Step-level gating inside branches | Preserve render-driven conditional behavior such as "only execute after preflight" and "only wait for approval for approval stages." |
| `<Subflow>` | Internal branch boundaries | Lets each existing workflow become an internal child with its own retry/resume boundary. Use `mode="inline"` for a single mounted tree; use `mode="childRun"` only if run history isolation is more important than strict single-tree semantics. |
| `<Signal>` | Typed external decisions and optional event pump | Replace raw review `WaitForEvent` parsing with typed decision payloads. Optionally receive external trigger events in a long-running workflow. |
| `<Approval>` | Approval bridge and issue execution approval stages | Already maps directly to Smithers durable human approval. Keep it. |
| `<Loop>` | Issue execution policy stages, optional event pump | Current policy workflow already needs repeated stages. The event pump variant needs a loop to process multiple signals. |
| `<ContinueAsNew>` | Optional long-running event pump or unbounded poller | Prevents unbounded Smithers history if Paperclip runs a daemon-like trigger receiver. |
| `<TryCatchFinally>` | Agent heartbeat branch | Preserve cleanup semantics that release issue locks, mark wakeups failed, and update agent status on errors. |

## Trigger Routing

| Trigger type | Current entry | Unified envelope | Unified branch |
|---|---|---|---|
| Timer heartbeat | A caller invokes `agent.heartbeat` with `source: "timer"` or creates a wakeup request that later becomes a heartbeat | `{ route: "agent.heartbeat", trigger: { kind: "timer", detail }, payload: HeartbeatInput }` | `agent.heartbeat` |
| Assignment | `issueService` and `routineService` create `wakeup_requests` with `source: "assignment"` | `{ route: "agent.heartbeat", trigger: { kind: "assignment", detail: "system" }, payload: HeartbeatInput }` | `agent.heartbeat` |
| Manual agent wakeup | API inserts `wakeup_requests` or directly invokes heartbeat with `source: "on_demand"` | `{ route: "agent.heartbeat", trigger: { kind: "manual", detail }, payload: HeartbeatInput }` | `agent.heartbeat` |
| Manual routine run | API currently calls `routineService.dispatchRoutine` directly | `{ route: "routine.dispatch", trigger: { kind: "manual", idempotencyKey }, payload: RoutineDispatchInput }` | `routine.dispatch` |
| Routine webhook | Public routine endpoint validates trigger/signature, then dispatches routine | `{ route: "routine.dispatch", trigger: { kind: "webhook", source: "routine" }, payload: RoutineDispatchInput }` | `routine.dispatch` |
| Routine API trigger | Routine dispatch source supports `"api"` | `{ route: "routine.dispatch", trigger: { kind: "api", idempotencyKey }, payload: RoutineDispatchInput }` | `routine.dispatch` |
| Cron schedule tick | Gateway currently registers `routine.scheduler-tick` every minute and also registers `routine.<triggerId>` with the same tick workflow | No explicit input needed for the global tick: `ctx.auth.triggeredBy === "cron:gateway"` and empty payload normalize to `routine.schedulerTick` | `routine.schedulerTick` |
| Targeted routine cron | Current `cron.add` calls do not pass static input, so targeted cron keys cannot identify a trigger unless Gateway supports static cron input | Prefer one global `routine.schedulerTick` branch that scans due triggers. If static cron input is available, use `{ route: "routine.dispatch", trigger: { kind: "cron" }, payload: { triggerId, routineId, source: "schedule" } }` | `routine.schedulerTick` or `routine.dispatch` |
| Approval request | `approval.bridge` registered separately | `{ route: "approval.bridge", trigger: { kind: "approval" }, payload: ApprovalBridgeInput }` | `approval.bridge` |
| Budget cost event | `budget.evaluate` registered separately | `{ route: "budget.evaluate", trigger: { kind: "cost_event" }, payload: BudgetEvalInput }` | `budget.evaluate` |
| Issue execution policy | API invokes `issue.execution-policy` after issue state transitions | `{ route: "issue.executionPolicy", trigger: { kind: "manual" or "assignment" }, payload: IssueExecutionPolicyInput }` | `issue.executionPolicy` |
| Issue review decision | API currently sends Gateway approval decisions or event payloads for execution policy | Send a typed `Signal` to the waiting policy run: `signalName: "policy.review-decision"`, `correlationId: issueId:stageId` | Existing `issue.executionPolicy` run resumes |

Routing should be explicit from trusted server code. The normalizer can still support legacy shapes:

```ts
function normalizePaperclipRoute(input: unknown, auth: unknown): RouteOutput {
  if (isUnifiedEnvelope(input)) return fromUnifiedEnvelope(input);

  if (looksLikeHeartbeatInput(input)) {
    return route("agent.heartbeat", heartbeatTriggerKind(input.source), input);
  }

  if (looksLikeRoutineDispatchInput(input)) {
    return route("routine.dispatch", routineTriggerKind(input.source), input);
  }

  if (looksLikeApprovalBridgeInput(input)) {
    return route("approval.bridge", "approval", input);
  }

  if (looksLikeBudgetEvalInput(input)) {
    return route("budget.evaluate", "cost_event", input);
  }

  if (looksLikeIssueExecutionPolicyInput(input)) {
    return route("issue.executionPolicy", "manual", input);
  }

  if (isGatewayCron(auth) && isEmptyInput(input)) {
    return route("routine.schedulerTick", "cron", {});
  }

  throw new Error("Unable to classify Paperclip workflow trigger");
}
```

## Migration Path

1. Add route schemas in `schemas.ts`.
   - Add `workflowRoute`.
   - Add typed signal schemas such as `paperclipTrigger` and `executionDecision` if adopting `Signal`.
   - Keep existing output schemas intact so branch logic can move without output migrations.

2. Create `paperclip-unified.workflow.tsx`.
   - Implement `route.normalize`.
   - Mount the route table.
   - Move existing workflows into internal branch functions or internal `Subflow` exports.
   - Prefix node ids by branch, for example `heartbeat.preflight`, `routine.dispatch`, `policy.prepare-stage`.

3. Register the unified workflow.
   - Add `gateway.register("paperclip.unified", paperclipUnified, { schedule: "* * * * *" })`.
   - Initially keep old registrations as compatibility aliases while callers migrate.

4. Convert call sites to the envelope.
   - `agents.ts`: replace `workflow: "agent.heartbeat"` with `workflow: "paperclip.unified"` and heartbeat envelope.
   - `issues.ts`: replace `workflow: "issue.execution-policy"` with `workflow: "paperclip.unified"` and policy envelope.
   - Routine manual/API/webhook paths: choose whether to keep direct service calls or route all routine execution through Smithers. For full consolidation, route them through `paperclip.unified`.

5. Simplify routine cron.
   - Prefer one `paperclip.unified` schedule that runs `routine.schedulerTick`.
   - Remove per-trigger `gateway.register("routine.<triggerId>", routineSchedulerTick, ...)` unless Gateway supports static cron input for targeted dispatch.
   - Keep product-level `next_run_at` and `idempotencyKey` as the source of routine catch-up/coalescing correctness.

6. Migrate issue review events to typed `Signal`.
   - Replace `WaitForEvent` plus `runResult.summary` JSON parsing with `Signal` using an `executionDecision` schema.
   - Keep correlation as `${issueId}:${stageId}`.

7. Drain old waiting runs before removing old keys.
   - Do not delete `approval.bridge` or `issue.execution-policy` registrations while old runs may be waiting on approvals/events.
   - Query Smithers runs for `waiting-approval`, `waiting-event`, and `waiting-timer` statuses by workflow name.
   - Remove old registrations only after the old waiting runs finish or are explicitly cancelled/migrated.

8. Optional later: add company portability branches.
   - Since company import/export workflows are currently not registered, add them only after the active runtime workflows are stable.

## Tradeoffs

Benefits:

- One public workflow key gives API callers, Gateway auth, run creation, and observability a consistent entry point.
- Trigger metadata becomes uniform across timer, assignment, webhook, manual, API, cron, approval, and budget events.
- Cross-cutting concerns such as budget checks, auth checks, idempotency, logging, and future `Aspects` can sit at the root.
- `DecisionTable` makes top-level routing easier to review than nested `Branch` trees.
- Internal `Subflow` boundaries preserve most of the existing workflow code shape.

Costs and risks:

- The unified workflow becomes a higher-blast-radius module. A route normalization bug can block unrelated work.
- Node ids must be namespaced. Current ids such as `preflight`, `dispatch`, `evaluate`, and `apply-decision` are too generic for a shared tree.
- Run history changes. Existing dashboards and queries may rely on workflow names like `agent.heartbeat`; they will need to read `route.name` from unified route output or metadata.
- Cron has a practical limitation: the Smithers reference documents schedules on workflow keys, not static per-cron input. That favors one global scheduler tick unless Gateway supports input on cron rows.
- Inline Subflows satisfy the single-tree goal but can make one run's history large. Child-run Subflows improve isolation but move away from strict "one tree" semantics.
- Long-running `Signal` event pumps are attractive architecturally, but they would collapse many business events into one durable run. That conflicts with current per-heartbeat run ids, cost rows, and approval tracking unless redesigned carefully.

## Recommendation

Use a one-run-per-trigger unified workflow first:

```text
paperclip.unified
  -> normalize trigger
  -> DecisionTable route
  -> inline Subflow branch
```

Do not start with a single eternal event pump. Keep `Signal` for typed external decisions inside long-running branches, especially issue execution policy. Add a `Loop` plus `ContinueAsNew` event pump only if the product later needs a durable centralized event receiver and is willing to change run identity semantics.

The first implementation should be mostly mechanical: add the root router, prefix node ids, wrap existing logic as internal Subflows, migrate call sites to the trigger envelope, then retire old Gateway registrations after old waiting runs drain.
