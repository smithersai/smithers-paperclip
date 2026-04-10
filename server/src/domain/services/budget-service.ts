/**
 * Budget domain service.
 *
 * Manages budget policies, evaluates hard/soft thresholds,
 * creates budget incidents, and enforces invocation blocks.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch, buildSetClause } from "./helpers.js";

function db() {
  return getSqlite();
}

/** Get start of current UTC month as epoch seconds */
function monthStart(): number {
  const now = new Date();
  return Math.floor(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime() / 1000);
}

function getCurrentSpendForScope(
  companyId: string,
  scope: string,
  scopeId: string | null,
): number {
  const start = monthStart();
  let sql: string;
  const params: any[] = [companyId, start];

  switch (scope) {
    case "company":
      sql = "SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE company_id = ? AND occurred_at >= ?";
      break;
    case "agent":
      sql =
        "SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE company_id = ? AND occurred_at >= ? AND agent_id = ?";
      params.push(scopeId);
      break;
    case "project":
      sql =
        "SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE company_id = ? AND occurred_at >= ? AND project_id = ?";
      params.push(scopeId);
      break;
    default:
      sql = "SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE company_id = ? AND occurred_at >= ?";
  }

  const row = db().prepare(sql).get(...params) as { total: number };
  return row.total;
}

export const budgetService = {
  list(companyId: string) {
    const rows = db()
      .prepare("SELECT * FROM budget_policies WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return toCamelArray(rows);
  },

  create(
    companyId: string,
    data: {
      scope: string;
      scopeId?: string;
      metric?: string;
      window?: string;
      amount: number;
      warningPct?: number;
      hardStop?: boolean;
      notifications?: boolean;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    db()
      .prepare(
        `INSERT INTO budget_policies (id, company_id, scope, scope_id, metric, window, amount,
         warning_pct, hard_stop, notifications, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.scope,
        data.scopeId ?? null,
        data.metric ?? "billed_cents",
        data.window ?? "calendar_month_utc",
        data.amount,
        data.warningPct ?? 80,
        data.hardStop ? 1 : 0,
        data.notifications !== false ? 1 : 0,
        now,
        now,
      );

    const row = db().prepare("SELECT * FROM budget_policies WHERE id = ?").get(id) as Record<string, any>;
    return toCamel(row);
  },

  update(companyId: string, id: string, data: Record<string, any>) {
    if ("hardStop" in data) {
      data.hardStop = data.hardStop ? 1 : 0;
    }
    if ("notifications" in data) {
      data.notifications = data.notifications ? 1 : 0;
    }
    if ("active" in data) {
      data.active = data.active ? 1 : 0;
    }

    const { clause, params } = buildSetClause(data, [
      "scope",
      "scopeId",
      "metric",
      "window",
      "amount",
      "warningPct",
      "hardStop",
      "notifications",
      "active",
    ]);
    if (!clause) {
      const row = db()
        .prepare("SELECT * FROM budget_policies WHERE id = ? AND company_id = ?")
        .get(id, companyId) as Record<string, any> | undefined;
      return row ? toCamel(row) : null;
    }

    const now = nowEpoch();
    db()
      .prepare(`UPDATE budget_policies SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
      .run(...params, now, id, companyId);

    const row = db()
      .prepare("SELECT * FROM budget_policies WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? toCamel(row) : null;
  },

  delete(companyId: string, id: string) {
    db().prepare("DELETE FROM budget_policies WHERE id = ? AND company_id = ?").run(id, companyId);
  },

  evaluate(companyId: string) {
    const policies = db()
      .prepare("SELECT * FROM budget_policies WHERE company_id = ? AND active = 1")
      .all(companyId) as Record<string, any>[];

    const incidents: Record<string, any>[] = [];
    const now = nowEpoch();

    for (const policy of policies) {
      const currentSpend = getCurrentSpendForScope(companyId, policy.scope, policy.scope_id);
      const pct = (currentSpend / policy.amount) * 100;

      // Check if threshold breached
      const breached = pct >= (policy.warning_pct ?? 80);

      if (breached) {
        // Check if there's already an active incident for this policy
        const existingIncident = db()
          .prepare(
            "SELECT id FROM budget_incidents WHERE budget_policy_id = ? AND status = 'active' AND company_id = ?",
          )
          .get(policy.id, companyId);

        if (!existingIncident) {
          const incidentId = randomUUID();
          db()
            .prepare(
              `INSERT INTO budget_incidents (id, company_id, budget_policy_id, observed_amount, threshold, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
            )
            .run(incidentId, companyId, policy.id, currentSpend, policy.amount, now, now);
          incidents.push({ id: incidentId, policyId: policy.id, scope: policy.scope, scopeId: policy.scope_id, currentSpend, threshold: policy.amount, hardStop: !!policy.hard_stop });
        }
      }
    }

    return incidents;
  },

  listIncidents(companyId: string) {
    const rows = db()
      .prepare("SELECT * FROM budget_incidents WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return toCamelArray(rows);
  },

  resolveIncident(companyId: string, id: string, action: "keep_paused" | "raise_and_resume") {
    const now = nowEpoch();
    const status = action === "keep_paused" ? "resolved_paused" : "resolved_resumed";

    db()
      .prepare(
        "UPDATE budget_incidents SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND company_id = ?",
      )
      .run(status, now, now, id, companyId);

    const row = db()
      .prepare("SELECT * FROM budget_incidents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? toCamel(row) : null;
  },

  checkInvocationAllowed(companyId: string, agentId: string): { allowed: boolean; reason?: string } {
    // Check for active hard-stop incidents at company scope
    const companyIncident = db()
      .prepare(
        `SELECT bi.id FROM budget_incidents bi
         JOIN budget_policies bp ON bp.id = bi.budget_policy_id
         WHERE bi.company_id = ? AND bi.status = 'active' AND bp.hard_stop = 1 AND bp.scope = 'company'`,
      )
      .get(companyId) as { id: string } | undefined;

    if (companyIncident) {
      return { allowed: false, reason: "Company budget hard stop is active" };
    }

    // Check for active hard-stop incidents at agent scope
    const agentIncident = db()
      .prepare(
        `SELECT bi.id FROM budget_incidents bi
         JOIN budget_policies bp ON bp.id = bi.budget_policy_id
         WHERE bi.company_id = ? AND bi.status = 'active' AND bp.hard_stop = 1 AND bp.scope = 'agent' AND bp.scope_id = ?`,
      )
      .get(companyId, agentId) as { id: string } | undefined;

    if (agentIncident) {
      return { allowed: false, reason: "Agent budget hard stop is active" };
    }

    return { allowed: true };
  },
};
