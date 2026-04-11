/**
 * Heartbeat runs routes.
 */

import { Hono } from "hono";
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
import { publishRunStatus } from "../../events/live-events.js";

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

    const run = db.prepare("SELECT id, company_id FROM heartbeat_runs WHERE id = ?").get(id) as any;
    if (!run) {
      return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    }
    const accessError = requireCompanyAccess(c, run.company_id);
    if (accessError) return accessError;

    const rows = db
      .prepare(
        "SELECT * FROM heartbeat_run_events WHERE run_id = ? ORDER BY seq ASC LIMIT ? OFFSET ?"
      )
      .all(id, limit, offset);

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

    const logs = db
      .prepare("SELECT * FROM run_logs WHERE run_id = ? ORDER BY created_at ASC")
      .all(id);

    return c.json({
        runId: id,
        logStore: run.log_store,
        logRef: run.log_ref,
        logBytes: run.log_bytes,
        stdoutExcerpt: run.stdout_excerpt,
        stderrExcerpt: run.stderr_excerpt,
        entries: logs.map((r) => toJson(enrichRow(r, "runLog"))),
      });
  });

  // POST /heartbeat-runs/:id/cancel — cancel run
  app.post("/heartbeat-runs/:id/cancel", (c) => {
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
    db.prepare(
      "UPDATE heartbeat_runs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ?"
    ).run(now, now, id);

    const updated = db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(id) as any;
    publishRunStatus(updated.company_id, {
      runId: updated.id,
      agentId: updated.agent_id,
      issueId: updated.issue_id ?? null,
      projectId: updated.project_id ?? null,
      status: updated.status,
      triggerDetail: updated.trigger_detail ?? null,
      source: updated.source ?? null,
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
