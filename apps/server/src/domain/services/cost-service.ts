/**
 * Cost domain service.
 *
 * Records cost events, aggregates spend by agent/model/provider/project,
 * and provides rolling-window spend queries.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch } from "./helpers.js";
import { assertCompanyOwnership } from "./invariants.js";
import { budgetService } from "./budget-service.js";

function db() {
  return getSqlite();
}

/** Get start of current UTC month as epoch seconds */
function monthStart(): number {
  const now = new Date();
  return Math.floor(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime() / 1000);
}

function reconcileCurrentMonthSpend(companyId: string, now: number) {
  const start = monthStart();

  const companySpend = db()
    .prepare(
      "SELECT COALESCE(SUM(cost_cents), 0) AS total FROM cost_events WHERE company_id = ? AND occurred_at >= ?",
    )
    .get(companyId, start) as { total: number };
  db()
    .prepare("UPDATE companies SET current_month_spend = ?, updated_at = ? WHERE id = ?")
    .run(Number(companySpend?.total ?? 0), now, companyId);

  db()
    .prepare(
      `UPDATE agents
       SET current_month_spend = COALESCE((
         SELECT SUM(cost_cents)
         FROM cost_events ce
         WHERE ce.company_id = agents.company_id
           AND ce.agent_id = agents.id
           AND ce.occurred_at >= ?
       ), 0),
       updated_at = ?
       WHERE company_id = ?`,
    )
    .run(start, now, companyId);
}

function ensureEntityCompany(
  companyId: string,
  table: "agents" | "issues" | "projects" | "goals" | "heartbeat_runs",
  id: string | null | undefined,
  entityLabel: string,
) {
  if (!id) return;
  const row = db()
    .prepare(`SELECT company_id FROM ${table} WHERE id = ?`)
    .get(id) as { company_id: string } | undefined;
  assertCompanyOwnership(companyId, row?.company_id, entityLabel);
}

export const costService = {
  /** Record a cost event. */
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
    ensureEntityCompany(companyId, "agents", data.agentId, "Agent");
    ensureEntityCompany(companyId, "issues", data.issueId ?? null, "Issue");
    ensureEntityCompany(companyId, "projects", data.projectId ?? null, "Project");
    ensureEntityCompany(companyId, "goals", data.goalId ?? null, "Goal");
    ensureEntityCompany(companyId, "heartbeat_runs", data.heartbeatRunId ?? null, "Heartbeat run");

    const writeCost = db().transaction(() => {
      // Cost insert and spend counters used to commit separately, leaving totals inconsistent on failure.
      reconcileCurrentMonthSpend(companyId, now);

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

      db()
        .prepare(
          "UPDATE agents SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ? AND company_id = ?",
        )
        .run(data.costCents, now, data.agentId, companyId);

      db()
        .prepare(
          "UPDATE companies SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?",
        )
        .run(data.costCents, now, companyId);

      return db().prepare("SELECT * FROM cost_events WHERE id = ?").get(id) as Record<string, any>;
    });

    const row = writeCost();
    const event = toCamel(row);
    return {
      ...event,
      budgetEvaluation: budgetService.evaluate(companyId, { costEventId: id }),
    };
  },

  /** Summarize cost events for a company. */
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

  /** Group cost events by agent for a company. */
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

  /** Group cost events by model for a company. */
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

  /** Group cost events by project for a company. */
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

  /** List cost events for a company. */
  listEvents(companyId: string, limit = 50, offset = 0) {
    const rows = db()
      .prepare(
        "SELECT * FROM cost_events WHERE company_id = ? ORDER BY occurred_at DESC LIMIT ? OFFSET ?",
      )
      .all(companyId, limit, offset) as Record<string, any>[];
    return toCamelArray(rows);
  },
};
