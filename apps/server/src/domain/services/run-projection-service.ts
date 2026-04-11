/**
 * Run projection service.
 *
 * Compatibility/projection layer that exposes UI-facing run records, events,
 * and dashboard-friendly summaries without re-implementing Smithers orchestration.
 */

import { getSqlite } from "../db/client.js";
import { parseJson, toCamel } from "./helpers.js";
import { redactSensitiveFields } from "./redaction.js";

function db() {
  return getSqlite();
}

function hydrateRun(row: Record<string, any>) {
  const run = toCamel(row);
  run.usageJson = parseJson(row.usage_json);
  return redactSensitiveFields(run);
}

function hydrateRunEvent(row: Record<string, any>) {
  const event = toCamel(row);
  event.payload = parseJson(row.payload);
  return redactSensitiveFields(event);
}

export const runProjectionService = {
  list(companyId: string, options: { status?: string; agentId?: string; limit?: number; offset?: number } = {}) {
    const params: any[] = [companyId];
    let sql = "SELECT * FROM heartbeat_runs WHERE company_id = ?";
    if (options.status) {
      sql += " AND status = ?";
      params.push(options.status);
    }
    if (options.agentId) {
      sql += " AND agent_id = ?";
      params.push(options.agentId);
    }
    sql += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(options.limit ?? 50, options.offset ?? 0);

    const rows = db().prepare(sql).all(...params) as Record<string, any>[];
    return rows.map(hydrateRun);
  },

  get(companyId: string, runId: string) {
    const row = db()
      .prepare("SELECT * FROM heartbeat_runs WHERE id = ? AND company_id = ?")
      .get(runId, companyId) as Record<string, any> | undefined;
    return row ? hydrateRun(row) : null;
  },

  listEvents(companyId: string, runId: string, limit = 200, offset = 0) {
    const run = db()
      .prepare("SELECT id FROM heartbeat_runs WHERE id = ? AND company_id = ?")
      .get(runId, companyId);
    if (!run) return [];
    const rows = db()
      .prepare("SELECT * FROM heartbeat_run_events WHERE run_id = ? ORDER BY seq ASC LIMIT ? OFFSET ?")
      .all(runId, limit, offset) as Record<string, any>[];
    return rows.map(hydrateRunEvent);
  },

  listLogs(companyId: string, runId: string) {
    const run = this.get(companyId, runId);
    if (!run) return null;
    const entries = db()
      .prepare("SELECT * FROM run_logs WHERE run_id = ? ORDER BY created_at ASC")
      .all(runId) as Record<string, any>[];
    return {
      runId,
      logStore: run.logStore ?? null,
      logRef: run.logRef ?? null,
      entries: entries.map((entry) => redactSensitiveFields(toCamel(entry))),
    };
  },

  dashboardSummary(companyId: string) {
    const counts = db()
      .prepare(
        `SELECT
          COUNT(*) as total,
          SUM(CASE WHEN status IN ('queued', 'running') THEN 1 ELSE 0 END) as live,
          SUM(CASE WHEN status IN ('succeeded', 'completed', 'finished') THEN 1 ELSE 0 END) as succeeded,
          SUM(CASE WHEN status IN ('failed', 'error') THEN 1 ELSE 0 END) as failed
         FROM heartbeat_runs WHERE company_id = ?`,
      )
      .get(companyId) as Record<string, any>;
    return toCamel(counts);
  },
};
