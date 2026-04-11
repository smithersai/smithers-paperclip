/** @jsxImportSource smithers-orchestrator */
import { Approval, WaitForEvent } from "smithers-orchestrator";
import { Workflow, Task, Sequence, Loop, smithers, outputs } from "./schemas.js";
import { issueService } from "../domain/services/issue-service.js";

type IssueExecutionPolicyInput = {
  companyId: string;
  issueId: string;
  actorType?: string | null;
  actorId?: string | null;
  actorAgentId?: string | null;
  actorUserId?: string | null;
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

export default smithers((ctx: any) => {
  const input = ctx.input as IssueExecutionPolicyInput;
  const initialized = ctx.outputMaybe(outputs.runResult, { nodeId: "initialize" });
  const prepared = ctx.latest(outputs.runResult, "prepare-stage");
  const applied = ctx.latest(outputs.runResult, "apply-decision");
  const stage = parseStageSnapshot(prepared?.summary);
  const terminal = parseTerminal(applied?.summary) || stage?.terminal === true;
  const reviewDecisionNodeId = stage?.stageType === "review" && stage.stageId
    ? `review-decision-${stage.stageId}`
    : null;
  const reviewDecisionEvent = stage?.stageType === "review" && stage.stageId
    ? `policy.review-decision-${stage.stageId}`
    : null;
  const approvalNodeId = stage?.stageType === "approval" && stage.stageId
    ? `approval-${stage.stageId}`
    : null;
  const reviewDecision = reviewDecisionNodeId
    ? ctx.outputMaybe(outputs.runResult, { nodeId: reviewDecisionNodeId })
    : undefined;
  const approvalDecision = approvalNodeId
    ? ctx.outputMaybe(outputs.approvalDecision, { nodeId: approvalNodeId })
    : undefined;

  return (
    <Workflow name="issue.execution-policy">
      <Sequence>
        <Task id="initialize" output={outputs.runResult}>
          {() => {
            const result = issueService.startExecutionPolicy(input.companyId, input.issueId, {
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

        {initialized ? (
          <Loop id="execution-policy-stages" until={terminal} maxIterations={25} onMaxReached="fail">
            <Sequence>
              <Task id="prepare-stage" output={outputs.runResult}>
                {() => {
                  const currentPolicy = issueService.getExecutionPolicy(input.companyId, input.issueId);
                  const state = issueService.parseExecutionState(currentPolicy?.executionState);
                  const stageId = state?.currentStageId ?? null;
                  const stageType = state?.currentStageType ?? null;
                  const snapshot = issueService.prepareExecutionPolicyStage(input.companyId, input.issueId, {
                    workflowRunId: ctx.runId,
                    approvalNodeId: stageType === "approval" && stageId ? `approval-${stageId}` : null,
                    approvalIteration: ctx.iteration,
                    actor: workflowActor(input),
                  });
                  return {
                    status: snapshot ? "succeeded" as const : "failed" as const,
                    summary: JSON.stringify(snapshot ?? { terminal: true, status: "none" }),
                    costCents: 0,
                    error: snapshot ? null : "Issue not found",
                  };
                }}
              </Task>

              {stage?.stageType === "review" && stage.stageId && reviewDecisionNodeId && reviewDecisionEvent ? (
                <WaitForEvent
                  id={reviewDecisionNodeId}
                  event={reviewDecisionEvent}
                  correlationId={`${input.issueId}:${stage.stageId}`}
                  output={outputs.runResult}
                  onTimeout="fail"
                />
              ) : null}

              {reviewDecision && stage?.stageId ? (
                <Task id="apply-decision" output={outputs.runResult}>
                  {() => {
                    const payload = parseReviewPayload(reviewDecision.summary);
                    const outcome = reviewDecision.status === "succeeded" ? "approved" : "changes_requested";
                    const result = issueService.recordExecutionDecision(input.companyId, input.issueId, {
                      outcome,
                      note: payload.note,
                      actor: {
                        actorType: payload.actorType ?? "agent",
                        actorId: payload.actorId ?? payload.actorAgentId ?? payload.actorUserId ?? null,
                        agentId: payload.actorAgentId ?? null,
                        userId: payload.actorUserId ?? null,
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

              {stage?.stageType === "approval" && stage.stageId && approvalNodeId ? (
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
                <Task id="apply-decision" output={outputs.runResult}>
                  {() => {
                    const result = issueService.recordExecutionDecision(input.companyId, input.issueId, {
                      outcome: approvalDecision.approved ? "approved" : "changes_requested",
                      note: approvalDecision.note ?? (approvalDecision.approved ? "Approved" : "Changes requested"),
                      actor: {
                        actorType: "user",
                        actorId: approvalDecision.decidedBy ?? stage.participantId ?? null,
                        agentId: stage.participantType === "agent" ? stage.participantId : null,
                        userId: stage.participantType === "user" ? stage.participantId : approvalDecision.decidedBy ?? null,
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
            </Sequence>
          </Loop>
        ) : null}
      </Sequence>
    </Workflow>
  );
});

function workflowActor(input: IssueExecutionPolicyInput) {
  return {
    actorType: input.actorType ?? "system",
    actorId: input.actorId ?? input.actorAgentId ?? input.actorUserId ?? null,
    agentId: input.actorAgentId ?? null,
    userId: input.actorUserId ?? null,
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

function parseReviewPayload(value: unknown) {
  if (typeof value !== "string" || !value.trim()) {
    return { note: "Approved" };
  }
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return {
      note: typeof parsed.note === "string" && parsed.note.trim() ? parsed.note : "Approved",
      actorType: typeof parsed.actorType === "string" ? parsed.actorType : null,
      actorId: typeof parsed.actorId === "string" ? parsed.actorId : null,
      actorAgentId: typeof parsed.actorAgentId === "string" ? parsed.actorAgentId : null,
      actorUserId: typeof parsed.actorUserId === "string" ? parsed.actorUserId : null,
    };
  } catch {
    return { note: value };
  }
}
