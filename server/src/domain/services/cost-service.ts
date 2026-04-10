/**
 * Cost domain service.
 *
 * Records cost events, aggregates spend by agent/model/provider/project,
 * and provides rolling-window spend queries.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch } from "./helpers.js";

function db() {
  return getSqlite();
}

/** Get start of current UTC month as epoch seconds */
function monthStart(): number {
  const now = new Date();
  return Math.floor(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime() / 1000);
}

export const costService = {
  recordCost(
    companyId: string,
    data: {
      agentId: string;
      issueId?: string;
      projectId?: string;
      goalId?: string;
      heartbeatRunId?: string;
      billingCode?: string;
      provider?: string;
      biller?: string;
      billingType?: string;
      model?: string;
      inputTokens?: number;
      cachedInputTokens?: number;
      outputTokens?: number;
      costCents: number;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    db()
      .prepare(
        `INSERT INTO cost_events (id, company_id, agent_id, issue_id, project_id, goal_id,
         heartbeat_run_id, billing_code, provider, biller, billing_type, model,
         input_tokens, cached_input_tokens, output_tokens, cost_cents, occurred_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.agentId,
        data.issueId ?? null,
        data.projectId ?? null,
        data.goalId ?? null,
        data.heartbeatRunId ?? null,
        data.billingCode ?? null,
        data.provider ?? null,
        data.biller ?? null,
        data.billingType ?? null,
        data.model ?? null,
        data.inputTokens ?? 0,
        data.cachedInputTokens ?? 0,
        data.outputTokens ?? 0,
        data.costCents,
        now,
        now,
      );

    // Update agent current_month_spend
    db()
      .prepare(
        "UPDATE agents SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ? AND company_id = ?",
      )
      .run(data.costCents, now, data.agentId, companyId);

    // Update company current_month_spend
    db()
      .prepare(
        "UPDATE companies SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?",
      )
      .run(data.costCents, now, companyId);

    const row = db().prepare("SELECT * FROM cost_events WHERE id = ?").get(id) as Record<string, any>;
    return toCamel(row);
  },

  getSummary(companyId: string) {
    const start = monthStart();
    const row = db()
      .prepare(
        `SELECT
           COALESCE(SUM(cost_cents), 0) as total_cost_cents,
           COALESCE(SUM(input_tokens), 0) as total_input_tokens,
           COALESCE(SUM(cached_input_tokens), 0) as total_cached_input_tokens,
           COALESCE(SUM(output_tokens), 0) as total_output_tokens,
           COUNT(*) as event_count
         FROM cost_events
         WHERE company_id = ? AND occurred_at >= ?`,
      )
      .get(companyId, start) as Record<string, any>;
    return toCamel(row);
  },

  getByAgent(companyId: string) {
    const start = monthStart();
    const rows = db()
      .prepare(
        `SELECT
           agent_id,
           COALESCE(SUM(cost_cents), 0) as total_cost_cents,
           COALESCE(SUM(input_tokens), 0) as total_input_tokens,
           COALESCE(SUM(output_tokens), 0) as total_output_tokens,
           COUNT(*) as event_count
         FROM cost_events
         WHERE company_id = ? AND occurred_at >= ?
         GROUP BY agent_id
         ORDER BY total_cost_cents DESC`,
      )
      .all(companyId, start) as Record<string, any>[];
    return toCamelArray(rows);
  },

  getByModel(companyId: string) {
    const start = monthStart();
    const rows = db()
      .prepare(
        `SELECT
           model,
           COALESCE(SUM(cost_cents), 0) as total_cost_cents,
           COALESCE(SUM(input_tokens), 0) as total_input_tokens,
           COALESCE(SUM(output_tokens), 0) as total_output_tokens,
           COUNT(*) as event_count
         FROM cost_events
         WHERE company_id = ? AND occurred_at >= ?
         GROUP BY model
         ORDER BY total_cost_cents DESC`,
      )
      .all(companyId, start) as Record<string, any>[];
    return toCamelArray(rows);
  },

  getByProject(companyId: string) {
    const start = monthStart();
    const rows = db()
      .prepare(
        `SELECT
           project_id,
           COALESCE(SUM(cost_cents), 0) as total_cost_cents,
           COALESCE(SUM(input_tokens), 0) as total_input_tokens,
           COALESCE(SUM(output_tokens), 0) as total_output_tokens,
           COUNT(*) as event_count
         FROM cost_events
         WHERE company_id = ? AND occurred_at >= ?
         GROUP BY project_id
         ORDER BY total_cost_cents DESC`,
      )
      .all(companyId, start) as Record<string, any>[];
    return toCamelArray(rows);
  },

  listEvents(companyId: string, limit = 50, offset = 0) {
    const rows = db()
      .prepare(
        "SELECT * FROM cost_events WHERE company_id = ? ORDER BY occurred_at DESC LIMIT ? OFFSET ?",
      )
      .all(companyId, limit, offset) as Record<string, any>[];
    return toCamelArray(rows);
  },
};
