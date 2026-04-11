import { getSqlite } from "../domain/db/client.js";
import {
  publishActivityLogged,
  publishRunEvent,
  publishRunLog,
  publishRunStatus,
} from "./live-events.js";

type SmithersEvent = Record<string, any> & {
  type: string;
  runId?: string;
  timestampMs?: number;
};

type RunContext = {
  runId: string;
  companyId: string;
  agentId: string;
  issueId: string | null;
  projectId: string | null;
  triggerDetail: string | null;
  source: string | null;
};

type GatewayWithPrivateEventHandler = {
  __paperclipLiveBridgeAttached?: boolean;
  handleSmithersEvent?: (event: SmithersEvent) => unknown;
};

const runSeq = new Map<string, number>();

function nextRunSeq(runId: string, preferred?: number): number {
  const current = runSeq.get(runId) ?? 0;
  const next = Math.max(current + 1, preferred ?? 0);
  runSeq.set(runId, next);
  return next;
}

function timestampFromMs(timestampMs: number | undefined): Date | undefined {
  return typeof timestampMs === "number" && Number.isFinite(timestampMs)
    ? new Date(timestampMs)
    : undefined;
}

function eventRunId(event: SmithersEvent): string | null {
  return "runId" in event && typeof event.runId === "string" ? event.runId : null;
}

function errorMessage(error: unknown): string | null {
  if (!error) return null;
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function resolveRunContext(runId: string): RunContext | null {
  try {
    const row = getSqlite()
      .prepare(
        `SELECT id, company_id, agent_id, issue_id, project_id, trigger_detail, source
         FROM heartbeat_runs
         WHERE id = ?`,
      )
      .get(runId) as Record<string, any> | undefined;
    if (!row) return null;
    return {
      runId: row.id,
      companyId: row.company_id,
      agentId: row.agent_id,
      issueId: row.issue_id ?? null,
      projectId: row.project_id ?? null,
      triggerDetail: row.trigger_detail ?? null,
      source: row.source ?? null,
    };
  } catch {
    return null;
  }
}

function runStatusPayload(
  context: RunContext,
  status: "running" | "succeeded" | "failed" | "cancelled" | "timed_out",
  extra: Record<string, unknown> = {},
) {
  return {
    runId: context.runId,
    agentId: context.agentId,
    issueId: context.issueId,
    projectId: context.projectId,
    triggerDetail: context.triggerDetail,
    source: context.source,
    status,
    ...extra,
  };
}

function mapSmithersRunStatus(status: string): "running" | "succeeded" | "failed" | "cancelled" | null {
  if (status === "running" || status.startsWith("waiting-") || status === "continued") return "running";
  if (status === "finished") return "succeeded";
  if (status === "failed") return "failed";
  if (status === "cancelled") return "cancelled";
  return null;
}

function publishRunLifecycleEvent(event: SmithersEvent, context: RunContext) {
  const createdAt = timestampFromMs("timestampMs" in event ? event.timestampMs : undefined);

  if (event.type === "RunStarted") {
    publishRunStatus(context.companyId, runStatusPayload(context, "running", {
      startedAt: createdAt?.toISOString() ?? null,
    }), createdAt);
    return;
  }

  if (event.type === "RunStatusChanged") {
    const status = mapSmithersRunStatus(event.status);
    if (!status) return;
    publishRunStatus(context.companyId, runStatusPayload(context, status), createdAt);
    return;
  }

  if (event.type === "RunFinished") {
    publishRunStatus(context.companyId, runStatusPayload(context, "succeeded", {
      finishedAt: createdAt?.toISOString() ?? null,
    }), createdAt);
    return;
  }

  if (event.type === "RunFailed") {
    publishRunStatus(context.companyId, runStatusPayload(context, "failed", {
      error: errorMessage(event.error),
      finishedAt: createdAt?.toISOString() ?? null,
    }), createdAt);
    return;
  }

  if (event.type === "RunCancelled") {
    publishRunStatus(context.companyId, runStatusPayload(context, "cancelled", {
      finishedAt: createdAt?.toISOString() ?? null,
    }), createdAt);
  }
}

function publishGatewayRunEvent(event: SmithersEvent, context: RunContext) {
  const createdAt = timestampFromMs("timestampMs" in event ? event.timestampMs : undefined);

  if (event.type === "NodeOutput") {
    publishRunLog(context.companyId, {
      runId: context.runId,
      agentId: context.agentId,
      issueId: context.issueId,
      stream: event.stream,
      chunk: event.text,
      ts: createdAt?.toISOString() ?? new Date().toISOString(),
    }, createdAt);
    return;
  }

  if (event.type === "ToolCallStarted" || event.type === "ToolCallFinished") {
    const seq = nextRunSeq(context.runId, event.seq);
    publishRunEvent(context.companyId, {
      runId: context.runId,
      agentId: context.agentId,
      issueId: context.issueId,
      seq,
      eventType: event.type === "ToolCallStarted" ? "tool.started" : "tool.finished",
      stream: "system",
      level: event.type === "ToolCallFinished" && event.status === "error" ? "error" : "info",
      message: event.type === "ToolCallStarted"
        ? `${event.toolName} started`
        : `${event.toolName} ${event.status}`,
      payload: {
        nodeId: event.nodeId,
        iteration: event.iteration,
        attempt: event.attempt,
        toolName: event.toolName,
        status: "status" in event ? event.status : "started",
      },
    }, createdAt);
    return;
  }

  if (event.type === "AgentEvent") {
    const agentEvent = event.event;
    const seq = nextRunSeq(context.runId);
    const isError =
      (agentEvent.type === "completed" && !agentEvent.ok) ||
      (agentEvent.type === "action" && agentEvent.level === "error");
    const message =
      agentEvent.type === "started"
        ? agentEvent.title
        : agentEvent.type === "action"
          ? agentEvent.message ?? agentEvent.action.title
          : agentEvent.error ?? agentEvent.answer ?? (agentEvent.ok ? "completed" : "failed");
    const eventType =
      agentEvent.type === "action"
        ? `agent.action.${agentEvent.phase}`
        : `agent.${agentEvent.type}`;

    publishRunEvent(context.companyId, {
      runId: context.runId,
      agentId: context.agentId,
      issueId: context.issueId,
      seq,
      eventType,
      stream: isError ? "stderr" : "system",
      level: isError ? "error" : agentEvent.type === "action" && agentEvent.level === "warning" ? "warn" : "info",
      message,
      payload: {
        nodeId: event.nodeId,
        iteration: event.iteration,
        attempt: event.attempt,
        engine: event.engine,
        event: agentEvent,
      },
    }, createdAt);
  }
}

function publishGatewayActivityEvent(event: SmithersEvent, context: RunContext) {
  const createdAt = timestampFromMs("timestampMs" in event ? event.timestampMs : undefined);
  const actorPayload = {
    actorType: "agent",
    actorId: context.agentId,
    agentId: context.agentId,
    runId: context.runId,
  };

  if (event.type === "ApprovalRequested") {
    publishActivityLogged(context.companyId, {
      ...actorPayload,
      action: "approval.created",
      entityType: "approval",
      entityId: `${context.runId}:${event.nodeId}:${event.iteration}`,
      details: {
        nodeId: event.nodeId,
        iteration: event.iteration,
        issueId: context.issueId,
      },
    });
    return;
  }

  if (event.type === "ApprovalGranted" || event.type === "ApprovalDenied" || event.type === "ApprovalAutoApproved") {
    publishActivityLogged(context.companyId, {
      ...actorPayload,
      action: "approval.decided",
      entityType: "approval",
      entityId: `${context.runId}:${event.nodeId}:${event.iteration}`,
      details: {
        nodeId: event.nodeId,
        iteration: event.iteration,
        approved: event.type !== "ApprovalDenied",
        autoApproved: event.type === "ApprovalAutoApproved",
      },
    });
    return;
  }

  if (event.type === "TokenUsageReported") {
    publishActivityLogged(context.companyId, {
      ...actorPayload,
      action: "cost_event.created",
      entityType: "cost_event",
      entityId: `${context.runId}:${event.nodeId}:${event.iteration}:${event.attempt}`,
      details: {
        model: event.model,
        agent: event.agent,
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cacheReadTokens: event.cacheReadTokens ?? 0,
        cacheWriteTokens: event.cacheWriteTokens ?? 0,
        reasoningTokens: event.reasoningTokens ?? 0,
        occurredAt: createdAt?.toISOString() ?? null,
      },
    });
  }
}

export function publishSmithersProgress(event: SmithersEvent) {
  const runId = eventRunId(event);
  if (!runId) return;

  const context = resolveRunContext(runId);
  if (!context) return;

  publishRunLifecycleEvent(event, context);
  publishGatewayRunEvent(event, context);
  publishGatewayActivityEvent(event, context);
}

export function attachGatewayLiveEventBridge(gateway: unknown) {
  const bridgedGateway = gateway as GatewayWithPrivateEventHandler;
  if (bridgedGateway.__paperclipLiveBridgeAttached) return;
  const originalHandler = bridgedGateway.handleSmithersEvent?.bind(gateway);
  if (typeof originalHandler !== "function") {
    console.warn("[paperclip-smithers] Gateway live event bridge could not attach");
    return;
  }

  bridgedGateway.handleSmithersEvent = (event: SmithersEvent) => {
    publishSmithersProgress(event);
    return originalHandler(event);
  };
  bridgedGateway.__paperclipLiveBridgeAttached = true;
}
