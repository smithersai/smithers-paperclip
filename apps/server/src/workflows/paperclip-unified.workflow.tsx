/** @jsxImportSource smithers-orchestrator */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  Approval,
  ContinueAsNew,
  Kanban,
  MergeQueue,
  Parallel,
  Poller,
  Saga,
  Signal,
  Timer,
  TryCatchFinally,
  Worktree,
  type AgentLike,
} from "smithers-orchestrator";
import { resolveConfig } from "../config.js";
import { fromAgentRecord } from "../agents/factory.js";
import {
  applyRuntimeSessionHint,
  loadRuntimeSessionHint,
  persistRuntimeSessionProjection,
  projectHeartbeatRunSession,
  runtimeTaskKey,
} from "../agents/runtime-session.js";
import { getSqlite } from "../domain/db/client.js";
import { issueService } from "../domain/services/issue-service.js";
import { agentInstructionService } from "../domain/services/agent-instruction-service.js";
import { budgetService } from "../domain/services/budget-service.js";
import { secretService } from "../domain/services/secret-service.js";
import { pluginRegistryService } from "../plugins/registry.js";
import {
  portabilityService,
  type CollisionStrategy,
  type PortabilityInclude,
} from "../domain/services/portability-service.js";
import { redactSensitiveFields } from "../domain/services/redaction.js";
import { paperclipProductToolNames, registerTools } from "../tools/registry.js";
import {
  heartbeatTaskMemoryConfig,
  recallHeartbeatMemoryForPrompt,
  rememberHeartbeatExecution,
} from "../agents/memory.js";
import { Workflow, Task, Sequence, Branch, smithers, outputs } from "./schemas.js";

export type PaperclipTriggerKind =
  | "timer"
  | "assignment"
  | "webhook"
  | "manual"
  | "cron"
  | "api"
  | "cost_event"
  | "approval"
  | "signal"
  | "system";

export type PaperclipRouteName =
  | "agent.heartbeat"
  | "issue.create"
  | "issue.update"
  | "issue.checkout"
  | "issue.executionPolicy"
  | "agent.create"
  | "company.create"
  | "routine.dispatch"
  | "routine.schedulerTick"
  | "approval.bridge"
  | "approval.decide"
  | "budget.evaluate"
  | "company.export"
  | "company.importPreview"
  | "company.importApply";

export type PaperclipUnifiedInput = {
  route?: PaperclipRouteName | string;
  trigger?: {
    kind?: PaperclipTriggerKind | string;
    source?: string | null;
    detail?: string | null;
    idempotencyKey?: string | null;
    legacyWorkflow?: string | null;
  };
  payload?: Record<string, unknown>;
};

export type RouteOutput = {
  name: PaperclipRouteName;
  triggerKind: PaperclipTriggerKind;
  source: string | null;
  detail: string | null;
  idempotencyKey: string | null;
  payload: Record<string, unknown>;
};

type HeartbeatInput = {
  companyId: string;
  agentId: string;
  issueId?: string | null;
  source: "timer" | "assignment" | "on_demand" | "automation";
  triggerDetail?: string | null;
  reason?: string | null;
  wakeupRequestId?: string | null;
};

type RoutineDispatchInput = {
  companyId: string;
  routineId: string;
  triggerId?: string | null;
  source: "schedule" | "webhook" | "api" | "manual";
  payload?: Record<string, unknown>;
  idempotencyKey?: string | null;
  createdStatus?: string;
};

type ApprovalBridgeInput = {
  companyId: string;
  approvalId: string;
  type: string;
  title: string;
  description?: string;
  payload?: Record<string, unknown>;
};

type ApprovalDecisionInput = {
  companyId: string;
  approvalId: string;
  approved?: boolean;
  status?: "approved" | "rejected" | "revision_requested" | "pending";
  note?: string | null;
  decidedBy?: string | null;
};

type BudgetEvalInput = {
  companyId: string;
  costEventId?: string | null;
};

type IssueExecutionPolicyInput = {
  companyId: string;
  issueId: string;
  actorType?: string | null;
  actorId?: string | null;
  actorAgentId?: string | null;
  actorUserId?: string | null;
};

type IssueMutationInput = {
  companyId: string;
  issueId?: string;
  actorType?: string | null;
  actorId?: string | null;
  actorAgentId?: string | null;
  actorUserId?: string | null;
  data?: Record<string, any>;
} & Record<string, any>;

type AgentCreateInput = {
  companyId: string;
  instanceDir?: string;
  actorType?: string | null;
  actorId?: string | null;
  data?: Record<string, any>;
} & Record<string, any>;

type CompanyCreateInput = {
  actorType?: string | null;
  actorId?: string | null;
  data?: Record<string, any>;
} & Record<string, any>;

type CompanyExportInput = {
  companyId: string;
  include?: PortabilityInclude;
};

type CompanyImportPreviewInput = {
  package?: unknown;
  packageData?: unknown;
  targetCompanyId?: string;
  target?: {
    companyId?: string;
  };
  collisionStrategy?: CollisionStrategy;
};

type CompanyImportApplyInput = CompanyImportPreviewInput & {
  target?: {
    companyId?: string;
    newCompanyName?: string;
  };
  newCompanyName?: string;
  include?: PortabilityInclude;
  enableImportedTimers?: boolean;
  actorId?: string | null;
};

type StageSnapshot = {
  terminal: boolean;
  status: "none" | "idle" | "pending" | "changes_requested" | "completed";
  stageId: string | null;
  stageIndex: number | null;
  stageType: "review" | "approval" | null;
  participantType: "agent" | "user" | null;
  participantId: string | null;
  approvalId: string | null;
  approvalNodeId: string | null;
  approvalIteration: number | null;
};

type ExecutionStageType = "review" | "approval";
type ExecutionOutcome = "approved" | "changes_requested";
type PrincipalType = "agent" | "user";

type ExecutionPrincipal = {
  type: PrincipalType;
  agentId: string | null;
  userId: string | null;
};

type ExecutionParticipant = ExecutionPrincipal & {
  id: string;
};

type ExecutionStage = {
  id: string;
  type: ExecutionStageType;
  approvalsNeeded: 1;
  participants: ExecutionParticipant[];
};

type ExecutionPolicy = {
  mode: "normal" | "auto";
  commentRequired: boolean;
  stages: ExecutionStage[];
};

type ExecutionState = {
  status: "idle" | "pending" | "changes_requested" | "completed";
  currentStage: string | null;
  currentStageId: string | null;
  currentStageIndex: number | null;
  currentStageType: ExecutionStageType | null;
  currentParticipant: ExecutionPrincipal | null;
  returnAssignee: ExecutionPrincipal | null;
  completedStages: string[];
  completedStageIds: string[];
  lastDecision: ExecutionOutcome | null;
  lastDecisionId: string | null;
  lastDecisionOutcome: ExecutionOutcome | null;
  workflowRunId?: string | null;
  currentApprovalId?: string | null;
  approvalNodeId?: string | null;
  approvalIteration?: number | null;
};

type ExecutionActor = {
  actorType?: string | null;
  actorId?: string | null;
  agentId?: string | null;
  userId?: string | null;
  runId?: string | null;
};

type CronField = {
  raw: string;
  wildcard: boolean;
  values: Set<number>;
};

type ParsedCron = {
  minute: CronField;
  hour: CronField;
  dayOfMonth: CronField;
  month: CronField;
  dayOfWeek: CronField;
};

const ROUTINE_CATCH_UP_CAP = Number.parseInt(process.env.ROUTINE_CATCH_UP_CAP ?? "5", 10) || 5;
const routineSchemaEnsured = new WeakSet<object>();
const paperclipProductTools = registerTools();
const baseHeartbeatAllowTools = [
  "read",
  "write",
  "edit",
  "grep",
  "bash",
];

function heartbeatAllowTools(): string[] {
  const pluginToolNames = Object.keys(pluginRegistryService.runtimeToolMapSync());
  return Array.from(new Set([...baseHeartbeatAllowTools, ...paperclipProductToolNames, ...pluginToolNames]));
}

export default smithers((ctx: any) => {
  const route = ctx.outputMaybe(outputs.workflowRoute, { nodeId: "route" }) as RouteOutput | undefined;

  return (
    <Workflow name="paperclip.unified">
      <Task id="route" output={outputs.workflowRoute}>
        {() => classifyTrigger(ctx.input, ctx.auth)}
      </Task>

      {route ? (
        <DecisionTable
          default={
            <Task id="route.unsupported" output={outputs.runResult}>
              {() => ({
                status: "failed" as const,
                summary: `Unsupported Paperclip workflow route: ${route.name}`,
                costCents: 0,
                error: `Unsupported route: ${route.name}`,
              })}
            </Task>
          }
          rules={[
            { when: route.name === "agent.heartbeat", then: <HeartbeatBranch ctx={ctx} input={route.payload as HeartbeatInput} /> },
            { when: route.name === "issue.create", then: <IssueCreateBranch ctx={ctx} input={route.payload as IssueMutationInput} /> },
            { when: route.name === "issue.update", then: <IssueUpdateBranch ctx={ctx} input={route.payload as IssueMutationInput} /> },
            { when: route.name === "issue.checkout", then: <IssueCheckoutBranch ctx={ctx} input={route.payload as IssueMutationInput} /> },
            { when: route.name === "issue.executionPolicy", then: <IssueExecutionPolicyBranch ctx={ctx} input={route.payload as IssueExecutionPolicyInput} /> },
            { when: route.name === "agent.create", then: <AgentCreateBranch input={route.payload as AgentCreateInput} /> },
            { when: route.name === "company.create", then: <CompanyCreateBranch input={route.payload as CompanyCreateInput} /> },
            { when: route.name === "routine.dispatch", then: <RoutineDispatchBranch input={route.payload as RoutineDispatchInput} /> },
            { when: route.name === "routine.schedulerTick", then: <RoutineSchedulerTickBranch ctx={ctx} /> },
            { when: route.name === "approval.bridge", then: <ApprovalBridgeBranch ctx={ctx} input={route.payload as ApprovalBridgeInput} /> },
            { when: route.name === "approval.decide", then: <ApprovalDecisionBranch input={route.payload as ApprovalDecisionInput} /> },
            { when: route.name === "budget.evaluate", then: <BudgetEvaluateBranch input={route.payload as BudgetEvalInput} /> },
            { when: route.name === "company.export", then: <CompanyExportBranch input={route.payload as CompanyExportInput} /> },
            { when: route.name === "company.importPreview", then: <CompanyImportPreviewBranch input={route.payload as CompanyImportPreviewInput} /> },
            { when: route.name === "company.importApply", then: <CompanyImportApplyBranch ctx={ctx} input={route.payload as CompanyImportApplyInput} /> },
          ]}
        />
      ) : null}
    </Workflow>
  );
});

function DecisionTable(props: { rules: Array<{ when: boolean; then: any }>; default?: any }) {
  let fallback = props.default ?? null;
  for (let index = props.rules.length - 1; index >= 0; index -= 1) {
    const rule = props.rules[index];
    fallback = <Branch if={rule.when} then={rule.then} else={fallback} />;
  }
  return fallback;
}

function HeartbeatBranch({ ctx, input }: { ctx: any; input: HeartbeatInput }) {
  const agentStatusCheck = ctx.outputMaybe(outputs.heartbeatPreflightCheck, { nodeId: "hb.preflight.agent-status" });
  const budgetCheck = ctx.outputMaybe(outputs.heartbeatPreflightCheck, { nodeId: "hb.preflight.budget" });
  const wakePolicyCheck = ctx.outputMaybe(outputs.heartbeatPreflightCheck, { nodeId: "hb.preflight.wake-policy" });
  const concurrencyCheck = ctx.outputMaybe(outputs.heartbeatPreflightCheck, { nodeId: "hb.preflight.concurrency" });
  const preflightChecksReady = Boolean(agentStatusCheck && budgetCheck && wakePolicyCheck && concurrencyCheck);
  const preflight = ctx.outputMaybe(outputs.preflight, { nodeId: "hb.preflight" });
  const checkout = ctx.outputMaybe(outputs.checkout, { nodeId: "hb.checkout" });
  const execution = ctx.outputMaybe(outputs.execution, { nodeId: "hb.execute" });
  const checkoutRequired = Boolean(preflight && !preflight.blocked && preflight.issueId);
  const checkoutReady = !checkoutRequired || checkout?.acquired === true;
  const checkoutFailed = Boolean(checkoutRequired && checkout && !checkout.acquired);
  const shouldExecute = Boolean(preflight && !preflight.blocked && checkoutReady);
  const shouldFinalizeWithoutExecution = Boolean(preflight?.blocked || checkoutFailed);
  const executionAgent = preflight
    ? attachProductTools(fromAgentRecord({
        runtimeType: preflight.runtimeType,
        runtimeConfig: preflight.runtimeConfig,
        name: input.agentId,
      }))
    : null;
  const worktreeSpec = shouldExecute ? heartbeatWorktreeSpec(input, preflight) : null;
  const executionTask = shouldExecute && executionAgent ? (
    <Task
      key="hb.execute"
      id="hb.execute"
      output={outputs.execution}
      agent={executionAgent}
      allowTools={heartbeatAllowTools()}
      timeoutMs={preflight.timeoutMs}
      retries={heartbeatRuntimeRetries(preflight.runtimeType, preflight.runtimeConfig)}
      memory={heartbeatTaskMemoryConfig({
        companyId: input.companyId,
        agentId: input.agentId,
        issueId: preflight.issueId,
        source: input.source,
      })}
      meta={{
        budgetAspect: {
          companyId: input.companyId,
          agentId: input.agentId,
          projectId: preflight.projectId,
          hardStopCheckedAt: new Date().toISOString(),
        },
      }}
    >
      {buildHeartbeatPrompt(ctx.runId, input, preflight, checkout)}
    </Task>
  ) : null;

  return (
    <TryCatchFinally
      try={
        <Sequence>
          <Parallel id="hb.preflight.checks" maxConcurrency={4}>
            <Task key="hb.preflight.agent-status" id="hb.preflight.agent-status" output={outputs.heartbeatPreflightCheck}>
              {() => checkHeartbeatAgentStatusInline(input)}
            </Task>
            <Task key="hb.preflight.budget" id="hb.preflight.budget" output={outputs.heartbeatPreflightCheck}>
              {() => checkHeartbeatBudgetInline(input)}
            </Task>
            <Task key="hb.preflight.wake-policy" id="hb.preflight.wake-policy" output={outputs.heartbeatPreflightCheck}>
              {() => checkHeartbeatWakePolicyInline(input)}
            </Task>
            <Task key="hb.preflight.concurrency" id="hb.preflight.concurrency" output={outputs.heartbeatPreflightCheck}>
              {() => checkHeartbeatConcurrencyInline(input)}
            </Task>
          </Parallel>

          {preflightChecksReady ? (
            <Task key="hb.preflight" id="hb.preflight" output={outputs.preflight}>
              {() => runHeartbeatPreflight(ctx.runId, input, {
                agentStatus: agentStatusCheck,
                budget: budgetCheck,
                wakePolicy: wakePolicyCheck,
                concurrency: concurrencyCheck,
              })}
            </Task>
          ) : null}

          {preflight && !preflight.blocked && preflight.issueId ? (
            <Task key="hb.checkout" id="hb.checkout" output={outputs.checkout}>
              {() => checkoutHeartbeatIssue(ctx.runId, input, preflight)}
            </Task>
          ) : null}

          {executionTask && worktreeSpec ? (
            <Worktree
              id="hb.worktree"
              path={worktreeSpec.path}
              branch={worktreeSpec.branch}
              baseBranch={worktreeSpec.baseBranch}
            >
              {executionTask}
            </Worktree>
          ) : executionTask}

          {shouldFinalizeWithoutExecution ? (
            <Task key="hb.postprocess-blocked" id="hb.postprocess" output={outputs.runResult}>
              {() => postprocessBlockedHeartbeat(ctx.runId, input, preflight, checkout, checkoutFailed)}
            </Task>
          ) : execution ? (
            <Task key="hb.postprocess" id="hb.postprocess" output={outputs.runResult}>
              {() => postprocessExecutedHeartbeat(ctx.runId, input, preflight, checkout, execution)}
            </Task>
          ) : null}
        </Sequence>
      }
      catch={(error: any) => (
        <Task id="hb.error" output={outputs.runResult}>
          {() => handleHeartbeatError(ctx.runId, input, error, preflight)}
        </Task>
      )}
    />
  );
}

function RoutineDispatchBranch({ input }: { input: RoutineDispatchInput }) {
  const dispatchTask = (
    <Task id="routine.dispatch" output={outputs.routineDispatch}>
      {() => {
        const result = dispatchRoutineInline(input);
        return {
          issueId: result.issueId,
          issueIdentifier: result.issueIdentifier,
          coalesced: result.coalesced,
          wakeupQueued: result.wakeupQueued,
        };
      }}
    </Task>
  );
  const coalesceIfActive = routineDispatchConcurrencyPolicy(input) === "coalesce_if_active";

  return (
    <TryCatchFinally
      try={
        coalesceIfActive ? (
          <MergeQueue id="routine.dispatch.coalesce" maxConcurrency={1}>
            {dispatchTask}
          </MergeQueue>
        ) : dispatchTask
      }
      catch={() => (
        <Task id="routine.dispatch-error" output={outputs.routineDispatch}>
          {() => ({ issueId: "", issueIdentifier: "", coalesced: false, wakeupQueued: false })}
        </Task>
      )}
    />
  );
}

function routineDispatchConcurrencyPolicy(
  input: RoutineDispatchInput,
): "coalesce_if_active" | "always_enqueue" | "skip_if_active" {
  try {
    ensureRoutineSchedulingSchema();
    const row = getSqlite()
      .prepare("SELECT concurrency_policy FROM routines WHERE id = ? AND company_id = ?")
      .get(input.routineId, input.companyId) as { concurrency_policy?: string | null } | undefined;
    return normalizeRoutineConcurrencyPolicy(row?.concurrency_policy);
  } catch {
    return "coalesce_if_active";
  }
}

function normalizeRoutineConcurrencyPolicy(
  value: unknown,
): "coalesce_if_active" | "always_enqueue" | "skip_if_active" {
  return value === "always_enqueue" || value === "skip_if_active" || value === "coalesce_if_active"
    ? value
    : "coalesce_if_active";
}

function RoutineSchedulerTickBranch({ ctx }: { ctx: any }) {
  const poll = ctx.latest(outputs.routineSchedulerPoll, "routine.scheduler-poller-check");
  return (
    <Sequence>
      <Poller
        id="routine.scheduler-poller"
        check={() => pollDueScheduleTriggersInline()}
        checkOutput={outputs.routineSchedulerPoll}
        maxAttempts={10}
        backoff="exponential"
        intervalMs={250}
        onTimeout="return-last"
      >
        Check the next due routine trigger and stop once no due trigger remains.
      </Poller>

      {poll ? (
        <Task id="routine.scheduler-tick" output={outputs.routineDispatch}>
          {() => ({
            issueId: poll.lastIssueId,
            issueIdentifier: poll.lastIssueIdentifier,
            coalesced: poll.coalesced > 0,
            wakeupQueued: poll.wakeupQueued > 0,
          })}
        </Task>
      ) : null}

      <Timer id="routine.cooldown" duration="30s" />
    </Sequence>
  );
}

function ApprovalBridgeBranch({ ctx, input }: { ctx: any; input: ApprovalBridgeInput }) {
  const decision = ctx.outputMaybe(outputs.approvalDecision, { nodeId: "approval.wait-for-decision" });
  return (
    <Sequence>
      <Approval
        id="approval.wait-for-decision"
        output={outputs.approvalDecision}
        request={{
          title: input.title,
          summary: input.description || "",
          metadata: { approvalId: input.approvalId, type: input.type, companyId: input.companyId },
        }}
        onDeny="continue"
      />

      <Task id="approval.sync-decision" output={outputs.runResult} skipIf={!decision}>
        {() => syncApprovalDecision(input, decision)}
      </Task>
    </Sequence>
  );
}

function ApprovalDecisionBranch({ input }: { input: ApprovalDecisionInput }) {
  return (
    <Task id="approval.decide" output={outputs.runResult}>
      {() => decideProductApproval(input)}
    </Task>
  );
}

function BudgetEvaluateBranch({ input }: { input: BudgetEvalInput }) {
  return (
    <Task id="budget.evaluate" output={outputs.budgetResult}>
      {() => {
        const result = evaluateBudgetInline(input.companyId, input.costEventId ?? null);
        const incident = result.incidents[0];
        if (!incident) {
          return {
            breached: false,
            scope: "company",
            scopeId: input.companyId,
            observed: 0,
            threshold: 0,
            incidentId: null,
          };
        }
        return {
          breached: true,
          scope: incident.scope,
          scopeId: incident.scopeId,
          observed: incident.currentSpend,
          threshold: incident.threshold,
          incidentId: incident.id,
        };
      }}
    </Task>
  );
}

function IssueExecutionPolicyBranch({ ctx, input }: { ctx: any; input: IssueExecutionPolicyInput }) {
  const initialized = ctx.outputMaybe(outputs.runResult, { nodeId: "policy.initialize" });
  const stage = initialized ? currentExecutionPolicyStageSnapshot(input.companyId, input.issueId) : null;
  const stageTicket = stage && !stage.terminal && stage.stageId
    ? { id: stage.stageId, ...stage }
    : null;
  const stagePreparedNodeId = stageTicket
    ? `policy.stages-${stage?.stageType === "approval" ? "approve" : "review"}-${stageTicket.id}`
    : null;
  const stagePrepared = stagePreparedNodeId
    ? ctx.outputMaybe(outputs.runResult, { nodeId: stagePreparedNodeId })
    : undefined;
  const reviewNodeId = stage?.stageType === "review" && stage.stageId
    ? `policy.review-decision-${stage.stageId}`
    : null;
  const approvalNodeId = stage?.stageType === "approval" && stage.stageId
    ? stage.approvalNodeId ?? `policy.approval-${stage.stageId}`
    : null;
  const reviewDecision = stagePrepared && reviewNodeId
    ? ctx.outputMaybe(outputs.executionDecision, { nodeId: reviewNodeId })
    : undefined;
  const approvalDecision = stagePrepared && approvalNodeId
    ? ctx.outputMaybe(outputs.approvalDecision, { nodeId: approvalNodeId })
    : undefined;
  const policyProgress = executionPolicyProgress(input.companyId, input.issueId);
  const shouldContinueLongPolicy = Boolean(
    policyProgress.stageCount > 10 &&
      policyProgress.remainingStageCount > 1 &&
      (reviewDecision?.outcome === "approved" || approvalDecision?.approved === true),
  );

  return (
    <Sequence>
      <Task id="policy.initialize" output={outputs.runResult}>
        {() => {
          const result = startExecutionPolicyInline(input.companyId, input.issueId, {
            workflowRunId: ctx.runId,
            actor: workflowActor(input),
          });
          return {
            status: result ? "succeeded" as const : "failed" as const,
            summary: JSON.stringify(result?.snapshot ?? { terminal: true, status: "none" }),
            costCents: 0,
            error: result ? null : "Issue not found",
          };
        }}
      </Task>

      {initialized && stageTicket ? (
        <Kanban
          id="policy.stages"
          columns={[
            {
              name: "review",
              agent: executionPolicyStageAgent("review", ctx, input),
              output: outputs.runResult,
              task: { skipIf: stage?.stageType !== "review" },
            },
            {
              name: "approve",
              agent: executionPolicyStageAgent("approval", ctx, input),
              output: outputs.runResult,
              task: { skipIf: stage?.stageType !== "approval" },
            },
          ]}
          useTickets={() => [stageTicket]}
          maxConcurrency={1}
          maxIterations={1}
        />
      ) : null}

      {stagePrepared && stage?.stageType === "review" && stage.stageId && reviewNodeId ? (
        <Signal
          id={reviewNodeId}
          schema={outputs.executionDecision}
          correlationId={`${input.issueId}:${stage.stageId}`}
          onTimeout="fail"
        />
      ) : null}

      {reviewDecision && stage?.stageId ? (
        <Task id={`policy.apply-decision-${stage.stageId}`} output={outputs.runResult}>
          {() => {
            const result = recordExecutionDecisionInline(input.companyId, input.issueId, {
              outcome: reviewDecision.outcome,
              note: reviewDecision.note,
              actor: {
                actorType: reviewDecision.actorType ?? "agent",
                actorId: reviewDecision.actorId ?? reviewDecision.actorAgentId ?? reviewDecision.actorUserId ?? null,
                agentId: reviewDecision.actorAgentId ?? null,
                userId: reviewDecision.actorUserId ?? null,
                runId: ctx.runId,
              },
            });
            return {
              status: "succeeded" as const,
              summary: JSON.stringify(result?.snapshot ?? { terminal: true, status: "none" }),
              costCents: 0,
              error: null,
            };
          }}
        </Task>
      ) : null}

      {stagePrepared && stage?.stageType === "approval" && stage.stageId && approvalNodeId ? (
        <Approval
          id={approvalNodeId}
          output={outputs.approvalDecision}
          request={{
            title: "Approve issue completion",
            summary: "Execution policy approval is required before the issue can move to done.",
            metadata: {
              companyId: input.companyId,
              issueId: input.issueId,
              stageId: stage.stageId,
              approvalId: stage.approvalId,
              participantType: stage.participantType,
              participantId: stage.participantId,
            },
          }}
          onDeny="continue"
        />
      ) : null}

      {approvalDecision && stage?.stageId ? (
        <Task id={`policy.apply-decision-${stage.stageId}`} output={outputs.runResult}>
          {() => {
            const result = recordExecutionDecisionInline(input.companyId, input.issueId, {
              outcome: approvalDecision.approved ? "approved" : "changes_requested",
              note: approvalDecision.note ?? (approvalDecision.approved ? "Approved" : "Changes requested"),
              actor: {
                actorType: "user",
                actorId: approvalDecision.decidedBy ?? stage.participantId ?? null,
                agentId: stage.participantType === "agent" ? stage.participantId : null,
                userId: stage.participantType === "user" ? stage.participantId : approvalDecision.decidedBy ?? null,
                runId: ctx.runId,
              },
            });
            return {
              status: "succeeded" as const,
              summary: JSON.stringify(result?.snapshot ?? { terminal: true, status: "none" }),
              costCents: 0,
              error: null,
            };
          }}
        </Task>
      ) : null}

      {shouldContinueLongPolicy ? (
        <ContinueAsNew
          state={{
            route: "issue.executionPolicy",
            companyId: input.companyId,
            issueId: input.issueId,
            stageCount: policyProgress.stageCount,
            completedStageCount: policyProgress.completedStageCount + 1,
            lastStageId: stage?.stageId ?? null,
          }}
        />
      ) : null}
    </Sequence>
  );
}

function IssueCreateBranch({ ctx, input }: { ctx: any; input: IssueMutationInput }) {
  return (
    <Task id="issue.create" output={outputs.entityResult}>
      {() => {
        const issue = createIssueInline(input.companyId, mutationData(input), workflowActorFromMutation(input), ctx.runId);
        return entityResult("issue", issue?.id ?? null, issue, issue ? null : "Issue was not created");
      }}
    </Task>
  );
}

function IssueUpdateBranch({ ctx, input }: { ctx: any; input: IssueMutationInput }) {
  return (
    <Task id="issue.update" output={outputs.entityResult}>
      {() => {
        const issueId = String(input.issueId ?? input.id ?? "");
        const issue = updateIssueInline(input.companyId, issueId, mutationData(input), workflowActorFromMutation(input), ctx.runId);
        return entityResult("issue", issue?.id ?? null, issue, issue ? null : "Issue not found");
      }}
    </Task>
  );
}

function IssueCheckoutBranch({ ctx, input }: { ctx: any; input: IssueMutationInput }) {
  return (
    <Task id="issue.checkout" output={outputs.entityResult}>
      {() => {
        const issueId = String(input.issueId ?? input.id ?? "");
        const result = checkoutIssueInline(input.companyId, issueId, {
          runId: String(input.runId ?? ctx.runId),
          agentKey: asString(input.agentKey) ?? input.actorAgentId ?? null,
          agentId: asString(input.agentId) ?? asString(input.agentAssigneeId) ?? asString(input.assigneeAgentId) ?? input.actorAgentId ?? null,
          expectedStatuses: Array.isArray(input.expectedStatuses) ? input.expectedStatuses.map(String) : undefined,
        });
        return entityResult("issue", result.issue?.id ?? issueId, result, result.success ? null : result.message);
      }}
    </Task>
  );
}

function AgentCreateBranch({ input }: { input: AgentCreateInput }) {
  return (
    <Task id="agent.create" output={outputs.entityResult}>
      {() => {
        const agent = createAgentInline(input.companyId, mutationData(input), {
          actorType: input.actorType ?? "system",
          actorId: input.actorId ?? "workflow",
          instanceDir: input.instanceDir,
        });
        return entityResult("agent", agent?.id ?? null, agent, agent ? null : "Agent was not created");
      }}
    </Task>
  );
}

function CompanyCreateBranch({ input }: { input: CompanyCreateInput }) {
  return (
    <Task id="company.create" output={outputs.entityResult}>
      {() => {
        const company = createCompanyInline(mutationData(input), {
          actorType: input.actorType ?? "system",
          actorId: input.actorId ?? "workflow",
        });
        return entityResult("company", company?.id ?? null, company, company ? null : "Company was not created");
      }}
    </Task>
  );
}

function CompanyExportBranch({ input }: { input: CompanyExportInput }) {
  return (
    <Task id="company.export" output={outputs.exportPackage}>
      {() => {
        const packageData = portabilityService.exportCompany(input.companyId, { include: input.include });
        return {
          companyId: input.companyId,
          packageData: JSON.stringify(packageData),
          fileCount: portabilityService.estimateFileCount(packageData),
        };
      }}
    </Task>
  );
}

function CompanyImportPreviewBranch({ input }: { input: CompanyImportPreviewInput }) {
  return (
    <Task id="company.import-preview" output={outputs.importPreview}>
      {() => {
        const preview = portabilityService.previewImport(input);
        return {
          valid: preview.valid,
          warnings: preview.warnings,
          entityCounts: preview.entityCounts,
        };
      }}
    </Task>
  );
}

function CompanyImportApplyBranch({ ctx, input }: { ctx: any; input: CompanyImportApplyInput }) {
  return (
    <Saga
      id="company.import-apply.saga"
      onFailure="compensate-and-fail"
      steps={[
        {
          id: "baseline",
          action: (
            <Task id="company.import-baseline" output={outputs.entityResult}>
              {() => importRollbackBaseline(input)}
            </Task>
          ),
          compensation: (
            <Task id="company.import-baseline-compensation" output={outputs.runResult}>
              {() => ({ status: "succeeded" as const, summary: "Import baseline retained", costCents: 0, error: null })}
            </Task>
          ),
        },
        {
          id: "apply",
          action: (
            <Task id="company.import-apply" output={outputs.companyImportApply}>
              {() => {
                const result = portabilityService.importApply(input);
                return {
                  valid: result.valid,
                  companyId: result.company?.id ?? null,
                  summary: result.valid ? "Company import applied" : "Company import failed",
                  data: JSON.stringify(result),
                };
              }}
            </Task>
          ),
          compensation: (
            <Task id="company.import-rollback" output={outputs.runResult}>
              {() => rollbackCompanyImport(ctx, input)}
            </Task>
          ),
        },
        {
          id: "verify",
          action: (
            <Task id="company.import-verify" output={outputs.runResult}>
              {() => verifyCompanyImportApply(ctx)}
            </Task>
          ),
          compensation: (
            <Task id="company.import-verify-compensation" output={outputs.runResult}>
              {() => ({ status: "succeeded" as const, summary: "Import verification rolled back", costCents: 0, error: null })}
            </Task>
          ),
        },
      ]}
    />
  );
}

function importRollbackBaseline(input: CompanyImportApplyInput) {
  const targetCompanyId = input.targetCompanyId ?? input.target?.companyId ?? null;
  const baseline = {
    targetCompanyId,
    ids: targetCompanyId ? importEntityIdSnapshot(targetCompanyId) : {},
  };
  return entityResult("company_import_baseline", targetCompanyId, baseline, null);
}

function verifyCompanyImportApply(ctx: any) {
  const apply = ctx.outputMaybe(outputs.companyImportApply, { nodeId: "company.import-apply" });
  if (!apply) throw new Error("Import apply output was not produced");
  if (!apply.valid) throw new Error(apply.summary || "Company import failed");
  return {
    status: "succeeded" as const,
    summary: apply.summary,
    costCents: 0,
    error: null,
  };
}

function rollbackCompanyImport(ctx: any, _input: CompanyImportApplyInput) {
  const baseline = ctx.outputMaybe(outputs.entityResult, { nodeId: "company.import-baseline" });
  const apply = ctx.outputMaybe(outputs.companyImportApply, { nodeId: "company.import-apply" });
  const baselineData = parseJson(baseline?.data) ?? {};
  const applyData = parseJson(apply?.data) ?? {};
  const companyId = asString(apply?.companyId) ?? asString(applyData?.company?.id);
  if (!companyId) {
    return { status: "succeeded" as const, summary: "No imported company entities to roll back", costCents: 0, error: null };
  }

  rollbackCreatedImportEntities(companyId, parseImportBaselineIds(baselineData.ids), applyData?.company?.action === "created");
  return {
    status: "succeeded" as const,
    summary: `Rolled back created entities for import into ${companyId}`,
    costCents: 0,
    error: null,
  };
}

const importRollbackTables = [
  "routine_triggers",
  "routine_runs",
  "routines",
  "execution_decisions",
  "work_products",
  "comments",
  "issue_relations",
  "issue_labels",
  "issues",
  "project_workspaces",
  "projects",
  "goals",
  "wakeup_requests",
  "activity_events",
  "agents",
  "company_skills",
  "labels",
];

function importEntityIdSnapshot(companyId: string) {
  const snapshot: Record<string, string[]> = {};
  for (const table of importRollbackTables) {
    const columns = tableColumns(table);
    if (!columns.has("id") || !columns.has("company_id")) continue;
    const rows = getSqlite().prepare(`SELECT id FROM ${table} WHERE company_id = ?`).all(companyId) as Array<{ id: string }>;
    snapshot[table] = rows.map((row) => row.id);
  }
  return snapshot;
}

function parseImportBaselineIds(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {};
  const parsed: Record<string, string[]> = {};
  for (const [table, ids] of Object.entries(value)) {
    if (Array.isArray(ids)) parsed[table] = ids.filter((id): id is string => typeof id === "string");
  }
  return parsed;
}

function rollbackCreatedImportEntities(companyId: string, baselineIds: Record<string, string[]>, companyCreated: boolean) {
  const db = getSqlite();
  const rollback = db.transaction(() => {
    for (const table of importRollbackTables) {
      deleteRowsCreatedAfterBaseline(table, companyId, companyCreated ? [] : baselineIds[table] ?? []);
    }
    if (companyCreated) {
      db.prepare("DELETE FROM companies WHERE id = ?").run(companyId);
    }
  });
  rollback();
}

function deleteRowsCreatedAfterBaseline(table: string, companyId: string, keepIds: string[]) {
  const columns = tableColumns(table);
  if (!columns.has("id") || !columns.has("company_id")) return;
  if (keepIds.length === 0) {
    getSqlite().prepare(`DELETE FROM ${table} WHERE company_id = ?`).run(companyId);
    return;
  }
  const placeholders = keepIds.map(() => "?").join(", ");
  getSqlite()
    .prepare(`DELETE FROM ${table} WHERE company_id = ? AND id NOT IN (${placeholders})`)
    .run(companyId, ...keepIds);
}

export function normalizePaperclipWorkflowRoute(input: unknown, auth?: { triggeredBy?: string } | null): RouteOutput {
  return classifyTrigger(input, auth);
}

function classifyTrigger(input: unknown, auth?: { triggeredBy?: string } | null): RouteOutput {
  const record = isRecord(input) ? input as PaperclipUnifiedInput & Record<string, unknown> : {};
  const envelopePayload = isRecord(record.payload) ? record.payload as Record<string, unknown> : undefined;
  const explicitRoute = normalizeRouteName(asString(record.route) ?? asString(record.workflow));
  if (explicitRoute) {
    const payload = envelopePayload ?? stripEnvelopeFields(record);
    return {
      name: explicitRoute,
      triggerKind: normalizeTriggerKind(record.trigger?.kind) ?? inferTriggerKind(explicitRoute, record.trigger?.source ?? record.source),
      source: asString(record.trigger?.source) ?? asString(record.source) ?? null,
      detail: asString(record.trigger?.detail) ?? asString(record.triggerDetail) ?? null,
      idempotencyKey: asString(record.trigger?.idempotencyKey) ?? asString(record.idempotencyKey) ?? null,
      payload,
    };
  }

  const legacyWorkflow = normalizeRouteName(asString(record.trigger?.legacyWorkflow));
  if (legacyWorkflow) {
    return {
      name: legacyWorkflow,
      triggerKind: normalizeTriggerKind(record.trigger?.kind) ?? inferTriggerKind(legacyWorkflow, record.source),
      source: asString(record.source) ?? null,
      detail: asString(record.triggerDetail) ?? null,
      idempotencyKey: asString(record.idempotencyKey) ?? null,
      payload: envelopePayload ?? stripEnvelopeFields(record),
    };
  }

  if (isGatewayCron(auth) && Object.keys(record).length === 0) {
    return route("routine.schedulerTick", "cron", {});
  }
  if (looksLikeHeartbeatInput(record)) {
    return route("agent.heartbeat", heartbeatTriggerKind(record.source), record);
  }
  if (looksLikeRoutineDispatchInput(record)) {
    return route("routine.dispatch", routineTriggerKind(record.source), record);
  }
  if (looksLikeApprovalBridgeInput(record)) {
    return route("approval.bridge", "approval", record);
  }
  if (looksLikeBudgetInput(record)) {
    return route("budget.evaluate", "cost_event", record);
  }
  if (looksLikeIssuePolicyInput(record)) {
    return route("issue.executionPolicy", "manual", record);
  }

  throw new Error("Unable to classify Paperclip workflow trigger");
}

function route(name: PaperclipRouteName, triggerKind: PaperclipTriggerKind, payload: Record<string, unknown>): RouteOutput {
  return {
    name,
    triggerKind,
    source: asString(payload.source) ?? null,
    detail: asString(payload.triggerDetail) ?? asString(payload.detail) ?? null,
    idempotencyKey: asString(payload.idempotencyKey) ?? null,
    payload,
  };
}

function normalizeRouteName(value: string | null | undefined): PaperclipRouteName | null {
  switch (value) {
    case "agent.heartbeat":
    case "issue.create":
    case "issue.update":
    case "issue.checkout":
    case "agent.create":
    case "company.create":
    case "routine.dispatch":
    case "approval.bridge":
    case "approval.decide":
    case "budget.evaluate":
    case "company.export":
      return value;
    case "issue.executionPolicy":
    case "issue.execution-policy":
      return "issue.executionPolicy";
    case "routine.schedulerTick":
    case "routine.scheduler-tick":
      return "routine.schedulerTick";
    case "company.importPreview":
    case "company.import-preview":
      return "company.importPreview";
    case "company.importApply":
    case "company.import-apply":
      return "company.importApply";
    default:
      return null;
  }
}

function normalizeTriggerKind(value: unknown): PaperclipTriggerKind | null {
  return value === "timer" ||
    value === "assignment" ||
    value === "webhook" ||
    value === "manual" ||
    value === "cron" ||
    value === "api" ||
    value === "cost_event" ||
    value === "approval" ||
    value === "signal" ||
    value === "system"
    ? value
    : null;
}

function inferTriggerKind(routeName: PaperclipRouteName, source: unknown): PaperclipTriggerKind {
  if (routeName === "routine.schedulerTick") return "cron";
  if (routeName === "approval.bridge" || routeName === "approval.decide") return "approval";
  if (routeName === "budget.evaluate") return "cost_event";
  if (routeName === "agent.heartbeat") return heartbeatTriggerKind(source);
  if (routeName === "routine.dispatch") return routineTriggerKind(source);
  return "manual";
}

function heartbeatTriggerKind(source: unknown): PaperclipTriggerKind {
  if (source === "timer") return "timer";
  if (source === "assignment") return "assignment";
  if (source === "automation") return "system";
  return "manual";
}

function routineTriggerKind(source: unknown): PaperclipTriggerKind {
  if (source === "schedule") return "cron";
  if (source === "webhook") return "webhook";
  if (source === "api") return "api";
  return "manual";
}

function isGatewayCron(auth?: { triggeredBy?: string } | null) {
  return typeof auth?.triggeredBy === "string" && auth.triggeredBy.startsWith("cron:");
}

function looksLikeHeartbeatInput(value: Record<string, unknown>) {
  return typeof value.companyId === "string" && typeof value.agentId === "string" && typeof value.source === "string";
}

function looksLikeRoutineDispatchInput(value: Record<string, unknown>) {
  return typeof value.companyId === "string" && typeof value.routineId === "string" && typeof value.source === "string";
}

function looksLikeApprovalBridgeInput(value: Record<string, unknown>) {
  return typeof value.companyId === "string" && typeof value.approvalId === "string" && typeof value.title === "string";
}

function looksLikeBudgetInput(value: Record<string, unknown>) {
  return typeof value.companyId === "string" && ("costEventId" in value || "budgetPolicyId" in value);
}

function looksLikeIssuePolicyInput(value: Record<string, unknown>) {
  return typeof value.companyId === "string" && typeof value.issueId === "string";
}

function stripEnvelopeFields(value: Record<string, unknown>) {
  const out = { ...value };
  delete out.route;
  delete out.workflow;
  delete out.trigger;
  delete out.payload;
  return out;
}

function checkHeartbeatAgentStatusInline(input: HeartbeatInput) {
  const db = getSqlite();
  const agent = db.prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?").get(input.agentId, input.companyId) as any;
  if (!agent) {
    return heartbeatPreflightCheck("agent_status", false, "Agent not found", {
      runtimeType: "unknown",
      runtimeConfig: {},
      projectId: null,
    });
  }

  const config = parseRuntimeConfig(agent.runtime_config);
  const issue = input.issueId
    ? db.prepare("SELECT id, project_id FROM issues WHERE id = ? AND company_id = ?").get(input.issueId, input.companyId) as any
    : null;
  if (input.issueId && !issue) {
    return heartbeatPreflightCheck("agent_status", false, "Issue not found", {
      runtimeType: agent.runtime_type,
      runtimeConfig: config,
      projectId: null,
    });
  }

  if (["paused", "terminated", "pending_approval"].includes(agent.status)) {
    return heartbeatPreflightCheck("agent_status", false, `Agent is ${agent.status}`, {
      projectId: issue?.project_id || null,
      runtimeType: agent.runtime_type,
      runtimeConfig: config,
    });
  }

  const company = db.prepare("SELECT status FROM companies WHERE id = ?").get(input.companyId) as any;
  if (!company) {
    return heartbeatPreflightCheck("agent_status", false, "Company not found", {
      projectId: issue?.project_id || null,
      runtimeType: agent.runtime_type,
      runtimeConfig: config,
    });
  }
  if (company.status === "paused") {
    return heartbeatPreflightCheck("agent_status", false, "Company is paused", {
      projectId: issue?.project_id || null,
      runtimeType: agent.runtime_type,
      runtimeConfig: config,
    });
  }

  return heartbeatPreflightCheck("agent_status", true, null, {
    projectId: issue?.project_id || null,
    runtimeType: agent.runtime_type,
    runtimeConfig: config,
  });
}

function checkHeartbeatBudgetInline(input: HeartbeatInput) {
  const issue = input.issueId
    ? getSqlite().prepare("SELECT project_id FROM issues WHERE id = ? AND company_id = ?").get(input.issueId, input.companyId) as any
    : null;
  const budget = checkInvocationBudgetInline(input.companyId, input.agentId, issue?.project_id || null);
  if (!budget.allowed) {
    return heartbeatPreflightCheck("budget", false, budget.reason ?? "Budget hard stop active", {
      projectId: issue?.project_id || null,
      incidentId: budget.incidentId ?? null,
    });
  }
  return heartbeatPreflightCheck("budget", true, null, {
    projectId: issue?.project_id || null,
  });
}

function checkHeartbeatWakePolicyInline(input: HeartbeatInput) {
  const db = getSqlite();
  const agent = db
    .prepare("SELECT runtime_config FROM agents WHERE id = ? AND company_id = ?")
    .get(input.agentId, input.companyId) as { runtime_config?: unknown } | undefined;
  if (!agent) {
    return heartbeatPreflightCheck("wake_policy", true, null, {});
  }

  const runtimeConfig = parseRuntimeConfig(agent.runtime_config);
  const policy = parseJsonObject(runtimeConfig.heartbeat) ?? {};
  const allowedSources = Array.isArray(policy.allowedSources)
    ? policy.allowedSources.filter((value): value is string => typeof value === "string")
    : [];

  if (input.source === "timer" && policy.enabled === false) {
    return heartbeatPreflightCheck("wake_policy", false, "Timer heartbeat is disabled for this agent", {
      policy,
    });
  }
  if (input.source === "assignment" && policy.wakeOnAssignment === false) {
    return heartbeatPreflightCheck("wake_policy", false, "Assignment wakeups are disabled for this agent", {
      policy,
    });
  }
  if (allowedSources.length > 0 && !allowedSources.includes(input.source)) {
    return heartbeatPreflightCheck("wake_policy", false, `Wake source '${input.source}' is disabled by policy`, {
      policy,
      allowedSources,
    });
  }

  return heartbeatPreflightCheck("wake_policy", true, null, {
    policy,
  });
}

function recoverOrphanedAgentStateInline(companyId: string, agentId: string) {
  const db = getSqlite();
  const activeRun = db.prepare(
    `SELECT id FROM heartbeat_runs
     WHERE company_id = ? AND agent_id = ? AND status IN ('queued', 'running')
     ORDER BY created_at DESC
     LIMIT 1`,
  ).get(companyId, agentId) as { id: string } | undefined;
  if (activeRun) return false;

  const now = nowEpoch();
  db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ? AND company_id = ? AND status = 'running'")
    .run(now, agentId, companyId);
  db.prepare(
    `UPDATE issues
     SET execution_lock_at = NULL,
         updated_at = ?
     WHERE company_id = ?
       AND agent_assignee_id = ?
       AND execution_lock_at IS NOT NULL
       AND (
         execution_run_id IS NULL OR execution_run_id NOT IN (
           SELECT id FROM heartbeat_runs
           WHERE company_id = ? AND agent_id = ? AND status IN ('queued', 'running')
         )
       )`,
  ).run(now, companyId, agentId, companyId, agentId);
  return true;
}

function checkHeartbeatConcurrencyInline(input: HeartbeatInput) {
  const db = getSqlite();
  const agent = db
    .prepare("SELECT status FROM agents WHERE id = ? AND company_id = ?")
    .get(input.agentId, input.companyId) as any;
  if (!agent) {
    return heartbeatPreflightCheck("concurrency", true, null, {});
  }
  if (agent.status === "running") {
    if (recoverOrphanedAgentStateInline(input.companyId, input.agentId)) {
      return heartbeatPreflightCheck("concurrency", true, null, { recovered: true });
    }
    return heartbeatPreflightCheck("concurrency", false, "Agent is running", {});
  }
  return heartbeatPreflightCheck("concurrency", true, null, {});
}

function runHeartbeatPreflight(
  runId: string,
  input: HeartbeatInput,
  checks: { agentStatus: any; budget: any; wakePolicy: any; concurrency: any },
) {
  const db = getSqlite();
  const agentData = parseJsonObject(checks.agentStatus?.data) ?? {};
  const budgetData = parseJsonObject(checks.budget?.data) ?? {};
  const projectId = asString(agentData.projectId) ?? asString(budgetData.projectId) ?? null;
  const runtimeType = asString(agentData.runtimeType) ?? "unknown";
  const runtimeConfig = resolveRuntimeConfigAtRuntime(
    input.companyId,
    parseJsonObject(agentData.runtimeConfig) ?? {},
  );
  const taskSessionKey = runtimeTaskKey(input.issueId);
  const sessionHint = loadRuntimeSessionHint(db, {
    agentId: input.agentId,
    taskKey: taskSessionKey,
  });
  const runtimeConfigWithSession = applyRuntimeSessionHint(runtimeConfig, sessionHint);

  if (!checks.agentStatus?.allowed) {
    return blockedPreflight(input, checks.agentStatus?.reason ?? "Agent preflight failed", {
      projectId,
      runtimeType,
      runtimeConfig: runtimeConfigWithSession,
      taskSessionKey,
      sessionIdBefore: sessionHint.sessionId,
      sessionDisplayIdBefore: sessionHint.sessionDisplayId,
    });
  }
  if (!checks.budget?.allowed) {
    return blockedPreflight(input, checks.budget?.reason ?? "Budget hard stop active", {
      projectId,
      runtimeType,
      runtimeConfig: runtimeConfigWithSession,
      taskSessionKey,
      sessionIdBefore: sessionHint.sessionId,
      sessionDisplayIdBefore: sessionHint.sessionDisplayId,
    });
  }
  if (!checks.wakePolicy?.allowed) {
    return blockedPreflight(input, checks.wakePolicy?.reason ?? "Wake policy denied heartbeat", {
      projectId,
      runtimeType,
      runtimeConfig: runtimeConfigWithSession,
      taskSessionKey,
      sessionIdBefore: sessionHint.sessionId,
      sessionDisplayIdBefore: sessionHint.sessionDisplayId,
    });
  }
  if (!checks.concurrency?.allowed) {
    return blockedPreflight(input, checks.concurrency?.reason ?? "Agent concurrency limit active", {
      projectId,
      runtimeType,
      runtimeConfig: runtimeConfigWithSession,
      taskSessionKey,
      sessionIdBefore: sessionHint.sessionId,
      sessionDisplayIdBefore: sessionHint.sessionDisplayId,
    });
  }

  const now = nowEpoch();
  ensureHeartbeatRun(db, runId, input, projectId, now);
  const claimed = db
    .prepare(`
      UPDATE agents
      SET status = 'running', last_heartbeat_at = ?, updated_at = ?
      WHERE id = ? AND company_id = ? AND status NOT IN ('paused', 'terminated', 'pending_approval', 'running')
    `)
    .run(now, now, input.agentId, input.companyId);
  if (claimed.changes === 0) {
    return blockedPreflight(input, "Agent concurrency changed before heartbeat claim", {
      projectId,
      runtimeType,
      runtimeConfig: runtimeConfigWithSession,
      taskSessionKey,
      sessionIdBefore: sessionHint.sessionId,
      sessionDisplayIdBefore: sessionHint.sessionDisplayId,
    });
  }

  return {
    blocked: false,
    agentId: input.agentId,
    companyId: input.companyId,
    issueId: input.issueId || null,
    projectId,
    runtimeType,
    runtimeConfig: runtimeConfigWithSession,
    timeoutMs:
      typeof runtimeConfigWithSession.timeoutMs === "number"
        ? runtimeConfigWithSession.timeoutMs
        : 30 * 60 * 1000,
    taskSessionKey,
    sessionIdBefore: sessionHint.sessionId,
    sessionDisplayIdBefore: sessionHint.sessionDisplayId,
  };
}

function heartbeatPreflightCheck(
  check: "agent_status" | "budget" | "wake_policy" | "concurrency",
  allowed: boolean,
  reason: string | null,
  data: Record<string, unknown>,
) {
  return {
    check,
    allowed,
    reason,
    data: JSON.stringify(data),
  };
}

function heartbeatRuntimeRetries(runtimeType: string, runtimeConfig: Record<string, unknown>) {
  const configured = typeof runtimeConfig.retryCount === "number" ? Math.floor(runtimeConfig.retryCount) : null;
  if (configured !== null) return Math.max(0, Math.min(configured, 3));
  // External runtimes are not retried by default to avoid duplicate non-idempotent effects.
  if (runtimeType === "process" || runtimeType === "claude_local" || runtimeType === "codex_local" || runtimeType === "gemini_local") {
    return 0;
  }
  // Deterministic/internal runtimes can tolerate one retry for transient infra errors.
  return runtimeType === "test_mock" ? 1 : 0;
}

function attachProductTools(agent: AgentLike): AgentLike {
  const pluginTools = pluginRegistryService.runtimeToolMapSync();
  Object.defineProperty(agent, "tools", {
    value: {
      ...(agent.tools ?? {}),
      ...paperclipProductTools,
      ...pluginTools,
    },
    configurable: true,
    enumerable: true,
    writable: true,
  });
  return agent;
}

function heartbeatWorktreeSpec(input: HeartbeatInput, preflight: any) {
  if (!preflight?.issueId) return null;
  const db = getSqlite();
  const issue = db
    .prepare(
      `SELECT
        i.id,
        i.identifier,
        i.project_id,
        i.project_workspace_id,
        i.execution_workspace_id,
        i.execution_workspace_preference,
        p.workspace_policy,
        ew.cwd AS execution_cwd,
        ew.branch_name AS execution_branch,
        ew.base_ref AS execution_base_ref,
        ew.strategy_type AS execution_strategy_type,
        ew.provider_type AS execution_provider_type,
        pw.local_cwd AS project_cwd,
        pw.default_ref AS project_default_ref
       FROM issues i
       LEFT JOIN projects p ON p.id = i.project_id AND p.company_id = i.company_id
       LEFT JOIN execution_workspaces ew ON ew.id = i.execution_workspace_id AND ew.company_id = i.company_id
       LEFT JOIN project_workspaces pw ON pw.id = i.project_workspace_id AND pw.company_id = i.company_id
       WHERE i.id = ? AND i.company_id = ?`,
    )
    .get(preflight.issueId, input.companyId) as Record<string, any> | undefined;
  if (!issue) return null;

  const isolated =
    issue.execution_workspace_preference === "isolated_workspace" ||
    issue.workspace_policy === "isolated_workspace" ||
    issue.execution_strategy_type === "git_worktree" ||
    issue.execution_provider_type === "git_worktree";
  if (!isolated) return null;

  const safeIssueId = String(issue.identifier ?? issue.id).replace(/[^a-zA-Z0-9._-]/g, "-");
  return {
    path: issue.execution_cwd || join(resolveConfig().instanceDir, "worktrees", safeIssueId),
    branch: issue.execution_branch || `paperclip/${safeIssueId}`,
    baseBranch: issue.execution_base_ref || issue.project_default_ref || "main",
  };
}

function checkoutHeartbeatIssue(runId: string, input: HeartbeatInput, preflight: any) {
  const result = issueService.checkout(input.companyId, preflight.issueId, input.agentId, runId, {
    expectedStatuses: ["backlog", "todo", "in_progress"],
    staleAfterSeconds: 15 * 60,
    executionAgentKey: input.agentId,
  }) as Record<string, any>;
  return {
    issueId: preflight.issueId,
    acquired: result.success === true,
    conflict: result.success === true ? undefined : (result.reason ?? "Issue not available for checkout"),
  };
}

function postprocessBlockedHeartbeat(runId: string, input: HeartbeatInput, preflight: any, checkout: any, checkoutFailed: boolean) {
  const db = getSqlite();
  const now = nowEpoch();
  const error = preflight?.reason || checkout?.conflict || "Heartbeat did not run";
  const taskSessionKey = preflight?.taskSessionKey ?? runtimeTaskKey(preflight?.issueId ?? input.issueId ?? null);
  const sessionIdBefore = asString(preflight?.sessionIdBefore);
  const sessionDisplayIdBefore = asString(preflight?.sessionDisplayIdBefore);
  const sessionIdAfter = sessionIdBefore;
  const sessionDisplayIdAfter = sessionDisplayIdBefore ?? sessionIdAfter;

  if (preflight?.issueId && checkout?.acquired) {
    db.prepare("UPDATE issues SET execution_lock_at = NULL, updated_at = ? WHERE id = ?").run(now, preflight.issueId);
  }
  if (checkoutFailed) {
    db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ? AND status = 'running'").run(now, input.agentId);
  }
  finishHeartbeatRun(db, runId, {
    status: "failed",
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    sessionId: sessionIdAfter,
    error,
    summary: error,
    resultPayload: {
      blocked: true,
      reason: error,
    },
    now,
  });
  persistRuntimeSessionProjection({
    db,
    companyId: input.companyId,
    agentId: input.agentId,
    taskKey: taskSessionKey,
    runtimeType: preflight?.runtimeType ?? "unknown",
    runId,
    runStatus: "failed",
    sessionIdAfter,
    sessionDisplayIdAfter,
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    error,
    now,
  });
  projectHeartbeatRunSession({
    db,
    runId,
    sessionIdBefore,
    sessionIdAfter,
    sessionDisplayIdAfter,
    now,
  });
  updateWakeupStatus(db, input.wakeupRequestId, "failed", runId, now, error);

  return {
    status: "failed" as const,
    summary: error,
    costCents: 0,
    error,
  };
}

function postprocessExecutedHeartbeat(runId: string, input: HeartbeatInput, preflight: any, checkout: any, execution: any) {
  const db = getSqlite();
  const now = nowEpoch();
  const status = execution.error ? "failed" : "succeeded";
  const taskSessionKey = preflight?.taskSessionKey ?? runtimeTaskKey(preflight?.issueId ?? input.issueId ?? null);
  const sessionIdBefore = asString(preflight?.sessionIdBefore);
  const sessionDisplayIdBefore = asString(preflight?.sessionDisplayIdBefore);
  const sessionIdAfter = asString(execution.sessionId) ?? sessionIdBefore;
  const sessionDisplayIdAfter =
    asString(execution.sessionDisplayId) ??
    sessionDisplayIdBefore ??
    sessionIdAfter;
  const summary = typeof execution.output === "string" && execution.output.trim().length > 0
    ? execution.output.slice(0, 500)
    : execution.error ?? (status === "succeeded" ? "Heartbeat completed." : "Heartbeat failed.");

  rememberHeartbeatExecution({
    runId,
    input,
    preflight,
    execution,
  });

  if (execution.costCents > 0) {
    const costEventId = randomUUID();
    db.prepare(`
      INSERT INTO cost_events (
        id, company_id, agent_id, issue_id, project_id, heartbeat_run_id,
        cost_cents, input_tokens, output_tokens, occurred_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      costEventId,
      input.companyId,
      input.agentId,
      preflight?.issueId || null,
      preflight?.projectId || null,
      runId,
      execution.costCents,
      execution.inputTokens,
      execution.outputTokens,
      now,
      now,
    );
    db.prepare("UPDATE agents SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?").run(execution.costCents, now, input.agentId);
    db.prepare("UPDATE companies SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?").run(execution.costCents, now, input.companyId);
    budgetService.evaluate(input.companyId, { costEventId });
  }

  if (preflight?.issueId && checkout?.acquired) {
    db.prepare("UPDATE issues SET execution_lock_at = NULL, updated_at = ? WHERE id = ?").run(now, preflight.issueId);
  }

  db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ?").run(now, input.agentId);
  finishHeartbeatRun(db, runId, {
    status,
    inputTokens: execution.inputTokens,
    outputTokens: execution.outputTokens,
    costCents: execution.costCents,
    sessionId: sessionIdAfter,
    error: execution.error ?? null,
    summary,
    resultPayload: {
      output: typeof execution.output === "string" ? execution.output : null,
      sessionId: sessionIdAfter,
    },
    now,
  });
  persistRuntimeSessionProjection({
    db,
    companyId: input.companyId,
    agentId: input.agentId,
    taskKey: taskSessionKey,
    runtimeType: preflight?.runtimeType ?? "unknown",
    runId,
    runStatus: status,
    sessionIdAfter,
    sessionDisplayIdAfter,
    sessionParams: parseJsonObject(execution.sessionParams),
    inputTokens: Number(execution.inputTokens ?? 0),
    cachedInputTokens: Number(execution.cachedInputTokens ?? 0),
    outputTokens: Number(execution.outputTokens ?? 0),
    costCents: Number(execution.costCents ?? 0),
    error: asString(execution.error),
    now,
  });
  projectHeartbeatRunSession({
    db,
    runId,
    sessionIdBefore,
    sessionIdAfter,
    sessionDisplayIdAfter,
    now,
  });
  updateWakeupStatus(
    db,
    input.wakeupRequestId,
    status === "succeeded" ? "completed" : "failed",
    runId,
    now,
    execution.error ?? null,
  );

  createHeartbeatSummaryComment({
    runId,
    companyId: input.companyId,
    agentId: input.agentId,
    issueId: preflight?.issueId ?? null,
    status,
    summary,
    error: execution.error ?? null,
    now,
  });
  createHeartbeatResultWorkProduct({
    runId,
    companyId: input.companyId,
    issueId: preflight?.issueId ?? null,
    status,
    summary,
    output: typeof execution.output === "string" ? execution.output : null,
    now,
  });

  return {
    status: status as "succeeded" | "failed",
    summary,
    costCents: execution.costCents,
    error: execution.error ?? null,
  };
}

function handleHeartbeatError(runId: string, input: HeartbeatInput, error: unknown, preflight?: any) {
  const db = getSqlite();
  const now = nowEpoch();
  const message = error instanceof Error ? error.message : String(error);
  const taskSessionKey = preflight?.taskSessionKey ?? runtimeTaskKey(preflight?.issueId ?? input.issueId ?? null);
  const sessionHint = preflight
    ? {
        sessionId: asString(preflight.sessionIdBefore),
        sessionDisplayId: asString(preflight.sessionDisplayIdBefore),
      }
    : loadRuntimeSessionHint(db, {
        agentId: input.agentId,
        taskKey: taskSessionKey,
      });
  const sessionIdBefore = sessionHint.sessionId ?? null;
  const sessionDisplayIdBefore = sessionHint.sessionDisplayId ?? null;
  if (input.issueId) {
    db.prepare("UPDATE issues SET execution_lock_at = NULL, updated_at = ? WHERE id = ? AND agent_assignee_id = ?").run(now, input.issueId, input.agentId);
  }
  finishHeartbeatRun(db, runId, {
    status: "failed",
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    sessionId: sessionIdBefore,
    error: message,
    summary: message,
    resultPayload: {
      error: message,
    },
    now,
  });
  persistRuntimeSessionProjection({
    db,
    companyId: input.companyId,
    agentId: input.agentId,
    taskKey: taskSessionKey,
    runtimeType: preflight?.runtimeType ?? "unknown",
    runId,
    runStatus: "failed",
    sessionIdAfter: sessionIdBefore,
    sessionDisplayIdAfter: sessionDisplayIdBefore ?? sessionIdBefore,
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    error: message,
    now,
  });
  projectHeartbeatRunSession({
    db,
    runId,
    sessionIdBefore,
    sessionIdAfter: sessionIdBefore,
    sessionDisplayIdAfter: sessionDisplayIdBefore ?? sessionIdBefore,
    now,
  });
  updateWakeupStatus(db, input.wakeupRequestId, "failed", runId, now, message);
  db.prepare("UPDATE agents SET status = 'error', updated_at = ? WHERE id = ?").run(now, input.agentId);
  return { status: "failed" as const, costCents: 0, error: message };
}

function ensureHeartbeatRun(db: any, runId: string, input: HeartbeatInput, projectId: string | null, now: number) {
  db.prepare(`
    INSERT OR IGNORE INTO heartbeat_runs
    (id, company_id, agent_id, issue_id, project_id, source, trigger_detail, reason, status, wakeup_request_id, started_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)
  `).run(
    runId,
    input.companyId,
    input.agentId,
    input.issueId || null,
    projectId,
    input.source,
    input.triggerDetail || null,
    input.reason || null,
    input.wakeupRequestId || null,
    now,
    now,
    now,
  );
  db.prepare(`
    UPDATE heartbeat_runs
    SET status = 'running',
        invocation_source = COALESCE(invocation_source, source, ?),
        project_id = COALESCE(project_id, ?),
        started_at = COALESCE(started_at, ?),
        updated_at = ?
    WHERE id = ?
  `).run(input.source, projectId, now, now, runId);
  updateWakeupStatus(db, input.wakeupRequestId, "claimed", runId, now);
}

function finishHeartbeatRun(
  db: any,
  runId: string,
  result: {
    status: "succeeded" | "failed" | "cancelled";
    inputTokens: number;
    outputTokens: number;
    costCents: number;
    sessionId: string | null;
    error: string | null;
    summary?: string | null;
    resultPayload?: Record<string, unknown> | null;
    now: number;
  },
) {
  db.prepare(`
    UPDATE heartbeat_runs
    SET status = ?, input_tokens = ?, output_tokens = ?, cost_cents = ?, error = ?,
        session_id = ?,
        session_id_after = COALESCE(session_id_after, ?),
        usage_json = ?,
        result_json = ?,
        finished_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    result.status,
    result.inputTokens,
    result.outputTokens,
    result.costCents,
    result.error,
    result.sessionId,
    result.sessionId,
    JSON.stringify({
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      costCents: result.costCents,
    }),
    JSON.stringify({
      status: result.status,
      summary: result.summary ?? null,
      error: result.error,
      ...(result.resultPayload ? { payload: result.resultPayload } : {}),
    }),
    result.now,
    result.now,
    runId,
  );
}

function updateWakeupStatus(
  db: any,
  wakeupRequestId: string | null | undefined,
  status: "claimed" | "completed" | "failed" | "cancelled",
  runId: string,
  now: number,
  error?: string | null,
) {
  if (!wakeupRequestId) return;
  const terminal = status === "completed" || status === "failed" || status === "cancelled";
  db.prepare(`
    UPDATE wakeup_requests
    SET status = ?,
        claimed_by_run_id = COALESCE(claimed_by_run_id, ?),
        run_id = COALESCE(run_id, ?),
        updated_at = ?,
        finished_at = CASE WHEN ? THEN COALESCE(finished_at, ?) ELSE finished_at END,
        error = CASE WHEN ? IS NULL THEN error ELSE ? END
    WHERE id = ?
  `).run(
    status,
    runId,
    runId,
    now,
    terminal ? 1 : 0,
    now,
    error ?? null,
    error ?? null,
    wakeupRequestId,
  );
}

function buildHeartbeatPrompt(runId: string, input: HeartbeatInput, preflight: any, _checkout: any): string {
  const parts: string[] = [];
  const context = assembleHeartbeatContext(runId, input, preflight);

  const entryInstructions = agentInstructionService.getEntryInstructions(input.companyId, input.agentId, {
    instanceDir: resolveConfig().instanceDir,
  });
  if (entryInstructions?.content.trim()) {
    parts.push(`## Agent Instructions\n${entryInstructions.content.trim()}`);
  }

  if (context.company) {
    parts.push(`You work at ${context.company.name}. ${context.company.description || ""}`.trim());
  }

  if (context.goal) {
    parts.push(`\n## Goal\n${context.goal.title}${context.goal.description ? `\n${context.goal.description}` : ""}`);
  }

  if (context.project) {
    parts.push(
      `\n## Project\n${context.project.name} (${context.project.status})` +
        (context.project.description ? `\n${context.project.description}` : ""),
    );
  }

  if (context.issue) {
    parts.push(
      `\n## Current Task\nIdentifier: ${context.issue.identifier}\nTitle: ${context.issue.title}\nStatus: ${context.issue.status}\nPriority: ${context.issue.priority}\n${context.issue.description || ""}`.trim(),
    );
    if (context.ancestors.length > 0) {
      parts.push(`\n## Parent Context\n${context.ancestors.map((ancestor: any) => `- ${ancestor.identifier}: ${ancestor.title}`).join("\n")}`);
    }
    if (context.comments.length > 0) {
      parts.push("\n## Recent Comments");
      for (const comment of context.comments) {
        parts.push(`[${comment.authorType} @ ${comment.createdAt}]: ${comment.body}`);
      }
    }
  }

  if (context.workspaces.length > 0) {
    parts.push(
      `\n## Workspaces\n${context.workspaces
        .map((workspace: any) => `- ${workspace.kind}: ${workspace.path ?? workspace.branch ?? "configured"}`)
        .join("\n")}`,
    );
  }

  parts.push(`\n## Runtime Tooling\nAvailable product tools: ${context.tools.join(", ")}`);
  if (context.budget?.allowed === false) {
    parts.push(`\n## Budget Notice\n${context.budget.reason ?? "Budget hard stop is active."}`);
  }

  const recalledMemory = recallHeartbeatMemoryForPrompt(input, preflight);
  if (recalledMemory) {
    parts.push(recalledMemory);
  }

  if (!parts.length) parts.push(input.reason || "Heartbeat check-in. Review your current work and report status.");
  return parts.join("\n\n");
}

function assembleHeartbeatContext(runId: string, input: HeartbeatInput, preflight: any) {
  const db = getSqlite();
  const company = db.prepare("SELECT id, name, description, status FROM companies WHERE id = ?").get(input.companyId) as any ?? null;
  const issue = preflight?.issueId
    ? db.prepare(
        `SELECT id, identifier, title, description, status, priority, parent_id, project_id, goal_id, ancestors,
                project_workspace_id, execution_workspace_id
         FROM issues WHERE id = ? AND company_id = ?`,
      ).get(preflight.issueId, input.companyId) as any ?? null
    : null;
  const projectId = issue?.project_id ?? preflight?.projectId ?? null;
  const project = projectId
    ? db.prepare("SELECT id, name, description, status, workspace_policy FROM projects WHERE id = ? AND company_id = ?")
      .get(projectId, input.companyId) as any ?? null
    : null;
  const goalId = issue?.goal_id ?? null;
  const goal = goalId
    ? db.prepare("SELECT id, title, description, status FROM goals WHERE id = ? AND company_id = ?")
      .get(goalId, input.companyId) as any ?? null
    : null;

  const ancestorIds = Array.isArray(parseJson(issue?.ancestors))
    ? (parseJson(issue?.ancestors) as unknown[]).filter((value): value is string => typeof value === "string")
    : [];
  const ancestors = ancestorIds.length > 0
    ? db.prepare(
        `SELECT id, identifier, title
         FROM issues
         WHERE company_id = ? AND id IN (${ancestorIds.map(() => "?").join(",")})`,
      ).all(input.companyId, ...ancestorIds) as any[]
    : [];
  const comments = issue?.id
    ? db.prepare(
        "SELECT author_type, body, created_at FROM comments WHERE issue_id = ? ORDER BY created_at DESC LIMIT 8",
      ).all(issue.id) as any[]
    : [];
  const workspaceRows: any[] = [];
  if (issue?.project_workspace_id) {
    const projectWorkspace = db.prepare(
      "SELECT id, local_cwd, default_ref FROM project_workspaces WHERE id = ? AND company_id = ?",
    ).get(issue.project_workspace_id, input.companyId) as any;
    if (projectWorkspace) workspaceRows.push({ kind: "project_workspace", path: projectWorkspace.local_cwd, branch: projectWorkspace.default_ref });
  }
  if (issue?.execution_workspace_id) {
    const executionWorkspace = db.prepare(
      "SELECT id, cwd, branch_name, base_ref FROM execution_workspaces WHERE id = ? AND company_id = ?",
    ).get(issue.execution_workspace_id, input.companyId) as any;
    if (executionWorkspace) workspaceRows.push({ kind: "execution_workspace", path: executionWorkspace.cwd, branch: executionWorkspace.branch_name ?? executionWorkspace.base_ref });
  }

  const budget = checkInvocationBudgetInline(input.companyId, input.agentId, projectId);
  const snapshot = {
    company,
    goal,
    project,
    issue: issue
      ? {
          id: issue.id,
          identifier: issue.identifier ?? issue.id,
          title: issue.title,
          description: issue.description ?? null,
          status: issue.status,
          priority: issue.priority,
        }
      : null,
    ancestors: ancestors.map((ancestor) => ({
      id: ancestor.id,
      identifier: ancestor.identifier ?? ancestor.id,
      title: ancestor.title,
    })),
    comments: comments
      .slice()
      .reverse()
      .map((comment) => ({
        authorType: comment.author_type ?? "system",
        body: comment.body ?? "",
        createdAt: new Date(Number(comment.created_at ?? nowEpoch()) * 1000).toISOString(),
      })),
    workspaces: workspaceRows,
    budget,
    tools: heartbeatAllowTools(),
  };

  try {
    db.prepare("UPDATE heartbeat_runs SET context_snapshot = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(snapshot), nowEpoch(), runId);
  } catch {
    // Some older schemas do not expose context_snapshot yet.
  }
  return snapshot;
}

function createHeartbeatSummaryComment(args: {
  runId: string;
  companyId: string;
  agentId: string;
  issueId: string | null;
  status: "succeeded" | "failed";
  summary: string;
  error: string | null;
  now: number;
}) {
  if (!args.issueId) return;
  const db = getSqlite();
  const existing = db.prepare(
    "SELECT id FROM comments WHERE company_id = ? AND issue_id = ? AND heartbeat_run_id = ? LIMIT 1",
  ).get(args.companyId, args.issueId, args.runId);
  if (existing) return;

  const body = [
    `Heartbeat run ${args.status}.`,
    args.error ? `Error: ${args.error}` : null,
    args.summary?.trim() ? `Summary: ${args.summary.trim()}` : null,
  ].filter(Boolean).join("\n");
  db.prepare(
    `INSERT INTO comments (
      id, company_id, issue_id, author_type, author_id, body, heartbeat_run_id,
      mentioned_agents, mentioned_projects, created_at, updated_at
    ) VALUES (?, ?, ?, 'agent', ?, ?, ?, '[]', '[]', ?, ?)`,
  ).run(
    randomUUID(),
    args.companyId,
    args.issueId,
    args.agentId,
    body,
    args.runId,
    args.now,
    args.now,
  );
  db.prepare("UPDATE issues SET updated_at = ? WHERE id = ? AND company_id = ?")
    .run(args.now, args.issueId, args.companyId);
}

function createHeartbeatResultWorkProduct(args: {
  runId: string;
  companyId: string;
  issueId: string | null;
  status: "succeeded" | "failed";
  summary: string;
  output: string | null;
  now: number;
}) {
  if (!args.issueId || args.status !== "succeeded") return;
  const output = (args.output ?? "").trim();
  if (!output) return;

  const db = getSqlite();
  const existing = db.prepare(
    "SELECT id FROM work_products WHERE company_id = ? AND issue_id = ? AND creator_run_id = ? LIMIT 1",
  ).get(args.companyId, args.issueId, args.runId);
  if (existing) return;

  db.prepare(
    `INSERT INTO work_products (
      id, company_id, issue_id, type, provider, title, status,
      review_state, health, is_primary, summary, metadata, creator_run_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    args.companyId,
    args.issueId,
    "run_summary",
    "paperclip",
    "Heartbeat Output",
    "active",
    "none",
    "unknown",
    0,
    args.summary.slice(0, 500),
    JSON.stringify({
      runId: args.runId,
      excerpt: output.slice(0, 2_000),
      status: args.status,
    }),
    args.runId,
    args.now,
    args.now,
  );
}

function blockedPreflight(
  input: HeartbeatInput,
  reason: string,
  details: {
    projectId?: string | null;
    runtimeType: string;
    runtimeConfig: Record<string, unknown>;
    taskSessionKey?: string;
    sessionIdBefore?: string | null;
    sessionDisplayIdBefore?: string | null;
  },
) {
  return {
    blocked: true,
    reason,
    agentId: input.agentId,
    companyId: input.companyId,
    issueId: input.issueId || null,
    projectId: details.projectId ?? null,
    runtimeType: details.runtimeType,
    runtimeConfig: details.runtimeConfig,
    timeoutMs: 0,
    taskSessionKey: details.taskSessionKey ?? runtimeTaskKey(input.issueId),
    sessionIdBefore: details.sessionIdBefore ?? null,
    sessionDisplayIdBefore: details.sessionDisplayIdBefore ?? null,
  };
}

function syncApprovalDecision(input: ApprovalBridgeInput, decision: any) {
  const db = getSqlite();
  const now = nowEpoch();
  const status = decision.approved ? "approved" : "rejected";
  db.prepare("UPDATE approvals SET status = ?, decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ?").run(
    status,
    decision.note,
    decision.decidedBy,
    now,
    now,
    input.approvalId,
  );

  if (input.type === "hire_agent" && decision.approved) {
    const approval = db.prepare("SELECT payload FROM approvals WHERE id = ?").get(input.approvalId) as any;
    const payload = parseJson(approval?.payload);
    if (payload?.agentId) {
      db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ?").run(now, payload.agentId);
    }
  }

  return { status: "succeeded" as const, costCents: 0, error: null };
}

function decideProductApproval(input: ApprovalDecisionInput) {
  const db = getSqlite();
  const now = nowEpoch();
  const approval = db.prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?").get(input.approvalId, input.companyId) as any;
  if (!approval) {
    return { status: "failed" as const, costCents: 0, error: "Approval not found" };
  }

  const status = input.status ?? (input.approved === false ? "rejected" : "approved");
  if (status === "pending") {
    db.prepare("UPDATE approvals SET status = 'pending', decision_note = NULL, decision_user_id = NULL, decision_at = NULL, updated_at = ? WHERE id = ? AND company_id = ?")
      .run(now, input.approvalId, input.companyId);
  } else {
    db.prepare("UPDATE approvals SET status = ?, decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ? AND company_id = ?")
      .run(status, input.note ?? null, input.decidedBy ?? null, now, now, input.approvalId, input.companyId);
  }

  if (approval.type === "hire_agent" && status === "approved") {
    const payload = parseJson(approval.payload);
    if (payload?.agentId) {
      db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ? AND company_id = ?").run(now, payload.agentId, input.companyId);
    }
  }

  return {
    status: "succeeded" as const,
    summary: `Approval ${status}`,
    costCents: 0,
    error: null,
  };
}

function dispatchRoutineInline(request: RoutineDispatchInput) {
  ensureRoutineSchedulingSchema();
  const db = getSqlite();
  const payload = normalizePayload(request.payload);
  const routine = db
    .prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?")
    .get(request.routineId, request.companyId) as Record<string, any> | undefined;
  if (!routine || routine.status !== "active") {
    throw new Error("Routine not found or inactive");
  }

  if (request.idempotencyKey) {
    const existingRun = db
      .prepare("SELECT * FROM routine_runs WHERE routine_id = ? AND idempotency_key = ? ORDER BY created_at DESC LIMIT 1")
      .get(request.routineId, request.idempotencyKey) as Record<string, any> | undefined;
    if (existingRun) {
      return routineRunResultFromRow(existingRun, existingRun.status === "coalesced", existingRun.status === "skipped");
    }
  }

  const activeIssue = db
    .prepare(
      `SELECT id, identifier
       FROM issues
       WHERE company_id = ?
         AND origin_id = ?
         AND status NOT IN ('done', 'cancelled')
       ORDER BY created_at ASC
       LIMIT 1`,
    )
    .get(request.companyId, request.routineId) as Record<string, any> | undefined;

  const now = nowEpoch();
  const policy = routine.concurrency_policy ?? "coalesce_if_active";
  if (activeIssue && policy === "skip_if_active") {
    const runId = randomUUID();
    insertRoutineRun({
      id: runId,
      routineId: request.routineId,
      companyId: request.companyId,
      triggerId: request.triggerId,
      source: request.source,
      payload,
      idempotencyKey: request.idempotencyKey,
      linkedIssueId: activeIssue.id,
      status: "skipped",
      failureReason: "active_issue_exists",
      now,
    });
    db.prepare("UPDATE routines SET last_triggered_at = ?, updated_at = ? WHERE id = ?").run(now, now, request.routineId);
    const run = db.prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any>;
    return {
      run: hydrateRoutineRun(run),
      runId,
      issueId: activeIssue.id,
      issueIdentifier: activeIssue.identifier ?? "",
      coalesced: false,
      skipped: true,
      wakeupQueued: false,
    };
  }

  if (activeIssue && policy === "coalesce_if_active") {
    const runId = randomUUID();
    const coalescedRun = db
      .prepare("SELECT id FROM routine_runs WHERE routine_id = ? AND linked_issue_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(request.routineId, activeIssue.id) as Record<string, any> | undefined;
    insertRoutineRun({
      id: runId,
      routineId: request.routineId,
      companyId: request.companyId,
      triggerId: request.triggerId,
      source: request.source,
      payload,
      idempotencyKey: request.idempotencyKey,
      linkedIssueId: activeIssue.id,
      coalescedRunId: coalescedRun?.id ?? null,
      status: "coalesced",
      now,
    });
    db.prepare("UPDATE routines SET last_triggered_at = ?, updated_at = ? WHERE id = ?").run(now, now, request.routineId);
    const run = db.prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any>;
    return {
      run: hydrateRoutineRun(run),
      runId,
      issueId: activeIssue.id,
      issueIdentifier: activeIssue.identifier ?? "",
      coalesced: true,
      skipped: false,
      wakeupQueued: false,
    };
  }

  const runId = randomUUID();
  const issueId = randomUUID();
  let issueIdentifier = "";
  let wakeupQueued = false;
  const variables = parseJson(routine.variables) ?? [];
  const title = interpolateTemplate(routine.title, payload, variables);
  const description = interpolateTemplate(routine.description ?? "", payload, variables);

  const createRunAndIssue = db.transaction(() => {
    db.prepare("UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ?").run(now, request.companyId);
    const company = db.prepare("SELECT issue_prefix, issue_counter FROM companies WHERE id = ?").get(request.companyId) as Record<string, any> | undefined;
    if (!company) throw new Error(`Company not found: ${request.companyId}`);

    issueIdentifier = `${company.issue_prefix}-${company.issue_counter}`;

    db.prepare(
      `INSERT INTO issues (
        id, company_id, project_id, goal_id, parent_id, title, description, status, priority,
        agent_assignee_id, issue_number, identifier, origin_kind, origin_id, origin_run_id,
        assignee_runtime_overrides, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, 'routine_execution', ?, ?, '{}', ?, ?)`,
    ).run(
      issueId,
      request.companyId,
      routine.project_id ?? null,
      routine.goal_id ?? null,
      routine.parent_issue_id ?? null,
      title,
      description || null,
      routine.priority ?? "medium",
      routine.assignee_id ?? null,
      company.issue_counter,
      issueIdentifier,
      request.routineId,
      runId,
      now,
      now,
    );

    insertRoutineRun({
      id: runId,
      routineId: request.routineId,
      companyId: request.companyId,
      triggerId: request.triggerId,
      source: request.source,
      payload,
      idempotencyKey: request.idempotencyKey,
      linkedIssueId: issueId,
      status: request.createdStatus ?? "completed",
      now,
    });

    if (routine.assignee_id) {
      db.prepare(
        `INSERT INTO wakeup_requests (
          id, company_id, agent_id, source, trigger_detail, reason, status, created_at, updated_at
        ) VALUES (?, ?, ?, 'assignment', 'system', ?, 'pending', ?, ?)`,
      ).run(randomUUID(), request.companyId, routine.assignee_id, `Routine: ${title}`, now, now);
      wakeupQueued = true;
    }

    db.prepare("UPDATE routines SET last_triggered_at = ?, last_enqueued_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, now, request.routineId);
  });

  createRunAndIssue();
  const run = db.prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any>;
  return {
    run: hydrateRoutineRun(run),
    runId,
    issueId,
    issueIdentifier,
    coalesced: false,
    skipped: false,
    wakeupQueued,
  };
}

function pollDueScheduleTriggersInline() {
  const result = dispatchDueScheduleTriggersInline(nowEpoch(), 1);
  return {
    satisfied: result.scanned === 0,
    scanned: result.scanned,
    dispatched: result.dispatched,
    coalesced: result.coalesced,
    skipped: result.skipped,
    wakeupQueued: result.wakeupQueued,
    lastIssueId: result.lastIssueId,
    lastIssueIdentifier: result.lastIssueIdentifier,
    summary: result.scanned === 0
      ? "No due routine triggers remain"
      : `Checked ${result.scanned} due routine trigger`,
  };
}

function dispatchDueScheduleTriggersInline(now = nowEpoch(), limit?: number) {
  ensureRoutineSchedulingSchema();
  const db = getSqlite();
  const limited = typeof limit === "number" && Number.isFinite(limit) && limit > 0;
  const rows = db
    .prepare(
      `SELECT
        t.*,
        r.catch_up_policy AS routine_catch_up_policy,
        r.status AS routine_status
      FROM routine_triggers t
      JOIN routines r ON r.id = t.routine_id AND r.company_id = t.company_id
      WHERE r.status = 'active'
        AND COALESCE(t.enabled, 1) != 0
        AND COALESCE(t.type, t.kind) = 'schedule'
        AND t.cron_expression IS NOT NULL
        AND (t.next_run_at IS NULL OR t.next_run_at <= ?)
      ORDER BY COALESCE(t.next_run_at, 0) ASC, t.created_at ASC
      ${limited ? "LIMIT ?" : ""}`,
    )
    .all(...(limited ? [now, limit] : [now])) as Record<string, any>[];

  let dispatched = 0;
  let coalesced = 0;
  let skipped = 0;
  let wakeupQueued = 0;
  let lastIssueId = "";
  let lastIssueIdentifier = "";

  for (const trigger of rows) {
    let nextRunAt = trigger.next_run_at as number | null;
    if (!nextRunAt) {
      nextRunAt = computeNextRunAt(trigger.cron_expression, trigger.timezone ?? "UTC", now - 60);
      db.prepare("UPDATE routine_triggers SET next_run_at = ?, updated_at = ? WHERE id = ?").run(nextRunAt, now, trigger.id);
    }
    if (!nextRunAt || nextRunAt > now) continue;

    const scheduledTimes: number[] = [];
    if (trigger.routine_catch_up_policy === "enqueue_missed_with_cap") {
      let cursor: number | null = nextRunAt;
      for (let index = 0; cursor !== null && cursor <= now && index < ROUTINE_CATCH_UP_CAP; index += 1) {
        scheduledTimes.push(cursor);
        cursor = computeNextRunAt(trigger.cron_expression, trigger.timezone ?? "UTC", cursor);
      }
    } else {
      scheduledTimes.push(nextRunAt);
    }

    let triggerCoalesced = false;
    let triggerSkipped = false;
    for (const scheduledAt of scheduledTimes) {
      const result = dispatchRoutineInline({
        companyId: trigger.company_id,
        routineId: trigger.routine_id,
        triggerId: trigger.id,
        source: "schedule",
        payload: {
          scheduledAt: new Date(scheduledAt * 1000).toISOString(),
          triggerId: trigger.id,
        },
        idempotencyKey: `${trigger.id}:${scheduledAt}`,
      });
      dispatched += 1;
      if (result.coalesced) {
        coalesced += 1;
        triggerCoalesced = true;
      }
      if (result.skipped) {
        skipped += 1;
        triggerSkipped = true;
      }
      if (result.wakeupQueued) wakeupQueued += 1;
      lastIssueId = result.issueId;
      lastIssueIdentifier = result.issueIdentifier;
    }

    markTriggerFiredInline(trigger.id, triggerSkipped ? "skipped" : triggerCoalesced ? "coalesced" : "fired", now);
  }

  return { scanned: rows.length, dispatched, coalesced, skipped, wakeupQueued, lastIssueId, lastIssueIdentifier };
}

function markTriggerFiredInline(triggerId: string, result: string, firedAt = nowEpoch()) {
  ensureRoutineSchedulingSchema();
  const db = getSqlite();
  const trigger = db.prepare("SELECT * FROM routine_triggers WHERE id = ?").get(triggerId) as Record<string, any> | undefined;
  const nextRunAt =
    triggerKind(trigger ?? {}) === "schedule"
      ? computeNextRunAt(trigger?.cron_expression, trigger?.timezone ?? "UTC", firedAt)
      : trigger?.next_run_at ?? null;

  db.prepare("UPDATE routine_triggers SET last_fired_at = ?, next_run_at = ?, last_result = ?, updated_at = ? WHERE id = ?")
    .run(firedAt, nextRunAt, result, firedAt, triggerId);
  return nextRunAt;
}

function insertRoutineRun(params: {
  id: string;
  routineId: string;
  companyId: string;
  triggerId?: string | null;
  source: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string | null;
  linkedIssueId?: string | null;
  coalescedRunId?: string | null;
  status: string;
  failureReason?: string | null;
  now: number;
}) {
  getSqlite()
    .prepare(
      `INSERT INTO routine_runs (
        id, routine_id, company_id, trigger_id, source, trigger_payload, idempotency_key,
        linked_issue_id, coalesced_run_id, coalesced_into_run_id, status, failure_reason,
        triggered_at, completed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.id,
      params.routineId,
      params.companyId,
      params.triggerId ?? null,
      params.source,
      JSON.stringify(params.payload),
      params.idempotencyKey ?? null,
      params.linkedIssueId ?? null,
      params.coalescedRunId ?? null,
      params.coalescedRunId ?? null,
      params.status,
      params.failureReason ?? null,
      params.now,
      params.status === "pending" ? null : params.now,
      params.now,
      params.now,
    );
}

function routineRunResultFromRow(row: Record<string, any>, coalesced = false, skipped = false) {
  const db = getSqlite();
  const issue = row.linked_issue_id
    ? db.prepare("SELECT id, identifier FROM issues WHERE id = ?").get(row.linked_issue_id) as Record<string, any> | undefined
    : undefined;
  return {
    run: hydrateRoutineRun(row),
    runId: row.id,
    issueId: issue?.id ?? row.linked_issue_id ?? "",
    issueIdentifier: issue?.identifier ?? "",
    coalesced,
    skipped,
    wakeupQueued: false,
  };
}

function evaluateBudgetInline(companyId: string, costEventId?: string | null) {
  return budgetService.evaluate(companyId, {
    costEventId: costEventId ?? undefined,
  });
}

function checkInvocationBudgetInline(companyId: string, agentId: string, projectId?: string | null) {
  return budgetService.checkInvocationAllowed(companyId, agentId, projectId);
}

function createIssueInline(companyId: string, data: Record<string, any>, actor: ExecutionActor, runId: string) {
  const db = getSqlite();
  if (!data.title) throw new Error("title is required");
  if (data.projectId) {
    const project = db.prepare("SELECT id FROM projects WHERE id = ? AND company_id = ?").get(data.projectId, companyId);
    if (!project) throw new Error("Project not found");
  }
  if (data.parentId) {
    const parent = db.prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?").get(data.parentId, companyId);
    if (!parent) throw new Error("Parent issue not found");
  }
  if (data.agentAssigneeId) {
    const agent = db.prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?").get(data.agentAssigneeId, companyId);
    if (!agent) throw new Error("Assignee agent not found");
  }

  const executionPolicy = normalizeExecutionPolicy(data.executionPolicy);
  const id = randomUUID();
  const now = nowEpoch();

  const createIssue = db.transaction(() => {
    db.prepare("UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ?").run(now, companyId);
    const company = db.prepare("SELECT issue_prefix, issue_counter FROM companies WHERE id = ?").get(companyId) as any;
    if (!company) throw new Error(`Company not found: ${companyId}`);
    const issueNumber = company.issue_counter;
    const identifier = `${company.issue_prefix}-${issueNumber}`;

    let ancestors: string[] = [];
    if (data.parentId) {
      const parentRow = db.prepare("SELECT ancestors FROM issues WHERE id = ?").get(data.parentId) as any;
      if (parentRow) ancestors = [...(parseJson(parentRow.ancestors) ?? []), data.parentId];
    }

    const status = data.status ?? "backlog";
    if (status === "in_progress" && !data.agentAssigneeId && !data.humanAssigneeId) {
      throw new Error("in_progress status requires an assignee");
    }

    db.prepare(
      `INSERT INTO issues (
        id, company_id, project_id, project_workspace_id, goal_id, parent_id, ancestors,
        title, description, status, priority, agent_assignee_id, human_assignee_id,
        creator_type, creator_id, issue_number, identifier, origin_kind, origin_id, origin_run_id,
        request_depth, billing_code, execution_policy, execution_workspace_preference,
        started_at, completed_at, cancelled_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      companyId,
      data.projectId ?? null,
      data.projectWorkspaceId ?? null,
      data.goalId ?? null,
      data.parentId ?? null,
      JSON.stringify(ancestors),
      data.title,
      data.description ?? null,
      status,
      data.priority ?? "medium",
      data.agentAssigneeId ?? null,
      data.humanAssigneeId ?? null,
      actor.actorType ?? "system",
      actor.actorId ?? actor.agentId ?? actor.userId ?? null,
      issueNumber,
      identifier,
      data.originKind ?? "manual",
      data.originId ?? null,
      data.originRunId ?? runId ?? null,
      data.requestDepth ?? 0,
      data.billingCode ?? null,
      executionPolicy ? JSON.stringify(executionPolicy) : null,
      data.executionWorkspacePreference ?? null,
      status === "in_progress" ? now : null,
      status === "done" ? now : null,
      status === "cancelled" ? now : null,
      now,
      now,
    );

    db.prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, 'issue.created', 'issue', ?, ?, ?)`,
    ).run(
      randomUUID(),
      companyId,
      actor.actorType ?? "system",
      actor.actorId ?? actor.agentId ?? actor.userId ?? null,
      id,
      JSON.stringify({ workflowRunId: runId }),
      now,
    );
  });

  createIssue();
  return getIssueById(companyId, id);
}

function updateIssueInline(companyId: string, id: string, data: Record<string, any>, actor: ExecutionActor, runId: string) {
  const db = getSqlite();
  const existing = db.prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?").get(id, companyId) as any;
  if (!existing) return null;

  let normalizedExecutionPolicy: ExecutionPolicy | null | undefined;
  if (Object.prototype.hasOwnProperty.call(data, "executionPolicy")) {
    normalizedExecutionPolicy = normalizeExecutionPolicy(data.executionPolicy);
  }

  const currentState = parseExecutionState(existing.execution_state);
  if (currentState?.status === "pending" && data.status && data.status !== "in_review") {
    const outcome = data.status === "done" ? "approved" : "changes_requested";
    const note = decisionNote(data);
    const result = recordExecutionDecisionInline(companyId, id, {
      outcome,
      note,
      actor: { ...actor, runId },
      allowBoardOverride: actor.actorType === "board" && actor.agentId == null && actor.userId == null,
    });
    return result?.issue ?? getIssueById(companyId, id);
  }

  const policyForTransition =
    normalizedExecutionPolicy !== undefined
      ? normalizedExecutionPolicy
      : parseExecutionPolicy(existing.execution_policy);
  if (data.status === "done" && policyForTransition && currentState?.status !== "completed") {
    if (normalizedExecutionPolicy !== undefined) {
      updateIssueFields(companyId, id, { executionPolicy: normalizedExecutionPolicy });
    }
    const result = startExecutionPolicyInline(companyId, id, {
      workflowRunId: runId,
      actor,
    });
    return result?.issue ?? getIssueById(companyId, id);
  }

  if (data.status && data.status !== existing.status) {
    const allowed = allowedIssueTransitions[existing.status] ?? [];
    if (!allowed.includes(data.status)) {
      throw new Error(`Cannot transition from '${existing.status}' to '${data.status}'`);
    }
  }

  if (data.agentAssigneeId && data.agentAssigneeId !== existing.agent_assignee_id) {
    const agent = db.prepare("SELECT id, status FROM agents WHERE id = ? AND company_id = ?").get(data.agentAssigneeId, companyId) as any;
    if (!agent) throw new Error("Assignee agent not found");
    if (agent.status === "terminated") throw new Error("Cannot assign to a terminated agent");
  }

  const patch = { ...data };
  if (normalizedExecutionPolicy !== undefined) patch.executionPolicy = normalizedExecutionPolicy;
  if (patch.status && patch.status !== existing.status) {
    const now = nowEpoch();
    if (patch.status === "in_progress" && !existing.started_at) patch.startedAt = now;
    if (patch.status === "done" && !existing.completed_at) patch.completedAt = now;
    if (patch.status === "cancelled" && !existing.cancelled_at) patch.cancelledAt = now;
  }

  updateIssueFields(companyId, id, patch);
  db.prepare(
    `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
     VALUES (?, ?, ?, ?, 'issue.updated', 'issue', ?, ?, ?)`,
  ).run(
    randomUUID(),
    companyId,
    actor.actorType ?? "system",
    actor.actorId ?? actor.agentId ?? actor.userId ?? null,
    id,
    JSON.stringify({ fields: Object.keys(data), workflowRunId: runId }),
    nowEpoch(),
  );
  return getIssueById(companyId, id);
}

const allowedIssueTransitions: Record<string, string[]> = {
  backlog: ["todo", "in_progress", "cancelled"],
  todo: ["backlog", "in_progress", "cancelled"],
  in_progress: ["in_review", "todo", "backlog", "cancelled"],
  in_review: ["in_progress", "done", "cancelled"],
  done: ["backlog", "todo"],
  cancelled: ["backlog", "todo"],
};

function checkoutIssueInline(
  companyId: string,
  issueId: string,
  input: {
    runId: string;
    agentId?: string | null;
    agentKey?: string | null;
    expectedStatuses?: string[];
  },
) {
  const db = getSqlite();
  const issue = db.prepare("SELECT agent_assignee_id FROM issues WHERE id = ? AND company_id = ?").get(issueId, companyId) as { agent_assignee_id?: string | null } | undefined;
  const agentCandidate = input.agentId ?? input.agentKey ?? issue?.agent_assignee_id ?? null;
  if (!agentCandidate) {
    return { success: false, message: "agentId is required", issue: getIssueById(companyId, issueId) };
  }
  const agent = db
    .prepare("SELECT id, url_key FROM agents WHERE (id = ? OR url_key = ?) AND company_id = ?")
    .get(agentCandidate, agentCandidate, companyId) as { id: string; url_key?: string | null } | undefined;
  if (!agent) {
    return { success: false, message: "Agent not found", issue: getIssueById(companyId, issueId) };
  }
  const result = issueService.checkout(companyId, issueId, agent.id, input.runId, {
    expectedStatuses: input.expectedStatuses,
    executionAgentKey: input.agentKey ?? agent.url_key ?? agent.id,
  }) as Record<string, any>;
  return {
    success: result.success,
    message: result.success ? null : result.reason,
    details: result,
    issue: getIssueById(companyId, issueId),
  };
}

function createAgentInline(companyId: string, data: Record<string, any>, opts: { actorType?: string | null; actorId?: string | null; instanceDir?: string }) {
  const db = getSqlite();
  if (!data.name) throw new Error("name is required");
  let urlKey = slugify(data.name);
  const existingKey = db.prepare("SELECT id FROM agents WHERE company_id = ? AND url_key = ?").get(companyId, urlKey);
  if (existingKey) urlKey = `${urlKey}-${randomUUID().slice(0, 6)}`;
  if (data.reportsTo) {
    const parent = db.prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?").get(data.reportsTo, companyId);
    if (!parent) throw new Error("reportsTo agent not found in this company");
  }

  const id = randomUUID();
  const now = nowEpoch();
  const adapterType = data.adapterType ?? data.runtimeType ?? "claude_local";
  const adapterConfig = data.adapterConfig ?? data.runtimeConfig ?? {};
  const budgetMonthlyCents = data.budgetMonthlyCents ?? data.monthlyBudget ?? null;

  db.prepare(
    `INSERT INTO agents (
      id, company_id, name, url_key, role, title, icon, status, reports_to,
      capabilities, runtime_type, runtime_config, monthly_budget, current_month_spend,
      permissions, metadata, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    id,
    companyId,
    data.name,
    urlKey,
    data.role ?? "general",
    data.title ?? null,
    data.icon ?? null,
    data.reportsTo ?? null,
    data.capabilities ? JSON.stringify(data.capabilities) : "[]",
    adapterType,
    JSON.stringify(adapterConfig),
    budgetMonthlyCents,
    data.permissions ? JSON.stringify(data.permissions) : "{}",
    data.metadata ? JSON.stringify(data.metadata) : "{}",
    now,
    now,
  );

  const instanceDir = opts.instanceDir ?? resolveConfig().instanceDir;
  agentInstructionService.ensureDefaultBundle(companyId, id, { instanceDir });
  const row = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as any;
  db.prepare(
    `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
     VALUES (?, ?, ?, ?, 'agent.created', 'agent', ?, ?, ?)`,
  ).run(
    randomUUID(),
    companyId,
    opts.actorType ?? "system",
    opts.actorId ?? null,
    id,
    JSON.stringify({ urlKey }),
    now,
  );
  return row;
}

function createCompanyInline(data: Record<string, any>, actor: { actorType?: string | null; actorId?: string | null }) {
  const db = getSqlite();
  if (!data.name) throw new Error("name is required");
  const id = randomUUID();
  let prefix = generateCompanyPrefix(data.name);
  let attempt = 0;
  while (attempt < 100) {
    const exists = db.prepare("SELECT id FROM companies WHERE issue_prefix = ?").get(prefix);
    if (!exists) break;
    prefix = generateRandomCompanyPrefix();
    attempt += 1;
  }

  const now = nowEpoch();
  const budgetMonthlyCents = data.budgetMonthlyCents ?? data.monthlyBudget ?? null;
  const requireBoardApproval = data.requireBoardApprovalForNewAgents ?? data.requireBoardApproval ?? false;
  const feedbackSharing = data.feedbackDataSharingEnabled ?? data.feedbackSharing ?? false;
  db.prepare(
    `INSERT INTO companies (
      id, name, description, issue_prefix, issue_counter, brand_color, logo_asset_id,
      monthly_budget, require_board_approval, feedback_sharing, consent_at, consent_by_user_id,
      terms_version, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
  ).run(
    id,
    data.name,
    data.description ?? null,
    prefix,
    data.brandColor ?? null,
    data.logoAssetId ?? null,
    budgetMonthlyCents,
    requireBoardApproval ? 1 : 0,
    feedbackSharing ? 1 : 0,
    feedbackSharing ? now : null,
    feedbackSharing ? actor.actorId ?? null : null,
    feedbackSharing ? data.feedbackDataSharingTermsVersion ?? null : null,
    now,
    now,
  );
  const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(id) as any;
  db.prepare(
    `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
     VALUES (?, ?, ?, ?, 'company.created', 'company', ?, ?, ?)`,
  ).run(
    randomUUID(),
    id,
    actor.actorType ?? "system",
    actor.actorId ?? null,
    id,
    JSON.stringify({ issuePrefix: prefix }),
    now,
  );
  return row;
}

function getExecutionPolicyInline(companyId: string, id: string) {
  const issue = getIssueById(companyId, id);
  if (!issue) return null;
  return {
    issueId: id,
    executionPolicy: parseExecutionPolicy(issue.executionPolicy),
    executionState: parseExecutionState(issue.executionState),
  };
}

function currentExecutionPolicyStageSnapshot(companyId: string, id: string): StageSnapshot | null {
  const current = getExecutionPolicyInline(companyId, id);
  if (!current) return null;
  return snapshotFromState(current.executionPolicy, current.executionState);
}

function executionPolicyProgress(companyId: string, id: string) {
  const current = getExecutionPolicyInline(companyId, id);
  const stages = current?.executionPolicy?.stages ?? [];
  const completed = new Set(
    current?.executionState?.completedStageIds ??
      current?.executionState?.completedStages ??
      [],
  );
  return {
    stageCount: stages.length,
    completedStageCount: completed.size,
    remainingStageCount: stages.filter((stage) => !completed.has(stage.id)).length,
  };
}

function executionPolicyStageAgent(
  stageType: ExecutionStageType,
  ctx: any,
  input: IssueExecutionPolicyInput,
): AgentLike {
  return {
    id: `policy.${stageType}`,
    async generate() {
      const current = getExecutionPolicyInline(input.companyId, input.issueId);
      const state = parseExecutionState(current?.executionState);
      const stageId = state?.currentStageId ?? null;
      const snapshot = state?.currentStageType === stageType
        ? prepareExecutionPolicyStageInline(input.companyId, input.issueId, {
            workflowRunId: ctx.runId,
            approvalNodeId: stageType === "approval" && stageId ? `policy.approval-${stageId}` : null,
            approvalIteration: 0,
            actor: workflowActor(input),
          })
        : currentExecutionPolicyStageSnapshot(input.companyId, input.issueId);
      const output = {
        status: snapshot ? "succeeded" as const : "failed" as const,
        summary: JSON.stringify(snapshot ?? { terminal: true, status: "none" }),
        costCents: 0,
        error: snapshot ? null : "Issue not found",
      };
      return {
        text: JSON.stringify(output),
        output,
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    },
  };
}

function startExecutionPolicyInline(
  companyId: string,
  id: string,
  opts?: {
    workflowRunId?: string | null;
    actor?: ExecutionActor | null;
    preferredParticipant?: ExecutionPrincipal | null;
    approvalNodeId?: string | null;
    approvalIteration?: number | null;
  },
) {
  const db = getSqlite();
  const issue = db.prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?").get(id, companyId) as Record<string, any> | undefined;
  if (!issue) return null;

  const policy = parseExecutionPolicy(issue.execution_policy);
  if (!policy) {
    return { started: false, terminal: true, issue: getIssueById(companyId, id), snapshot: snapshotFromState(null, null) };
  }

  const previousState = parseExecutionState(issue.execution_state);
  if (previousState?.status === "pending") {
    let nextState = previousState;
    const stage = findStage(policy, previousState);
    if (stage) {
      const approvalId = ensureStageApproval({
        companyId,
        issue,
        stage,
        state: nextState,
        actor: opts?.actor,
      });
      if (
        nextState.workflowRunId !== (opts?.workflowRunId ?? nextState.workflowRunId ?? null) ||
        nextState.currentApprovalId !== approvalId ||
        nextState.approvalNodeId !== (opts?.approvalNodeId ?? nextState.approvalNodeId ?? null) ||
        nextState.approvalIteration !== (opts?.approvalIteration ?? nextState.approvalIteration ?? null)
      ) {
        nextState = {
          ...nextState,
          workflowRunId: opts?.workflowRunId ?? nextState.workflowRunId ?? null,
          currentApprovalId: approvalId,
          approvalNodeId: opts?.approvalNodeId ?? nextState.approvalNodeId ?? null,
          approvalIteration: opts?.approvalIteration ?? nextState.approvalIteration ?? null,
        };
        updateIssueFields(companyId, id, { executionState: nextState });
      }
    }
    return {
      started: false,
      terminal: false,
      issue: getIssueById(companyId, id),
      snapshot: snapshotFromState(policy, nextState),
    };
  }

  if (previousState?.status === "completed") {
    return {
      started: false,
      terminal: true,
      issue: getIssueById(companyId, id),
      snapshot: snapshotFromState(policy, previousState),
    };
  }

  const stage =
    previousState?.status === "changes_requested"
      ? findStage(policy, previousState) ?? nextPendingStage(policy, previousState)
      : nextPendingStage(policy, previousState);
  if (!stage) {
    return {
      started: false,
      terminal: true,
      issue: getIssueById(companyId, id),
      snapshot: snapshotFromState(policy, previousState),
    };
  }

  const returnAssignee = previousState?.returnAssignee ?? assigneePrincipal(issue);
  const participant = selectStageParticipant(stage, {
    preferred:
      previousState?.status === "changes_requested"
        ? previousState.currentParticipant ?? opts?.preferredParticipant ?? null
        : opts?.preferredParticipant ?? null,
    exclude: returnAssignee,
  });
  if (!participant) throw new Error(`No eligible ${stage.type} participant is configured for this issue`);

  let state = buildPendingState({
    policy,
    previous: previousState,
    stage,
    participant,
    returnAssignee,
    workflowRunId: opts?.workflowRunId ?? previousState?.workflowRunId ?? null,
    approvalNodeId: opts?.approvalNodeId ?? null,
    approvalIteration: opts?.approvalIteration ?? null,
  });
  const approvalId = ensureStageApproval({ companyId, issue, stage, state, actor: opts?.actor });
  state = { ...state, currentApprovalId: approvalId };

  updateIssueFields(companyId, id, {
    status: "in_review",
    ...patchForPrincipal(participant),
    checkoutRunId: null,
    executionRunId: opts?.workflowRunId ?? null,
    executionLockAt: null,
    executionState: state,
  });

  enqueueExecutionWakeup({
    companyId,
    issueId: id,
    principal: participant,
    reason: stage.type === "approval" ? "execution_approval_requested" : "execution_review_requested",
    actor: opts?.actor,
    payload: {
      stageId: stage.id,
      stageType: stage.type,
      workflowRunId: opts?.workflowRunId ?? null,
    },
  });
  logExecutionActivity({
    companyId,
    issueId: id,
    action: "issue.execution_stage_started",
    actor: opts?.actor,
    details: {
      stageId: stage.id,
      stageType: stage.type,
      participant,
      workflowRunId: opts?.workflowRunId ?? null,
    },
  });

  return {
    started: true,
    terminal: false,
    issue: getIssueById(companyId, id),
    snapshot: snapshotFromState(policy, state),
  };
}

function prepareExecutionPolicyStageInline(
  companyId: string,
  id: string,
  opts?: {
    workflowRunId?: string | null;
    approvalNodeId?: string | null;
    approvalIteration?: number | null;
    actor?: ExecutionActor | null;
  },
) {
  const db = getSqlite();
  const started = startExecutionPolicyInline(companyId, id, opts);
  if (!started) return null;

  const issue = db.prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?").get(id, companyId) as Record<string, any> | undefined;
  if (!issue) return null;

  const policy = parseExecutionPolicy(issue.execution_policy);
  let state = parseExecutionState(issue.execution_state);
  const stage = policy ? findStage(policy, state) : null;

  if (policy && state?.status === "pending" && stage) {
    const approvalId = ensureStageApproval({ companyId, issue, stage, state, actor: opts?.actor });
    const nextState = {
      ...state,
      workflowRunId: opts?.workflowRunId ?? state.workflowRunId ?? null,
      currentApprovalId: approvalId,
      approvalNodeId: opts?.approvalNodeId ?? state.approvalNodeId ?? null,
      approvalIteration: opts?.approvalIteration ?? state.approvalIteration ?? null,
    };
    if (JSON.stringify(nextState) !== JSON.stringify(state)) {
      updateIssueFields(companyId, id, { executionState: nextState });
      state = nextState;
    }
  }

  return snapshotFromState(policy, state);
}

function recordExecutionDecisionInline(
  companyId: string,
  id: string,
  data: {
    outcome: ExecutionOutcome;
    note: string;
    actor?: ExecutionActor | null;
    allowBoardOverride?: boolean;
  },
) {
  const note = data.note?.trim();
  if (!note) throw new Error("Execution decisions require a note");

  const db = getSqlite();
  const issue = db.prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?").get(id, companyId) as Record<string, any> | undefined;
  if (!issue) return null;

  const policy = parseExecutionPolicy(issue.execution_policy);
  const state = parseExecutionState(issue.execution_state);
  if (!policy || !state || state.status !== "pending") {
    throw new Error("Issue does not have a pending execution stage");
  }

  const stage = findStage(policy, state);
  if (!stage) throw new Error("Current execution stage is no longer configured");
  if (!state.currentParticipant || !stageHasParticipant(stage, state.currentParticipant)) {
    throw new Error("Current execution participant is no longer configured");
  }

  const actor = actorPrincipal(data.actor) ?? state.currentParticipant;
  if (!data.allowBoardOverride && !principalsEqual(actor, state.currentParticipant)) {
    throw new Error("Only the active reviewer or approver can decide this execution stage");
  }

  const stageIndex = state.currentStageIndex ?? policy.stages.findIndex((candidate) => candidate.id === stage.id);
  const decisionId = insertExecutionDecision({
    companyId,
    issueId: id,
    stage,
    stageIndex: stageIndex >= 0 ? stageIndex : 0,
    actor,
    outcome: data.outcome,
    note,
    runId: data.actor?.runId ?? null,
  });

  updateApprovalDecision(state.currentApprovalId, data.outcome, note, data.actor);

  if (data.outcome === "changes_requested") {
    if (!state.returnAssignee) throw new Error("This execution stage has no return assignee");
    const nextState = buildChangesRequestedState(state, stage, decisionId);
    updateIssueFields(companyId, id, {
      status: "in_progress",
      ...patchForPrincipal(state.returnAssignee),
      checkoutRunId: null,
      executionRunId: null,
      executionLockAt: null,
      executionState: nextState,
    });
    enqueueExecutionWakeup({
      companyId,
      issueId: id,
      principal: state.returnAssignee,
      reason: "execution_changes_requested",
      actor: data.actor,
      payload: { stageId: stage.id, stageType: stage.type, decisionId },
    });
    logExecutionActivity({
      companyId,
      issueId: id,
      action: "issue.execution_changes_requested",
      actor: data.actor,
      details: { stageId: stage.id, stageType: stage.type, decisionId, note },
    });
    return {
      decisionId,
      terminal: true,
      issue: getIssueById(companyId, id),
      snapshot: snapshotFromState(policy, nextState),
    };
  }

  const completedStageIds = Array.from(new Set([...(state.completedStageIds ?? []), stage.id]));
  const approvedState: ExecutionState = {
    ...state,
    completedStages: completedStageIds,
    completedStageIds,
    lastDecision: "approved",
    lastDecisionId: decisionId,
    lastDecisionOutcome: "approved",
    currentApprovalId: null,
    approvalNodeId: null,
    approvalIteration: null,
  };
  const nextStage = nextPendingStage(policy, approvedState);

  if (!nextStage) {
    const completedState = buildCompletedState(state, stage, decisionId);
    updateIssueFields(companyId, id, {
      status: "done",
      completedAt: nowEpoch(),
      checkoutRunId: null,
      executionRunId: null,
      executionLockAt: null,
      executionState: completedState,
    });
    logExecutionActivity({
      companyId,
      issueId: id,
      action: "issue.execution_policy_completed",
      actor: data.actor,
      details: { stageId: stage.id, stageType: stage.type, decisionId },
    });
    return {
      decisionId,
      terminal: true,
      issue: getIssueById(companyId, id),
      snapshot: snapshotFromState(policy, completedState),
    };
  }

  const participant = selectStageParticipant(nextStage, { exclude: state.returnAssignee });
  if (!participant) throw new Error(`No eligible ${nextStage.type} participant is configured for this issue`);

  let nextState = buildPendingState({
    policy,
    previous: approvedState,
    stage: nextStage,
    participant,
    returnAssignee: state.returnAssignee,
    workflowRunId: state.workflowRunId ?? null,
  });
  const approvalId = ensureStageApproval({ companyId, issue, stage: nextStage, state: nextState, actor: data.actor });
  nextState = { ...nextState, currentApprovalId: approvalId };

  updateIssueFields(companyId, id, {
    status: "in_review",
    ...patchForPrincipal(participant),
    checkoutRunId: null,
    executionRunId: state.workflowRunId ?? null,
    executionLockAt: null,
    executionState: nextState,
  });

  enqueueExecutionWakeup({
    companyId,
    issueId: id,
    principal: participant,
    reason: nextStage.type === "approval" ? "execution_approval_requested" : "execution_review_requested",
    actor: data.actor,
    payload: { stageId: nextStage.id, stageType: nextStage.type, decisionId },
  });
  logExecutionActivity({
    companyId,
    issueId: id,
    action: "issue.execution_stage_advanced",
    actor: data.actor,
    details: {
      decisionId,
      completedStageId: stage.id,
      nextStageId: nextStage.id,
      nextStageType: nextStage.type,
      participant,
    },
  });

  return {
    decisionId,
    terminal: false,
    issue: getIssueById(companyId, id),
    snapshot: snapshotFromState(policy, nextState),
  };
}

function workflowActor(input: IssueExecutionPolicyInput): ExecutionActor {
  return {
    actorType: input.actorType ?? "system",
    actorId: input.actorId ?? input.actorAgentId ?? input.actorUserId ?? null,
    agentId: input.actorAgentId ?? null,
    userId: input.actorUserId ?? null,
  };
}

function workflowActorFromMutation(input: IssueMutationInput): ExecutionActor {
  return {
    actorType: input.actorType ?? "system",
    actorId: input.actorId ?? input.actorAgentId ?? input.actorUserId ?? null,
    agentId: input.actorAgentId ?? null,
    userId: input.actorUserId ?? null,
    runId: input.runId ?? input.heartbeatRunId ?? null,
  };
}

function normalizeExecutionPolicy(input: unknown): ExecutionPolicy | null {
  if (input == null) return null;
  const raw = parseJsonObject(input);
  if (!raw) throw new Error("Invalid execution policy");

  const stages = Array.isArray(raw.stages) ? raw.stages : [];
  const normalizedStages: ExecutionStage[] = [];

  for (const rawStage of stages) {
    if (!isRecord(rawStage)) continue;
    const type = rawStage.type === "approval" ? "approval" : rawStage.type === "review" ? "review" : null;
    if (!type) continue;

    const participants = (Array.isArray(rawStage.participants) ? rawStage.participants : [])
      .map(normalizeParticipant)
      .filter((participant): participant is ExecutionParticipant => Boolean(participant));

    const deduped: ExecutionParticipant[] = [];
    const seen = new Set<string>();
    for (const participant of participants) {
      const key = principalKey(participant);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      deduped.push(participant);
    }

    if (deduped.length === 0) continue;
    normalizedStages.push({
      id: typeof rawStage.id === "string" && rawStage.id ? rawStage.id : randomUUID(),
      type,
      approvalsNeeded: 1,
      participants: deduped,
    });
  }

  if (normalizedStages.length === 0) return null;
  return {
    mode: raw.mode === "auto" ? "auto" : "normal",
    commentRequired: raw.commentRequired !== false,
    stages: normalizedStages,
  };
}

function parseExecutionPolicy(input: unknown): ExecutionPolicy | null {
  try {
    return normalizeExecutionPolicy(input);
  } catch {
    return null;
  }
}

function parseExecutionState(input: unknown): ExecutionState | null {
  const raw = parseJsonObject(input);
  if (!raw) return null;

  const status =
    raw.status === "pending" ||
    raw.status === "changes_requested" ||
    raw.status === "completed" ||
    raw.status === "idle"
      ? raw.status
      : "idle";
  const currentStageId =
    typeof raw.currentStageId === "string"
      ? raw.currentStageId
      : typeof raw.currentStage === "string"
        ? raw.currentStage
        : null;
  const completedStageIds = Array.isArray(raw.completedStageIds)
    ? raw.completedStageIds.filter((stageId): stageId is string => typeof stageId === "string")
    : Array.isArray(raw.completedStages)
      ? raw.completedStages.filter((stageId): stageId is string => typeof stageId === "string")
      : [];
  const lastDecisionOutcome =
    raw.lastDecisionOutcome === "approved" || raw.lastDecisionOutcome === "changes_requested"
      ? raw.lastDecisionOutcome
      : raw.lastDecision === "approved" || raw.lastDecision === "changes_requested"
        ? raw.lastDecision
        : null;

  return {
    status,
    currentStage: currentStageId,
    currentStageId,
    currentStageIndex: typeof raw.currentStageIndex === "number" ? raw.currentStageIndex : null,
    currentStageType: raw.currentStageType === "review" || raw.currentStageType === "approval" ? raw.currentStageType : null,
    currentParticipant: normalizePrincipal(raw.currentParticipant),
    returnAssignee: normalizePrincipal(raw.returnAssignee),
    completedStages: completedStageIds,
    completedStageIds,
    lastDecision: lastDecisionOutcome,
    lastDecisionId: typeof raw.lastDecisionId === "string" ? raw.lastDecisionId : null,
    lastDecisionOutcome,
    workflowRunId: typeof raw.workflowRunId === "string" ? raw.workflowRunId : null,
    currentApprovalId: typeof raw.currentApprovalId === "string" ? raw.currentApprovalId : null,
    approvalNodeId: typeof raw.approvalNodeId === "string" ? raw.approvalNodeId : null,
    approvalIteration: typeof raw.approvalIteration === "number" ? raw.approvalIteration : null,
  };
}

function parseStageSnapshot(value: unknown): StageSnapshot | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value) as Partial<StageSnapshot>;
    return {
      terminal: parsed.terminal === true,
      status: parsed.status ?? "none",
      stageId: typeof parsed.stageId === "string" ? parsed.stageId : null,
      stageIndex: typeof parsed.stageIndex === "number" ? parsed.stageIndex : null,
      stageType: parsed.stageType === "review" || parsed.stageType === "approval" ? parsed.stageType : null,
      participantType: parsed.participantType === "agent" || parsed.participantType === "user" ? parsed.participantType : null,
      participantId: typeof parsed.participantId === "string" ? parsed.participantId : null,
      approvalId: typeof parsed.approvalId === "string" ? parsed.approvalId : null,
      approvalNodeId: typeof parsed.approvalNodeId === "string" ? parsed.approvalNodeId : null,
      approvalIteration: typeof parsed.approvalIteration === "number" ? parsed.approvalIteration : null,
    };
  } catch {
    return null;
  }
}

function parseTerminal(value: unknown): boolean {
  const snapshot = parseStageSnapshot(value);
  return snapshot?.terminal === true;
}

function normalizePrincipal(value: unknown): ExecutionPrincipal | null {
  if (!isRecord(value)) return null;
  const type = value.type === "user" || value.userId || value.user_id ? "user" : "agent";
  if (type === "agent") {
    const agentId = value.agentId ?? value.agent_id ?? value.participantId ?? value.principalId ?? null;
    return typeof agentId === "string" && agentId ? { type: "agent", agentId, userId: null } : null;
  }

  const userId = value.userId ?? value.user_id ?? value.participantId ?? value.principalId ?? null;
  return typeof userId === "string" && userId ? { type: "user", agentId: null, userId } : null;
}

function normalizeParticipant(input: unknown): ExecutionParticipant | null {
  if (typeof input === "string" && input.trim()) {
    return { id: randomUUID(), type: "agent", agentId: input.trim(), userId: null };
  }
  if (!isRecord(input)) return null;

  const explicitAgentId = input.agentId ?? input.agent_id;
  const explicitUserId = input.userId ?? input.user_id;
  const type: PrincipalType = input.type === "user" || explicitUserId ? "user" : "agent";
  const principalId =
    type === "agent"
      ? explicitAgentId ?? input.participantId ?? input.principalId ?? (input.type === "agent" ? input.id : null)
      : explicitUserId ?? input.participantId ?? input.principalId ?? (input.type === "user" ? input.id : null);
  if (typeof principalId !== "string" || !principalId) return null;

  const id = typeof input.id === "string" && input.id && input.id !== principalId ? input.id : randomUUID();
  return type === "agent"
    ? { id, type, agentId: principalId, userId: null }
    : { id, type, agentId: null, userId: principalId };
}

function principalKey(principal: ExecutionPrincipal | null | undefined): string | null {
  if (!principal) return null;
  return principal.type === "agent"
    ? principal.agentId ? `agent:${principal.agentId}` : null
    : principal.userId ? `user:${principal.userId}` : null;
}

function principalsEqual(left: ExecutionPrincipal | null | undefined, right: ExecutionPrincipal | null | undefined): boolean {
  const leftKey = principalKey(left);
  return Boolean(leftKey && leftKey === principalKey(right));
}

function assigneePrincipal(issue: Record<string, any>): ExecutionPrincipal | null {
  const agentId = issue.agent_assignee_id ?? issue.agentAssigneeId ?? null;
  if (typeof agentId === "string" && agentId) return { type: "agent", agentId, userId: null };
  const userId = issue.human_assignee_id ?? issue.humanAssigneeId ?? null;
  if (typeof userId === "string" && userId) return { type: "user", agentId: null, userId };
  return null;
}

function actorPrincipal(actor?: ExecutionActor | null): ExecutionPrincipal | null {
  if (!actor) return null;
  if (actor.agentId) return { type: "agent", agentId: actor.agentId, userId: null };
  if (actor.userId) return { type: "user", agentId: null, userId: actor.userId };
  return null;
}

function stageParticipantPrincipal(participant: ExecutionParticipant): ExecutionPrincipal {
  return { type: participant.type, agentId: participant.agentId, userId: participant.userId };
}

function patchForPrincipal(principal: ExecutionPrincipal | null) {
  return principal?.type === "agent"
    ? { agentAssigneeId: principal.agentId, humanAssigneeId: null }
    : principal?.type === "user"
      ? { agentAssigneeId: null, humanAssigneeId: principal.userId }
      : { agentAssigneeId: null, humanAssigneeId: null };
}

function stageHasParticipant(stage: ExecutionStage, principal: ExecutionPrincipal | null): boolean {
  if (!principal) return false;
  return stage.participants.some((participant) => principalsEqual(participant, principal));
}

function selectStageParticipant(
  stage: ExecutionStage,
  opts?: { preferred?: ExecutionPrincipal | null; exclude?: ExecutionPrincipal | null },
): ExecutionPrincipal | null {
  const candidates = stage.participants
    .map(stageParticipantPrincipal)
    .filter((participant) => !principalsEqual(participant, opts?.exclude ?? null));
  if (opts?.preferred) {
    const preferred = candidates.find((candidate) => principalsEqual(candidate, opts.preferred ?? null));
    if (preferred) return preferred;
  }
  return candidates[0] ?? null;
}

function findStage(policy: ExecutionPolicy, state: ExecutionState | null): ExecutionStage | null {
  if (!state?.currentStageId) return null;
  return policy.stages.find((stage) => stage.id === state.currentStageId) ?? null;
}

function nextPendingStage(policy: ExecutionPolicy, state: ExecutionState | null): ExecutionStage | null {
  const completed = new Set(state?.completedStageIds ?? state?.completedStages ?? []);
  return policy.stages.find((stage) => !completed.has(stage.id)) ?? null;
}

function buildPendingState(input: {
  policy: ExecutionPolicy;
  previous: ExecutionState | null;
  stage: ExecutionStage;
  participant: ExecutionPrincipal;
  returnAssignee: ExecutionPrincipal | null;
  workflowRunId?: string | null;
  approvalNodeId?: string | null;
  approvalIteration?: number | null;
  approvalId?: string | null;
}): ExecutionState {
  const stageIndex = input.policy.stages.findIndex((stage) => stage.id === input.stage.id);
  const completedStageIds = input.previous?.completedStageIds ?? input.previous?.completedStages ?? [];
  return {
    status: "pending",
    currentStage: input.stage.id,
    currentStageId: input.stage.id,
    currentStageIndex: stageIndex >= 0 ? stageIndex : null,
    currentStageType: input.stage.type,
    currentParticipant: input.participant,
    returnAssignee: input.returnAssignee,
    completedStages: completedStageIds,
    completedStageIds,
    lastDecision: input.previous?.lastDecisionOutcome ?? input.previous?.lastDecision ?? null,
    lastDecisionId: input.previous?.lastDecisionId ?? null,
    lastDecisionOutcome: input.previous?.lastDecisionOutcome ?? input.previous?.lastDecision ?? null,
    workflowRunId: input.workflowRunId ?? input.previous?.workflowRunId ?? null,
    currentApprovalId: input.approvalId ?? null,
    approvalNodeId: input.approvalNodeId ?? null,
    approvalIteration: input.approvalIteration ?? null,
  };
}

function buildCompletedState(previous: ExecutionState, stage: ExecutionStage, decisionId: string): ExecutionState {
  const completedStageIds = Array.from(new Set([...(previous.completedStageIds ?? []), stage.id]));
  return {
    ...previous,
    status: "completed",
    currentStage: null,
    currentStageId: null,
    currentStageIndex: null,
    currentStageType: null,
    currentParticipant: null,
    completedStages: completedStageIds,
    completedStageIds,
    lastDecision: "approved",
    lastDecisionId: decisionId,
    lastDecisionOutcome: "approved",
    currentApprovalId: null,
    approvalNodeId: null,
    approvalIteration: null,
  };
}

function buildChangesRequestedState(previous: ExecutionState, stage: ExecutionStage, decisionId: string): ExecutionState {
  return {
    ...previous,
    status: "changes_requested",
    currentStage: stage.id,
    currentStageId: stage.id,
    currentStageType: stage.type,
    lastDecision: "changes_requested",
    lastDecisionId: decisionId,
    lastDecisionOutcome: "changes_requested",
    currentApprovalId: null,
    approvalNodeId: null,
    approvalIteration: null,
  };
}

function principalTypeAndId(principal: ExecutionPrincipal | null) {
  if (!principal) return { participantType: null, participantId: null };
  return principal.type === "agent"
    ? { participantType: "agent" as const, participantId: principal.agentId }
    : { participantType: "user" as const, participantId: principal.userId };
}

function updateIssueFields(companyId: string, id: string, data: Record<string, any>) {
  const now = nowEpoch();
  const patch = { ...data };
  if ("executionPolicy" in patch && isRecord(patch.executionPolicy)) patch.executionPolicy = JSON.stringify(patch.executionPolicy);
  if ("executionState" in patch && isRecord(patch.executionState)) patch.executionState = JSON.stringify(patch.executionState);
  if ("ancestors" in patch && Array.isArray(patch.ancestors)) patch.ancestors = JSON.stringify(patch.ancestors);
  if ("assigneeRuntimeOverrides" in patch && typeof patch.assigneeRuntimeOverrides === "object") {
    patch.assigneeRuntimeOverrides = JSON.stringify(patch.assigneeRuntimeOverrides);
  }

  const { clause, params } = buildSetClause(patch, [
    "title",
    "description",
    "status",
    "priority",
    "projectId",
    "projectWorkspaceId",
    "goalId",
    "parentId",
    "ancestors",
    "agentAssigneeId",
    "humanAssigneeId",
    "checkoutRunId",
    "executionRunId",
    "executionAgentKey",
    "executionLockAt",
    "billingCode",
    "assigneeRuntimeOverrides",
    "executionPolicy",
    "executionState",
    "executionWorkspaceId",
    "executionWorkspacePreference",
    "startedAt",
    "completedAt",
    "cancelledAt",
    "hiddenAt",
  ]);
  if (!clause) return;
  getSqlite().prepare(`UPDATE issues SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
    .run(...params, now, id, companyId);
}

function logExecutionActivity(input: {
  companyId: string;
  issueId: string;
  action: string;
  actor?: ExecutionActor | null;
  details?: Record<string, unknown>;
}) {
  getSqlite()
    .prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, ?, 'issue', ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      input.companyId,
      input.actor?.actorType ?? "system",
      input.actor?.actorId ?? input.actor?.agentId ?? input.actor?.userId ?? null,
      input.action,
      input.issueId,
      JSON.stringify(input.details ?? {}),
      nowEpoch(),
    );
}

function enqueueExecutionWakeup(input: {
  companyId: string;
  issueId: string;
  principal: ExecutionPrincipal | null;
  reason: string;
  actor?: ExecutionActor | null;
  payload?: Record<string, unknown>;
}) {
  if (input.principal?.type !== "agent" || !input.principal.agentId) return null;
  const id = randomUUID();
  const now = nowEpoch();
  getSqlite()
    .prepare(
      `INSERT INTO wakeup_requests (id, company_id, agent_id, source, trigger_detail, reason, payload, requested_by_type, requested_by_id, idempotency_key, status, created_at, updated_at)
       VALUES (?, ?, ?, 'assignment', 'system', ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .run(
      id,
      input.companyId,
      input.principal.agentId,
      input.reason,
      JSON.stringify({
        issueId: input.issueId,
        source: "issue.execution_policy",
        ...(input.payload ?? {}),
      }),
      input.actor?.actorType ?? "system",
      input.actor?.actorId ?? input.actor?.agentId ?? input.actor?.userId ?? "system",
      `execution:${input.issueId}:${input.reason}:${randomUUID()}`,
      now,
      now,
    );
  return id;
}

function insertExecutionDecision(input: {
  companyId: string;
  issueId: string;
  stage: ExecutionStage;
  stageIndex: number;
  actor: ExecutionPrincipal;
  outcome: ExecutionOutcome;
  note: string;
  runId?: string | null;
}) {
  const db = getSqlite();
  const id = randomUUID();
  const now = nowEpoch();
  const columns = tableColumns("execution_decisions");

  if (columns.has("stage_id")) {
    db.prepare(
      `INSERT INTO execution_decisions (id, company_id, issue_id, stage_id, stage_type, actor_agent_id, actor_user_id, outcome, body, created_by_run_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.companyId,
      input.issueId,
      input.stage.id,
      input.stage.type,
      input.actor.type === "agent" ? input.actor.agentId : null,
      input.actor.type === "user" ? input.actor.userId : null,
      input.outcome,
      input.note,
      input.runId ?? null,
      now,
      now,
    );
  } else {
    const { participantType, participantId } = principalTypeAndId(input.actor);
    db.prepare(
      `INSERT INTO execution_decisions (id, company_id, issue_id, stage_index, participant_type, participant_id, decision, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, input.companyId, input.issueId, input.stageIndex, participantType, participantId, input.outcome, input.note, now);
  }

  return id;
}

function ensureStageApproval(input: {
  companyId: string;
  issue: Record<string, any>;
  stage: ExecutionStage;
  state: ExecutionState;
  actor?: ExecutionActor | null;
}) {
  if (input.stage.type !== "approval") return input.state.currentApprovalId ?? null;
  const db = getSqlite();
  if (input.state.currentApprovalId) {
    const existing = db.prepare("SELECT id FROM approvals WHERE id = ? AND company_id = ?").get(input.state.currentApprovalId, input.companyId);
    if (existing) return input.state.currentApprovalId;
  }

  const id = randomUUID();
  const now = nowEpoch();
  const identifier = input.issue.identifier ?? input.issue.id;
  db.prepare(
    `INSERT INTO approvals (id, company_id, type, title, description, payload, requester_id, requester_type, status, linked_issue_id, created_at, updated_at)
     VALUES (?, ?, 'issue_execution_approval', ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
  ).run(
    id,
    input.companyId,
    `Approve ${identifier}: ${input.issue.title}`,
    `Execution policy approval for ${identifier}`,
    JSON.stringify(redactSensitiveFields({
      issueId: input.issue.id,
      stageId: input.stage.id,
      stageType: input.stage.type,
      participant: input.state.currentParticipant,
    })),
    input.actor?.actorId ?? input.actor?.agentId ?? input.actor?.userId ?? "system",
    input.actor?.actorType ?? "system",
    input.issue.id,
    now,
    now,
  );

  logExecutionActivity({
    companyId: input.companyId,
    issueId: input.issue.id,
    action: "issue.execution_approval_created",
    actor: input.actor,
    details: { approvalId: id, stageId: input.stage.id },
  });

  return id;
}

function updateApprovalDecision(approvalId: string | null | undefined, outcome: ExecutionOutcome, note: string, actor?: ExecutionActor | null) {
  if (!approvalId) return;
  const status = outcome === "approved" ? "approved" : "revision_requested";
  const now = nowEpoch();
  getSqlite()
    .prepare("UPDATE approvals SET status = ?, decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ?")
    .run(status, note, actor?.userId ?? actor?.actorId ?? actor?.agentId ?? null, now, now, approvalId);
}

function snapshotFromState(policy: ExecutionPolicy | null, state: ExecutionState | null): StageSnapshot {
  if (!policy || !state) {
    return {
      terminal: true,
      status: "none",
      stageId: null,
      stageIndex: null,
      stageType: null,
      participantType: null,
      participantId: null,
      approvalId: null,
      approvalNodeId: null,
      approvalIteration: null,
    };
  }

  const { participantType, participantId } = principalTypeAndId(state.currentParticipant);
  return {
    terminal: state.status !== "pending",
    status: state.status,
    stageId: state.currentStageId,
    stageIndex: state.currentStageIndex,
    stageType: state.currentStageType,
    participantType,
    participantId,
    approvalId: state.currentApprovalId ?? null,
    approvalNodeId: state.approvalNodeId ?? null,
    approvalIteration: state.approvalIteration ?? null,
  };
}

function ensureRoutineSchedulingSchema() {
  const db = getSqlite();
  if (routineSchemaEnsured.has(db)) return;

  const triggerColumns = tableColumns("routine_triggers");
  addColumnIfMissing("routine_triggers", triggerColumns, "type", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "kind", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "cron_expression", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "timezone", "TEXT DEFAULT 'UTC'");
  addColumnIfMissing("routine_triggers", triggerColumns, "enabled", "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing("routine_triggers", triggerColumns, "next_run_at", "INTEGER");
  addColumnIfMissing("routine_triggers", triggerColumns, "last_fired_at", "INTEGER");
  addColumnIfMissing("routine_triggers", triggerColumns, "last_result", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "public_trigger_id", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "public_id", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "signing_mode", "TEXT DEFAULT 'none'");
  addColumnIfMissing("routine_triggers", triggerColumns, "signing_secret", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "secret_id", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "replay_window_sec", "INTEGER");
  addColumnIfMissing("routine_triggers", triggerColumns, "last_rotated_at", "INTEGER");

  const runColumns = tableColumns("routine_runs");
  addColumnIfMissing("routine_runs", runColumns, "triggered_at", "INTEGER");
  addColumnIfMissing("routine_runs", runColumns, "coalesced_into_run_id", "TEXT");

  db.prepare("UPDATE routine_triggers SET enabled = 1 WHERE enabled IS NULL").run();
  db.prepare("UPDATE routine_triggers SET kind = type WHERE kind IS NULL AND type IS NOT NULL").run();
  db.prepare("UPDATE routine_triggers SET type = kind WHERE type IS NULL AND kind IS NOT NULL").run();
  db.prepare("UPDATE routine_triggers SET public_id = public_trigger_id WHERE public_id IS NULL AND public_trigger_id IS NOT NULL").run();

  routineSchemaEnsured.add(db);
}

function tableColumns(table: string): Set<string> {
  const rows = getSqlite().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function addColumnIfMissing(table: string, columns: Set<string>, name: string, definition: string) {
  if (columns.has(name)) return;
  getSqlite().exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  columns.add(name);
}

function computeNextRunAt(cronExpression: string | null | undefined, timezone = "UTC", afterEpoch = nowEpoch()): number | null {
  if (!cronExpression) return null;
  const parsed = parseCronExpression(cronExpression);
  let candidate = Math.floor(afterEpoch / 60) * 60 + 60;
  const maxCandidate = candidate + 60 * 24 * 366 * 2 * 60;

  while (candidate <= maxCandidate) {
    if (cronMatches(parsed, zonedParts(new Date(candidate * 1000), timezone))) return candidate;
    candidate += 60;
  }
  return null;
}

function parseCronExpression(expression: string): ParsedCron {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("Only five-field cron expressions are supported");
  return {
    minute: parseCronField(parts[0], 0, 59),
    hour: parseCronField(parts[1], 0, 23),
    dayOfMonth: parseCronField(parts[2], 1, 31),
    month: parseCronField(parts[3], 1, 12, { nameParser: monthName }),
    dayOfWeek: parseCronField(parts[4], 0, 7, {
      normalize: (value) => (value === 7 ? 0 : value),
      nameParser: weekdayName,
    }),
  };
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  options: { normalize?: (value: number) => number; nameParser?: (value: string) => number | null } = {},
): CronField {
  const value = raw.trim().toLowerCase();
  const wildcard = value === "*" || value === "?";
  const values = new Set<number>();
  const normalize = options.normalize ?? ((item: number) => item);

  if (wildcard) {
    for (let current = min; current <= max; current += 1) values.add(normalize(current));
    return { raw, wildcard: true, values };
  }

  for (const segment of value.split(",")) {
    const [rangePart, stepPart] = segment.split("/");
    const step = stepPart ? Number.parseInt(stepPart, 10) : 1;
    if (!Number.isFinite(step) || step <= 0) throw new Error(`Invalid cron step: ${segment}`);

    let start: number;
    let end: number;
    if (rangePart === "*" || rangePart === "?") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [rangeStart, rangeEnd] = rangePart.split("-");
      start = parseCronNumber(rangeStart, min, max, options.nameParser);
      end = parseCronNumber(rangeEnd, min, max, options.nameParser);
    } else {
      start = parseCronNumber(rangePart, min, max, options.nameParser);
      end = stepPart ? max : start;
    }

    if (end < start) throw new Error(`Invalid cron range: ${segment}`);
    for (let current = start; current <= end; current += step) values.add(normalize(current));
  }

  return { raw, wildcard: false, values };
}

function parseCronNumber(value: string, min: number, max: number, nameParser?: (value: string) => number | null): number {
  const named = nameParser?.(value);
  const parsed = named ?? Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new Error(`Invalid cron value: ${value}`);
  return parsed;
}

function zonedParts(date: Date, timezone: string) {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
  }
  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    minute: Number.parseInt(get("minute"), 10),
    hour: Number.parseInt(get("hour"), 10),
    dayOfMonth: Number.parseInt(get("day"), 10),
    month: Number.parseInt(get("month"), 10),
    dayOfWeek: weekdayName(get("weekday")) ?? 0,
  };
}

function cronMatches(parsed: ParsedCron, parts: ReturnType<typeof zonedParts>): boolean {
  const monthMatches = parsed.month.values.has(parts.month);
  const hourMatches = parsed.hour.values.has(parts.hour);
  const minuteMatches = parsed.minute.values.has(parts.minute);
  const dayOfMonthMatches = parsed.dayOfMonth.values.has(parts.dayOfMonth);
  const dayOfWeekMatches = parsed.dayOfWeek.values.has(parts.dayOfWeek);
  const dayMatches =
    !parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard
      ? dayOfMonthMatches || dayOfWeekMatches
      : dayOfMonthMatches && dayOfWeekMatches;
  return monthMatches && dayMatches && hourMatches && minuteMatches;
}

function monthName(value: string): number | null {
  const names: Record<string, number> = {
    jan: 1,
    feb: 2,
    mar: 3,
    apr: 4,
    may: 5,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    oct: 10,
    nov: 11,
    dec: 12,
  };
  return names[value.toLowerCase()] ?? null;
}

function weekdayName(value: string): number | null {
  const names: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  return names[value.toLowerCase()] ?? null;
}

function getCurrentSpendForScope(companyId: string, scope: string, scopeId: string | null, start = monthStart()): number {
  const db = getSqlite();
  let sql: string;
  const params: any[] = [companyId];
  const timeFilter = start > 0 ? " AND occurred_at >= ?" : "";
  if (start > 0) params.push(start);

  switch (scope) {
    case "agent":
      sql = `SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE company_id = ?${timeFilter} AND agent_id = ?`;
      params.push(scopeId);
      break;
    case "project":
      sql = `SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE company_id = ?${timeFilter} AND project_id = ?`;
      params.push(scopeId);
      break;
    default:
      sql = `SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE company_id = ?${timeFilter}`;
  }
  const row = db.prepare(sql).get(...params) as { total: number };
  return Number(row?.total ?? 0);
}

function budgetWindowStart(policy: Pick<any, "window">): number {
  return policy.window === "lifetime" ? 0 : monthStart();
}

function budgetScopeId(companyId: string, policy: Pick<any, "scope" | "scope_id">): string {
  return policy.scope === "company" ? companyId : policy.scope_id ?? companyId;
}

function eventAppliesToPolicy(event: any | null, policy: any): boolean {
  if (!event) return false;
  if (policy.scope === "company") return event.company_id === policy.company_id;
  if (policy.scope === "agent") return event.agent_id === policy.scope_id;
  if (policy.scope === "project") return event.project_id === policy.scope_id;
  return false;
}

function budgetWarningAlreadyLogged(companyId: string, policyId: string, start: number): boolean {
  const row = getSqlite()
    .prepare(
      `SELECT id FROM activity_events
       WHERE company_id = ? AND action = 'budget.warning' AND entity_type = 'budget_policy'
         AND entity_id = ? AND created_at >= ?
       LIMIT 1`,
    )
    .get(companyId, policyId, start) as { id: string } | undefined;
  return !!row;
}

function logBudgetWarning(companyId: string, policy: any, observed: number, threshold: number, now: number) {
  const id = randomUUID();
  const scopeId = budgetScopeId(companyId, policy);
  const warningPct = Number(policy.warning_pct ?? 80);
  getSqlite()
    .prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id,
       details, created_at)
       VALUES (?, ?, 'system', 'budget-workflow', 'budget.warning', 'budget_policy', ?, ?, ?)`,
    )
    .run(
      id,
      companyId,
      policy.id,
      JSON.stringify({
        policyId: policy.id,
        scope: policy.scope,
        scopeId,
        thresholdType: "soft",
        warningPct,
        observedAmount: observed,
        threshold,
        window: policy.window,
        windowStart: budgetWindowStart(policy),
      }),
      now,
    );

  return { id, policyId: policy.id, scope: policy.scope, scopeId, currentSpend: observed, threshold, warningPct };
}

function activeBudgetIncidentForPolicy(companyId: string, policyId: string): { id: string } | undefined {
  return getSqlite()
    .prepare("SELECT id FROM budget_incidents WHERE budget_policy_id = ? AND status = 'active' AND company_id = ?")
    .get(policyId, companyId) as { id: string } | undefined;
}

function createBudgetIncident(companyId: string, policy: any, observed: number, now: number): string {
  const incidentId = randomUUID();
  getSqlite()
    .prepare(
      `INSERT INTO budget_incidents (id, company_id, budget_policy_id, observed_amount, threshold, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    )
    .run(incidentId, companyId, policy.id, observed, policy.amount, now, now);
  return incidentId;
}

function pauseBudgetScope(companyId: string, policy: any, now: number): { paused: boolean; cancelledRuns: number } {
  const db = getSqlite();
  const scopeId = budgetScopeId(companyId, policy);
  let paused = false;
  if (policy.scope === "company") {
    const result = db.prepare(`
      UPDATE companies
      SET status = 'paused', pause_reason = 'budget', paused_at = COALESCE(paused_at, ?), updated_at = ?
      WHERE id = ? AND status != 'paused'
    `).run(now, now, companyId);
    paused = Number(result.changes ?? 0) > 0;
  } else if (policy.scope === "agent") {
    const result = db.prepare(`
      UPDATE agents
      SET status = 'paused', pause_reason = 'budget', paused_at = COALESCE(paused_at, ?), updated_at = ?
      WHERE id = ? AND company_id = ? AND status NOT IN ('paused', 'terminated')
    `).run(now, now, scopeId, companyId);
    paused = Number(result.changes ?? 0) > 0;
  } else if (policy.scope === "project") {
    const result = db.prepare(`
      UPDATE projects
      SET status = 'paused', pause_reason = 'budget', paused_at = COALESCE(paused_at, ?), updated_at = ?
      WHERE id = ? AND company_id = ? AND status NOT IN ('paused', 'archived')
    `).run(now, now, scopeId, companyId);
    paused = Number(result.changes ?? 0) > 0;
  }
  return { paused, cancelledRuns: cancelActiveRunsForBudget(companyId, policy.scope, scopeId, now) };
}

function cancelActiveRunsForBudget(companyId: string, scope: string, scopeId: string, now: number): number {
  let sql =
    "UPDATE heartbeat_runs SET status = 'cancelled', error = COALESCE(error, ?), finished_at = COALESCE(finished_at, ?), updated_at = ? WHERE company_id = ? AND status IN ('queued', 'running')";
  const params: any[] = ["Cancelled by budget hard stop", now, now, companyId];
  if (scope === "agent") {
    sql += " AND agent_id = ?";
    params.push(scopeId);
  } else if (scope === "project") {
    sql += " AND project_id = ?";
    params.push(scopeId);
  }
  const result = getSqlite().prepare(sql).run(...params);
  return Number(result.changes ?? 0);
}

function entityResult(entityType: string, entityId: string | null, data: unknown, error: string | null) {
  return {
    status: error ? "failed" as const : "succeeded" as const,
    entityType,
    entityId,
    summary: error ?? `${entityType} ${entityId ?? ""}`.trim(),
    data: JSON.stringify(data ?? null),
    error,
  };
}

function getIssueById(companyId: string, id: string) {
  const db = getSqlite();
  const row = db.prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?").get(id, companyId) as Record<string, any> | undefined;
  if (!row) return null;
  const issue = toCamel(row);
  issue.ancestors = parseJson(row.ancestors);
  issue.assigneeRuntimeOverrides = parseJson(row.assignee_runtime_overrides);
  issue.executionPolicy = parseJson(row.execution_policy);
  issue.executionState = parseJson(row.execution_state);
  const labels = db.prepare(`
    SELECT l.* FROM labels l
    JOIN issue_labels il ON il.label_id = l.id
    WHERE il.issue_id = ?
  `).all(id) as Record<string, any>[];
  issue.labels = labels.map(toCamel);
  return issue;
}

function hydrateRoutineRun(row: Record<string, any>): Record<string, any> {
  const run = toCamel(row);
  run.triggerPayload = parseJson(row.trigger_payload) ?? {};
  return run;
}

function triggerKind(trigger: Record<string, any>): string {
  return trigger.type ?? trigger.kind;
}

function normalizePayload(payload: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!payload || typeof payload !== "object") return {};
  return payload;
}

function valueFromPath(source: Record<string, unknown>, path: string): unknown {
  if (Object.prototype.hasOwnProperty.call(source, path)) return source[path];
  let cursor: unknown = source;
  for (const part of path.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

function variableDefaults(variables: unknown): Record<string, unknown> {
  if (!variables) return {};
  if (Array.isArray(variables)) {
    const defaults: Record<string, unknown> = {};
    for (const variable of variables) {
      if (!isRecord(variable)) continue;
      const name = variable.name;
      if (typeof name === "string") defaults[name] = variable.default ?? variable.defaultValue ?? "";
    }
    return defaults;
  }
  if (typeof variables === "object") return variables as Record<string, unknown>;
  return {};
}

function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function interpolateTemplate(template: string | null | undefined, payload: Record<string, unknown>, variables: unknown): string {
  if (!template) return "";
  const defaults = variableDefaults(variables);
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const payloadValue = valueFromPath(payload, key);
    const value = payloadValue !== undefined ? payloadValue : valueFromPath(defaults, key);
    return stringifyTemplateValue(value);
  });
}

function parseRuntimeConfig(value: unknown): Record<string, any> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, any>;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function resolveRuntimeConfigAtRuntime(companyId: string, runtimeConfig: Record<string, any>): Record<string, any> {
  const resolved = { ...runtimeConfig };
  if (!isRecord(resolved.env)) return resolved;

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(resolved.env)) {
    if (typeof value === "string") {
      env[key] = value;
      continue;
    }
    if (!isRecord(value)) continue;
    const secretName = asString(value.secretName) ?? asString(value.secret) ?? asString(value.secretRef) ?? asString(value.name);
    if (!secretName) continue;
    const secretValue = secretService.resolve(companyId, secretName);
    if (secretValue != null) {
      env[key] = secretValue;
    }
  }
  resolved.env = env;
  return resolved;
}

function parseJsonObject(value: unknown): Record<string, any> | null {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = parseJson(value);
  return isRecord(parsed) ? parsed : null;
}

function parseJson(value: unknown): any {
  if (value == null) return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function stringifyJson(value: unknown): string | null {
  return value == null ? null : JSON.stringify(value);
}

function mutationData<T extends Record<string, any>>(input: T): Record<string, any> {
  return isRecord(input.data) ? input.data : stripControlFields(input);
}

function stripControlFields(input: Record<string, any>) {
  const out = { ...input };
  for (const key of [
    "companyId",
    "issueId",
    "actorType",
    "actorId",
    "actorAgentId",
    "actorUserId",
    "runId",
    "heartbeatRunId",
    "instanceDir",
    "data",
  ]) {
    delete out[key];
  }
  return out;
}

function decisionNote(data: Record<string, any>): string {
  return typeof data.note === "string"
    ? data.note
    : typeof data.body === "string"
      ? data.body
      : typeof data.comment === "string"
        ? data.comment
        : "Approved";
}

function toCamel(row: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const key of Object.keys(row)) {
    const camel = key.replace(/_([a-z])/g, (_match, character) => character.toUpperCase());
    out[camel] = row[key];
  }
  return out;
}

function buildSetClause(data: Record<string, any>, allowedKeys: string[]): { clause: string; params: any[] } {
  const sets: string[] = [];
  const params: any[] = [];
  for (const key of allowedKeys) {
    if (key in data) {
      const snake = key.replace(/[A-Z]/g, (character) => `_${character.toLowerCase()}`);
      sets.push(`${snake} = ?`);
      params.push(data[key] ?? null);
    }
  }
  return { clause: sets.join(", "), params };
}

function generateCompanyPrefix(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z]/g, "").toUpperCase();
  if (cleaned.length >= 3) return cleaned.slice(0, 3);
  return (cleaned + "XYZ").slice(0, 3);
}

function generateRandomCompanyPrefix(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  return (
    chars[Math.floor(Math.random() * 26)] +
    chars[Math.floor(Math.random() * 26)] +
    chars[Math.floor(Math.random() * 26)]
  );
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || randomUUID().slice(0, 8);
}

function monthStart(): number {
  const now = new Date();
  return Math.floor(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime() / 1000);
}

function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
