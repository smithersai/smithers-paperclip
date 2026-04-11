/**
 * Heartbeat runs routes.
 */

import { Hono } from "hono";
import { resolveConfig } from "../../config.js";
import { getSqlite } from "../../domain/db/client.js";
import {
  toJson,
  enrichRow,
  httpError,
  paginate,
  nowEpoch,
  requireCompanyAccess,
} from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import { publishAgentStatus, publishRunStatus } from "../../events/live-events.js";
import { setWakeupRequestStatus } from "../../workflows/run-finalizers.js";
import { cancelWorkflowRun, WorkflowRunServiceError } from "../../workflows/run-service.js";

export function runRoutes() {
  const app = new Hono<AppEnv>();

  // GET /companies/:companyId/heartbeat-runs — list runs with filters
  app.get("/companies/:companyId/heartbeat-runs", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const agentId = c.req.query("agentId");
    const status = c.req.query("status");
    const queryLimit = c.req.query("limit");

    let query = "SELECT * FROM heartbeat_runs WHERE company_id = ?";
    const params: any[] = [companyId];

    if (agentId) {
      query += " AND agent_id = ?";
      params.push(agentId);
    }
    if (status) {
      query += " AND status = ?";
      params.push(status);
    }

    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    const effectiveLimit = queryLimit
      ? Math.min(Math.max(parseInt(queryLimit, 10) || 50, 1), 200)
      : limit;
    params.push(effectiveLimit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((r) => toJson(enrichRow(r, "heartbeatRun"))));
  });

  // GET /heartbeat-runs/:id — get run detail
  app.get("/heartbeat-runs/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const row = db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(id);
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    }
    const accessError = requireCompanyAccess(c, (row as any).company_id);
    if (accessError) return accessError;

    return c.json(toJson(enrichRow(row, "heartbeatRun")));
  });

  // GET /heartbeat-runs/:id/events — get run events (alias for logs)
  app.get("/heartbeat-runs/:id/events", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const afterSeq = Math.max(Number(c.req.query("afterSeq") ?? 0) || 0, 0);

    const run = db.prepare("SELECT id, company_id FROM heartbeat_runs WHERE id = ?").get(id) as any;
    if (!run) {
      return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    }
    const accessError = requireCompanyAccess(c, run.company_id);
    if (accessError) return accessError;

    const rows = db
      .prepare(
        "SELECT * FROM heartbeat_run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ? OFFSET ?"
      )
      .all(id, afterSeq, limit, offset);

    return c.json(rows.map((r) => toJson(enrichRow(r, "heartbeatRun"))));
  });

  // GET /heartbeat-runs/:id/log — get run log content
  app.get("/heartbeat-runs/:id/log", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const run = db
      .prepare("SELECT * FROM heartbeat_runs WHERE id = ?")
      .get(id) as any;
    if (!run) {
      return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    }
    const accessError = requireCompanyAccess(c, run.company_id);
    if (accessError) return accessError;

    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const limitBytes = Math.min(Number(c.req.query("limitBytes") ?? 256000) || 256000, 1_000_000);

    const logs = db
      .prepare("SELECT * FROM run_logs WHERE run_id = ? ORDER BY created_at ASC")
      .all(id) as any[];
    const content = logs
      .map((row) =>
        JSON.stringify({
          ts: row.data && typeof row.data === "string"
            ? (() => {
                try {
                  const parsed = JSON.parse(row.data);
                  return typeof parsed.ts === "string" ? parsed.ts : new Date(Number(row.created_at ?? nowEpoch()) * 1000).toISOString();
                } catch {
                  return new Date(Number(row.created_at ?? nowEpoch()) * 1000).toISOString();
                }
              })()
            : new Date(Number(row.created_at ?? nowEpoch()) * 1000).toISOString(),
          stream: row.level === "error" ? "stderr" : "stdout",
          chunk: row.message ?? "",
        }),
      )
      .join("\n")
      .concat(logs.length > 0 ? "\n" : "");
    const chunk = content.slice(offset, offset + limitBytes);
    const nextOffset = offset + chunk.length < content.length ? offset + chunk.length : undefined;

    return c.json({
      runId: id,
      store: run.log_store ?? "inline",
      logRef: run.log_ref ?? id,
      content: chunk,
      ...(nextOffset === undefined ? {} : { nextOffset }),
    });
  });

  // GET /workspace-operations/:id/log — read workspace operation log content
  app.get("/workspace-operations/:id/log", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const operation = db
      .prepare("SELECT * FROM workspace_operations WHERE id = ?")
      .get(id) as Record<string, any> | undefined;
    if (!operation) {
      return httpError(c, 404, "NOT_FOUND", "Workspace operation not found");
    }

    const accessError = requireCompanyAccess(c, operation.company_id);
    if (accessError) return accessError;

    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const limitBytes = Math.min(Number(c.req.query("limitBytes") ?? 256000) || 256000, 1_000_000);
    const content = workspaceOperationLogContent(operation);
    const chunk = content.slice(offset, offset + limitBytes);
    const nextOffset = offset + chunk.length < content.length ? offset + chunk.length : undefined;

    return c.json({
      operationId: id,
      store: operation.log_store ?? "inline",
      logRef: operation.log_ref ?? id,
      content: chunk,
      ...(nextOffset === undefined ? {} : { nextOffset }),
    });
  });

  // POST /heartbeat-runs/:id/cancel — cancel run
  app.post("/heartbeat-runs/:id/cancel", async (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const run = db
      .prepare("SELECT * FROM heartbeat_runs WHERE id = ?")
      .get(id) as any;
    if (!run) {
      return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    }
    const accessError = requireCompanyAccess(c, run.company_id);
    if (accessError) return accessError;

    if (!["queued", "running"].includes(run.status)) {
      return httpError(
        c,
        400,
        "INVALID_STATE",
        `Cannot cancel run in '${run.status}' status`
      );
    }

    const now = nowEpoch();
    let gatewayCancelWarning: string | null = null;
    try {
      await cancelWorkflowRun(resolveConfig(), id);
    } catch (error) {
      if (error instanceof WorkflowRunServiceError && error.code === "RUN_NOT_ACTIVE") {
        // Local projection-only cancellation still applies.
      } else {
        gatewayCancelWarning = error instanceof Error ? error.message : String(error);
        console.warn("[paperclip-smithers] cancel RPC failed; applying local cancellation projection", {
          runId: id,
          warning: gatewayCancelWarning,
        });
      }
    }

    db.prepare(
      "UPDATE heartbeat_runs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ?"
    ).run(now, now, id);
    db.prepare(
      `UPDATE agents
       SET status = 'active', updated_at = ?
       WHERE id = ? AND company_id = ? AND status = 'running'`,
    ).run(now, run.agent_id, run.company_id);

    if (run.issue_id) {
      db.prepare(
        `UPDATE issues
         SET status = CASE WHEN checkout_run_id = ? AND status = 'in_progress' THEN 'todo' ELSE status END,
             agent_assignee_id = CASE WHEN checkout_run_id = ? THEN NULL ELSE agent_assignee_id END,
             checkout_run_id = CASE WHEN checkout_run_id = ? THEN NULL ELSE checkout_run_id END,
             execution_run_id = CASE WHEN execution_run_id = ? THEN NULL ELSE execution_run_id END,
             execution_agent_key = CASE WHEN execution_run_id = ? OR checkout_run_id = ? THEN NULL ELSE execution_agent_key END,
             execution_lock_at = CASE WHEN execution_run_id = ? OR checkout_run_id = ? THEN NULL ELSE execution_lock_at END,
             updated_at = ?
         WHERE id = ? AND company_id = ?`,
      ).run(id, id, id, id, id, id, id, id, now, run.issue_id, run.company_id);
    }

    setWakeupRequestStatus(db, {
      wakeupRequestId: run.wakeup_request_id ?? null,
      status: "cancelled",
      runId: id,
      now,
      error: "Cancelled by user request",
    });

    const updated = db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(id) as any;
    publishAgentStatus(updated.company_id, {
      agentId: updated.agent_id,
      status: "active",
      runId: updated.id,
      updatedAt: new Date(now * 1000).toISOString(),
    });
    publishRunStatus(updated.company_id, {
      runId: updated.id,
      agentId: updated.agent_id,
      issueId: updated.issue_id ?? null,
      projectId: updated.project_id ?? null,
      status: updated.status,
      triggerDetail: updated.trigger_detail ?? null,
      source: updated.source ?? null,
      ...(gatewayCancelWarning ? { gatewayWarning: gatewayCancelWarning } : {}),
      finishedAt: new Date(now * 1000).toISOString(),
    });
    return c.json(toJson(enrichRow(updated, "heartbeatRun")));
  });

  // GET /issues/:issueId/live-runs — get live runs for issue
  app.get("/issues/:issueId/live-runs", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();

    const issue = db
      .prepare("SELECT id, company_id, checkout_run_id, execution_run_id FROM issues WHERE id = ?")
      .get(issueId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    // Top-level run aliases only had an issue/run id and skipped company authorization.
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const runIds: string[] = [];
    if (issue.checkout_run_id) runIds.push(issue.checkout_run_id);
    if (issue.execution_run_id && issue.execution_run_id !== issue.checkout_run_id) {
      runIds.push(issue.execution_run_id);
    }

    if (runIds.length === 0) {
      return c.json([]);
    }

    const placeholders = runIds.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM heartbeat_runs WHERE id IN (${placeholders}) AND status IN ('queued', 'running') ORDER BY created_at DESC`
      )
      .all(...runIds);

    return c.json(rows.map((r) => toJson(enrichRow(r, "heartbeatRun"))));
  });

  // GET /issues/:issueId/active-run — get active run for issue
  app.get("/issues/:issueId/active-run", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();

    const issue = db
      .prepare("SELECT id, company_id, checkout_run_id, execution_run_id FROM issues WHERE id = ?")
      .get(issueId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const runId = issue.checkout_run_id ?? issue.execution_run_id;
    if (!runId) {
      return c.json(null);
    }

    const run = db
      .prepare(
        "SELECT * FROM heartbeat_runs WHERE id = ? AND status IN ('queued', 'running')"
      )
      .get(runId);
    if (!run) {
      return c.json(null);
    }

    return c.json(toJson(enrichRow(run, "heartbeatRun")));
  });

  // GET /companies/:companyId/live-runs — all live runs for company
  app.get("/companies/:companyId/live-runs", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const rows = db
      .prepare(
        "SELECT * FROM heartbeat_runs WHERE company_id = ? AND status IN ('queued', 'running') ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(companyId, limit, offset);

    return c.json(rows.map((r) => toJson(enrichRow(r, "heartbeatRun"))));
  });

  return app;
}

function workspaceOperationLogContent(operation: Record<string, any>): string {
  const entries = operationLogEntries(operation.logs);
  if (entries.length > 0) {
    return entries.join("\n").concat("\n");
  }

  const fallback: string[] = [];
  const ts = Number(operation.updated_at ?? operation.created_at ?? nowEpoch());
  const timestamp = Number.isFinite(ts) && ts > 0
    ? new Date(ts * 1000).toISOString()
    : new Date().toISOString();
  if (typeof operation.stdout_excerpt === "string" && operation.stdout_excerpt.length > 0) {
    fallback.push(JSON.stringify({ ts: timestamp, stream: "stdout", chunk: operation.stdout_excerpt }));
  }
  if (typeof operation.stderr_excerpt === "string" && operation.stderr_excerpt.length > 0) {
    fallback.push(JSON.stringify({ ts: timestamp, stream: "stderr", chunk: operation.stderr_excerpt }));
  }

  return fallback.join("\n").concat(fallback.length > 0 ? "\n" : "");
}

function operationLogEntries(raw: unknown): string[] {
  const parsed = typeof raw === "string"
    ? (() => {
      try {
        return JSON.parse(raw);
      } catch {
        return [];
      }
    })()
    : raw;

  if (!Array.isArray(parsed)) return [];

  const entries: string[] = [];
  for (const entry of parsed) {
    if (typeof entry === "string") {
      entries.push(entry);
      continue;
    }
    if (!entry || typeof entry !== "object") continue;

    const asRecord = entry as Record<string, unknown>;
    const ts = typeof asRecord.ts === "string"
      ? asRecord.ts
      : new Date().toISOString();

    const streamValue = asRecord.stream;
    const stream =
      streamValue === "stdout" || streamValue === "stderr" || streamValue === "system"
        ? streamValue
        : "stdout";

    if (typeof asRecord.chunk === "string") {
      entries.push(JSON.stringify({ ts, stream, chunk: asRecord.chunk }));
      continue;
    }
    if (typeof asRecord.message === "string") {
      entries.push(JSON.stringify({ ts, stream, chunk: asRecord.message }));
    }
    if (typeof asRecord.stdout === "string") {
      entries.push(JSON.stringify({ ts, stream: "stdout", chunk: asRecord.stdout }));
    }
    if (typeof asRecord.stderr === "string") {
      entries.push(JSON.stringify({ ts, stream: "stderr", chunk: asRecord.stderr }));
    }
  }

  return entries;
}
