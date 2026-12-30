import { randomUUID } from "node:crypto";
import { recordBridgeFailure } from "../observability/metrics.js";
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
const LOG_EXCERPT_MAX_BYTES = 4_000;

function nextRunSeq(runId: string, preferred?: number): number {
  let current = runSeq.get(runId);
  if (current === undefined) {
    try {
      const row = getSqlite()
        .prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM heartbeat_run_events WHERE run_id = ?")
        .get(runId) as { seq?: number } | undefined;
      current = typeof row?.seq === "number" ? row.seq : 0;
    } catch {
      recordBridgeFailure("sequence");
      current = 0;
    }
  }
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
    recordBridgeFailure("lookup");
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

function createdAtEpoch(createdAt?: Date): number {
  if (!createdAt) return Math.floor(Date.now() / 1000);
  return Math.floor(createdAt.getTime() / 1000);
}

function appendExcerpt(existing: string | null | undefined, chunk: string): string {
  const base = existing ?? "";
  const combined = `${base}${chunk}`;
  if (combined.length <= LOG_EXCERPT_MAX_BYTES) return combined;
  return combined.slice(combined.length - LOG_EXCERPT_MAX_BYTES);
}

function persistRunStatus(
  context: RunContext,
  status: "running" | "succeeded" | "failed" | "cancelled" | "timed_out",
  options: { createdAt?: Date; error?: string | null } = {},
) {
  const db = getSqlite();
  const now = createdAtEpoch(options.createdAt);
  // A workflow can finish normally after its preflight rejected a heartbeat.
  // The first terminal heartbeat outcome wins. Matching follow-up events may
  // still supply the result of a preceding RunStatusChanged event.
  const written = status === "running"
    ? db.prepare(
        `UPDATE heartbeat_runs
         SET status = 'running', started_at = COALESCE(started_at, ?), updated_at = ?
         WHERE id = ? AND status NOT IN ('succeeded', 'failed', 'cancelled', 'timed_out')`,
      ).run(now, now, context.runId)
    : db.prepare(
        `UPDATE heartbeat_runs
         SET status = ?, error = COALESCE(?, error),
             finished_at = COALESCE(finished_at, ?), updated_at = ?
         WHERE id = ? AND (status = ? OR status NOT IN ('succeeded', 'failed', 'cancelled', 'timed_out'))`,
      ).run(status, options.error ?? null, now, now, context.runId, status);
  if (written.changes > 0) return true;

  // Refresh live listeners from the committed row. Do not record a conflicting
  // result, completion event or log entry from the enclosing workflow.
  const current = db.prepare("SELECT status, error, finished_at FROM heartbeat_runs WHERE id = ?")
    .get(context.runId);
  if (current) {
    publishRunStatus(context.companyId, runStatusPayload(context, current.status, {
      error: current.error,
      finishedAt: current.finished_at == null ? null : new Date(current.finished_at * 1000).toISOString(),
    }), options.createdAt);
  }
  return false;
}

function persistRunEvent(
  context: RunContext,
  event: {
    seq: number;
    eventType: string;
    stream?: "system" | "stdout" | "stderr" | null;
    level?: "info" | "warn" | "error" | null;
    message?: string | null;
    payload?: Record<string, unknown>;
    createdAt?: Date;
  },
) {
  const db = getSqlite();
  const createdAt = createdAtEpoch(event.createdAt);
  db.prepare(
    `INSERT INTO heartbeat_run_events
     (company_id, run_id, agent_id, seq, event_type, stream, level, color, message, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
  ).run(
    context.companyId,
    context.runId,
    context.agentId,
    event.seq,
    event.eventType,
    event.stream ?? null,
    event.level ?? null,
    event.message ?? null,
    JSON.stringify(event.payload ?? {}),
    createdAt,
  );
}

function persistRunLog(
  context: RunContext,
  log: {
    stream: "stdout" | "stderr" | "system";
    chunk: string;
    createdAt?: Date;
  },
) {
  const db = getSqlite();
  const createdAt = createdAtEpoch(log.createdAt);
  const level = log.stream === "stderr" ? "error" : "info";
  db.prepare(
    `INSERT INTO run_logs (id, run_id, company_id, level, message, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    context.runId,
    context.companyId,
    level,
    log.chunk,
    JSON.stringify({
      stream: log.stream,
      chunk: log.chunk,
      ts: log.createdAt?.toISOString() ?? new Date(createdAt * 1000).toISOString(),
    }),
    createdAt,
  );

  const run = db
    .prepare("SELECT stdout_excerpt, stderr_excerpt, log_bytes FROM heartbeat_runs WHERE id = ?")
    .get(context.runId) as { stdout_excerpt?: string | null; stderr_excerpt?: string | null; log_bytes?: number | null } | undefined;
  const stdoutExcerpt =
    log.stream === "stdout" || log.stream === "system"
      ? appendExcerpt(run?.stdout_excerpt ?? "", log.chunk)
      : run?.stdout_excerpt ?? null;
  const stderrExcerpt =
    log.stream === "stderr"
      ? appendExcerpt(run?.stderr_excerpt ?? "", log.chunk)
      : run?.stderr_excerpt ?? null;
  const bytes = Number(run?.log_bytes ?? 0) + Buffer.byteLength(log.chunk, "utf8");

  db.prepare(
    `UPDATE heartbeat_runs
     SET log_store = COALESCE(log_store, 'inline'),
         log_ref = COALESCE(log_ref, id),
         log_bytes = ?,
         stdout_excerpt = ?,
         stderr_excerpt = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(bytes, stdoutExcerpt, stderrExcerpt, createdAt, context.runId);
}

function persistTokenUsage(context: RunContext, event: SmithersEvent, createdAt?: Date) {
  const inputTokens = Number(event.inputTokens ?? 0) || 0;
  const cachedInputTokens = Number(event.cacheReadTokens ?? 0) || 0;
  const outputTokens = Number(event.outputTokens ?? 0) || 0;
  const usageJson = {
    model: event.model ?? null,
    agent: event.agent ?? null,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    cacheWriteTokens: Number(event.cacheWriteTokens ?? 0) || 0,
    reasoningTokens: Number(event.reasoningTokens ?? 0) || 0,
    reportedAt: createdAt?.toISOString() ?? null,
  };
  const now = createdAtEpoch(createdAt);

  getSqlite().prepare(
    `UPDATE heartbeat_runs
     SET input_tokens = CASE WHEN ? > 0 THEN ? ELSE input_tokens END,
         cached_input_tokens = CASE WHEN ? > 0 THEN ? ELSE cached_input_tokens END,
         output_tokens = CASE WHEN ? > 0 THEN ? ELSE output_tokens END,
         usage_json = ?,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    inputTokens,
    inputTokens,
    cachedInputTokens,
    cachedInputTokens,
    outputTokens,
    outputTokens,
    JSON.stringify(usageJson),
    now,
    context.runId,
  );
}

function persistRunResult(
  context: RunContext,
  result: { status: "succeeded" | "failed" | "cancelled"; error?: string | null; payload?: Record<string, unknown> | null },
  createdAt?: Date,
) {
  const now = createdAtEpoch(createdAt);
  getSqlite().prepare(
    `UPDATE heartbeat_runs
     SET result_json = ?,
         error = CASE WHEN ? IS NULL THEN error ELSE ? END,
         updated_at = ?
     WHERE id = ?`,
  ).run(
    JSON.stringify({
      status: result.status,
      error: result.error ?? null,
      ...((result.payload && Object.keys(result.payload).length > 0) ? { payload: result.payload } : {}),
    }),
    result.error ?? null,
    result.error ?? null,
    now,
    context.runId,
  );
}

function publishRunLifecycleEvent(event: SmithersEvent, context: RunContext) {
  const createdAt = timestampFromMs("timestampMs" in event ? event.timestampMs : undefined);

  if (event.type === "RunStarted") {
    if (!persistRunStatus(context, "running", { createdAt })) return;
    const seq = nextRunSeq(context.runId, event.seq);
    persistRunEvent(context, {
      seq,
      eventType: "run.started",
      stream: "system",
      level: "info",
      message: "run started",
      payload: { type: event.type },
      createdAt,
    });
    publishRunStatus(context.companyId, runStatusPayload(context, "running", {
      startedAt: createdAt?.toISOString() ?? null,
    }), createdAt);
    return;
  }

  if (event.type === "RunStatusChanged") {
    const status = mapSmithersRunStatus(event.status);
    if (!status) return;
    if (!persistRunStatus(context, status, { createdAt })) return;
    const seq = nextRunSeq(context.runId, event.seq);
    persistRunEvent(context, {
      seq,
      eventType: "run.status",
      stream: "system",
      level: "info",
      message: `run ${status}`,
      payload: { type: event.type, smithersStatus: event.status },
      createdAt,
    });
    publishRunStatus(context.companyId, runStatusPayload(context, status), createdAt);
    return;
  }

  if (event.type === "RunFinished") {
    if (!persistRunStatus(context, "succeeded", { createdAt })) return;
    persistRunResult(context, {
      status: "succeeded",
      payload: "result" in event && event.result && typeof event.result === "object" ? event.result as Record<string, unknown> : null,
    }, createdAt);
    const seq = nextRunSeq(context.runId, event.seq);
    persistRunEvent(context, {
      seq,
      eventType: "run.finished",
      stream: "system",
      level: "info",
      message: "run succeeded",
      payload: { type: event.type },
      createdAt,
    });
    publishRunStatus(context.companyId, runStatusPayload(context, "succeeded", {
      finishedAt: createdAt?.toISOString() ?? null,
    }), createdAt);
    return;
  }

  if (event.type === "RunFailed") {
    const error = errorMessage(event.error);
    if (!persistRunStatus(context, "failed", { createdAt, error })) return;
    persistRunResult(context, {
      status: "failed",
      error,
      payload: "result" in event && event.result && typeof event.result === "object" ? event.result as Record<string, unknown> : null,
    }, createdAt);
    const seq = nextRunSeq(context.runId, event.seq);
    persistRunEvent(context, {
      seq,
      eventType: "run.failed",
      stream: "system",
      level: "error",
      message: error ?? "run failed",
      payload: { type: event.type, error },
      createdAt,
    });
    publishRunStatus(context.companyId, runStatusPayload(context, "failed", {
      error,
      finishedAt: createdAt?.toISOString() ?? null,
    }), createdAt);
    return;
  }

  if (event.type === "RunCancelled") {
    if (!persistRunStatus(context, "cancelled", { createdAt })) return;
    persistRunResult(context, { status: "cancelled" }, createdAt);
    const seq = nextRunSeq(context.runId, event.seq);
    persistRunEvent(context, {
      seq,
      eventType: "run.cancelled",
      stream: "system",
      level: "warn",
      message: "run cancelled",
      payload: { type: event.type },
      createdAt,
    });
    publishRunStatus(context.companyId, runStatusPayload(context, "cancelled", {
      finishedAt: createdAt?.toISOString() ?? null,
    }), createdAt);
  }
}

function publishGatewayRunEvent(event: SmithersEvent, context: RunContext) {
  const createdAt = timestampFromMs("timestampMs" in event ? event.timestampMs : undefined);

  if (event.type === "NodeOutput") {
    const stream =
      event.stream === "stderr" || event.stream === "system"
        ? event.stream
        : "stdout";
    const chunk = typeof event.text === "string" ? event.text : "";
    if (chunk) {
      persistRunLog(context, {
        stream,
        chunk,
        createdAt,
      });
    }
    publishRunLog(context.companyId, {
      runId: context.runId,
      agentId: context.agentId,
      issueId: context.issueId,
      stream,
      chunk,
      ts: createdAt?.toISOString() ?? new Date().toISOString(),
    }, createdAt);
    return;
  }

  if (event.type === "ToolCallStarted" || event.type === "ToolCallFinished") {
    const seq = nextRunSeq(context.runId, event.seq);
    const eventType = event.type === "ToolCallStarted" ? "tool.started" : "tool.finished";
    const level = event.type === "ToolCallFinished" && event.status === "error" ? "error" : "info";
    const message = event.type === "ToolCallStarted"
      ? `${event.toolName} started`
      : `${event.toolName} ${event.status}`;
    const payload = {
      nodeId: event.nodeId,
      iteration: event.iteration,
      attempt: event.attempt,
      toolName: event.toolName,
      status: "status" in event ? event.status : "started",
    };
    persistRunEvent(context, {
      seq,
      eventType,
      stream: "system",
      level,
      message,
      payload,
      createdAt,
    });
    publishRunEvent(context.companyId, {
      runId: context.runId,
      agentId: context.agentId,
      issueId: context.issueId,
      seq,
      eventType,
      stream: "system",
      level,
      message,
      payload,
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
    const payload = {
      nodeId: event.nodeId,
      iteration: event.iteration,
      attempt: event.attempt,
      engine: event.engine,
      event: agentEvent,
    };
    persistRunEvent(context, {
      seq,
      eventType,
      stream: isError ? "stderr" : "system",
      level: isError ? "error" : agentEvent.type === "action" && agentEvent.level === "warning" ? "warn" : "info",
      message,
      payload,
      createdAt,
    });

    publishRunEvent(context.companyId, {
      runId: context.runId,
      agentId: context.agentId,
      issueId: context.issueId,
      seq,
      eventType,
      stream: isError ? "stderr" : "system",
      level: isError ? "error" : agentEvent.type === "action" && agentEvent.level === "warning" ? "warn" : "info",
      message,
      payload,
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

  try {
    publishRunLifecycleEvent(event, context);
    publishGatewayRunEvent(event, context);
    if (event.type === "TokenUsageReported") {
      persistTokenUsage(context, event, timestampFromMs("timestampMs" in event ? event.timestampMs : undefined));
    }
    publishGatewayActivityEvent(event, context);
  } catch {
    recordBridgeFailure("projection");
  }
}

export function attachGatewayLiveEventBridge(gateway: unknown) {
  const bridgedGateway = gateway as GatewayWithPrivateEventHandler;
  if (bridgedGateway.__paperclipLiveBridgeAttached) return;
  const originalHandler = bridgedGateway.handleSmithersEvent?.bind(gateway);
  if (typeof originalHandler !== "function") {
    recordBridgeFailure("attach");
    return;
  }

  bridgedGateway.handleSmithersEvent = (event: SmithersEvent) => {
    publishSmithersProgress(event);
    return originalHandler(event);
  };
  bridgedGateway.__paperclipLiveBridgeAttached = true;
}
