/**
 * Budget domain service.
 *
 * Manages budget policies, evaluates hard/soft thresholds,
 * creates budget incidents, and enforces invocation blocks.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch, buildSetClause } from "./helpers.js";
import { assertCompanyOwnership } from "./invariants.js";
import { redactSensitiveFields } from "./redaction.js";

type PolicyRow = Record<string, any> & {
  id: string;
  company_id: string;
  scope: "company" | "agent" | "project";
  scope_id: string | null;
  amount: number;
  warning_pct: number | null;
  hard_stop: number;
  notifications: number;
  window: string;
};

type CostEventRow = {
  id: string;
  company_id: string;
  agent_id: string;
  project_id: string | null;
  cost_cents: number;
};

type EvaluationOptions = {
  costEventId?: string;
};

type IncidentResult = {
  id: string;
  policyId: string;
  scope: string;
  scopeId: string;
  currentSpend: number;
  threshold: number;
  hardStop: true;
  created: boolean;
  paused: boolean;
  cancelledRuns: number;
};

type WarningResult = {
  id: string;
  policyId: string;
  scope: string;
  scopeId: string;
  currentSpend: number;
  threshold: number;
  warningPct: number;
};

type ResolveAction = "keep_paused" | "raise_and_resume" | "raise_budget_and_resume";

function db() {
  return getSqlite();
}

function validatePolicyScope(companyId: string, scope: string, scopeId: string | null | undefined) {
  if (scope === "company") return;

  if (scope === "agent") {
    if (!scopeId) throw new Error("agent budget policies require scopeId");
    const normalizedScopeId = scopeId;
    const row = db()
      .prepare("SELECT company_id FROM agents WHERE id = ?")
      .get(normalizedScopeId) as { company_id: string } | undefined;
    assertCompanyOwnership(companyId, row?.company_id, "Agent");
    return;
  }

  if (scope === "project") {
    if (!scopeId) throw new Error("project budget policies require scopeId");
    const normalizedScopeId = scopeId;
    const row = db()
      .prepare("SELECT company_id FROM projects WHERE id = ?")
      .get(normalizedScopeId) as { company_id: string } | undefined;
    assertCompanyOwnership(companyId, row?.company_id, "Project");
    return;
  }

  throw new Error(`Unsupported budget policy scope "${scope}"`);
}

/** Get start of current UTC month as epoch seconds */
function monthStart(): number {
  const now = new Date();
  return Math.floor(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).getTime() / 1000);
}

function monthEnd(): number {
  const now = new Date();
  return Math.floor(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).getTime() / 1000);
}

function windowStart(policy: Pick<PolicyRow, "window">): number {
  return policy.window === "lifetime" ? 0 : monthStart();
}

function scopeIdForPolicy(companyId: string, policy: Pick<PolicyRow, "scope" | "scope_id">): string {
  return policy.scope === "company" ? companyId : policy.scope_id ?? companyId;
}

function isHardStop(policy: Pick<PolicyRow, "hard_stop">): boolean {
  return Number(policy.hard_stop) === 1;
}

function notificationsEnabled(policy: Pick<PolicyRow, "notifications">): boolean {
  return Number(policy.notifications) !== 0;
}

function getCurrentSpendForScope(
  companyId: string,
  scope: string,
  scopeId: string | null,
  start = monthStart(),
): number {
  let sql: string;
  const params: any[] = [companyId];
  const timeFilter = start > 0 ? " AND occurred_at >= ?" : "";
  if (start > 0) params.push(start);

  switch (scope) {
    case "company":
      sql = `SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE company_id = ?${timeFilter}`;
      break;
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

  const row = db().prepare(sql).get(...params) as { total: number };
  return Number(row?.total ?? 0);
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

function eventAppliesToPolicy(event: CostEventRow | null, policy: PolicyRow): boolean {
  if (!event) return false;
  if (policy.scope === "company") return event.company_id === policy.company_id;
  if (policy.scope === "agent") return event.agent_id === policy.scope_id;
  if (policy.scope === "project") return event.project_id === policy.scope_id;
  return false;
}

function activeIncidentForPolicy(
  companyId: string,
  policyId: string,
): { id: string; linked_approval_id: string | null } | undefined {
  return db()
    .prepare(
      "SELECT id, linked_approval_id FROM budget_incidents WHERE budget_policy_id = ? AND status = 'active' AND company_id = ?",
    )
    .get(policyId, companyId) as { id: string; linked_approval_id: string | null } | undefined;
}

function isActiveIncidentUniquenessError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed:\s*budget_incidents\.company_id,\s*budget_incidents\.budget_policy_id/i.test(
    message,
  );
}

function createBudgetOverrideApproval(params: {
  companyId: string;
  policy: PolicyRow;
  incidentId: string;
  observed: number;
  threshold: number;
  scopeId: string;
  now: number;
}) {
  const id = randomUUID();
  const payload = redactSensitiveFields({
    incidentId: params.incidentId,
    policyId: params.policy.id,
    scopeType: params.policy.scope,
    scopeId: params.scopeId,
    scopeName:
      params.policy.scope === "company"
        ? "Company"
        : params.policy.scope === "agent"
          ? "Agent"
          : "Project",
    metric: "billed_cents",
    windowKind: params.policy.window,
    observedAmount: params.observed,
    budgetAmount: params.threshold,
    guidance: "Raise budget and resume paused scope when approved.",
  });

  db()
    .prepare(
      `INSERT INTO approvals (id, company_id, type, title, description, payload, requester_id, requester_type,
       status, linked_issue_id, created_at, updated_at)
       VALUES (?, ?, 'budget_override_required', ?, ?, ?, 'budget-service', 'system', 'pending', NULL, ?, ?)`,
    )
    .run(
      id,
      params.companyId,
      `Budget override required (${params.policy.scope})`,
      `Budget hard stop reached for ${params.policy.scope} scope.`,
      JSON.stringify(payload),
      params.now,
      params.now,
    );

  return id;
}

function ensureIncidentApproval(params: {
  companyId: string;
  policy: PolicyRow;
  incidentId: string;
  observed: number;
  threshold: number;
  scopeId: string;
  now: number;
}) {
  const row = db()
    .prepare("SELECT linked_approval_id FROM budget_incidents WHERE id = ? AND company_id = ?")
    .get(params.incidentId, params.companyId) as { linked_approval_id: string | null } | undefined;

  if (row?.linked_approval_id) {
    return row.linked_approval_id;
  }

  const approvalId = createBudgetOverrideApproval(params);
  db()
    .prepare("UPDATE budget_incidents SET linked_approval_id = ?, updated_at = ? WHERE id = ? AND company_id = ?")
    .run(approvalId, params.now, params.incidentId, params.companyId);
  return approvalId;
}

function createIncident(companyId: string, policy: PolicyRow, observed: number, now: number): string {
  const incidentId = randomUUID();
  db()
    .prepare(
      `INSERT INTO budget_incidents (id, company_id, budget_policy_id, observed_amount, threshold, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    )
    .run(incidentId, companyId, policy.id, observed, policy.amount, now, now);
  return incidentId;
}

function updateObservedAmount(incidentId: string, observed: number, now: number) {
  db()
    .prepare(
      "UPDATE budget_incidents SET observed_amount = MAX(observed_amount, ?), updated_at = ? WHERE id = ?",
    )
    .run(observed, now, incidentId);
}

function getOrCreateActiveIncident(params: {
  companyId: string;
  policy: PolicyRow;
  observed: number;
  now: number;
}): { id: string; linked_approval_id: string | null; created: boolean } {
  const upsertIncident = db().transaction(() => {
    const existing = activeIncidentForPolicy(params.companyId, params.policy.id);
    if (existing) {
      updateObservedAmount(existing.id, params.observed, params.now);
      return { ...existing, created: false };
    }

    try {
      const id = createIncident(params.companyId, params.policy, params.observed, params.now);
      return { id, linked_approval_id: null, created: true };
    } catch (error) {
      if (!isActiveIncidentUniquenessError(error)) {
        throw error;
      }
      const concurrent = activeIncidentForPolicy(params.companyId, params.policy.id);
      if (!concurrent) {
        throw error;
      }
      updateObservedAmount(concurrent.id, params.observed, params.now);
      return { ...concurrent, created: false };
    }
  });

  return upsertIncident();
}

function cancelActiveRuns(companyId: string, scope: string, scopeId: string, now: number): number {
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

  const result = db().prepare(sql).run(...params);
  return Number(result.changes ?? 0);
}

function pauseScope(companyId: string, policy: PolicyRow, now: number): { paused: boolean; cancelledRuns: number } {
  const scopeId = scopeIdForPolicy(companyId, policy);
  let paused = false;

  if (policy.scope === "company") {
    const result = db()
      .prepare(
        `UPDATE companies
         SET status = 'paused', pause_reason = 'budget', paused_at = COALESCE(paused_at, ?), updated_at = ?
         WHERE id = ? AND status != 'paused'`,
      )
      .run(now, now, companyId);
    paused = Number(result.changes ?? 0) > 0;
  } else if (policy.scope === "agent") {
    const result = db()
      .prepare(
        `UPDATE agents
         SET status = 'paused', pause_reason = 'budget', paused_at = COALESCE(paused_at, ?), updated_at = ?
         WHERE id = ? AND company_id = ? AND status NOT IN ('paused', 'terminated')`,
      )
      .run(now, now, scopeId, companyId);
    paused = Number(result.changes ?? 0) > 0;
  } else if (policy.scope === "project") {
    const result = db()
      .prepare(
        `UPDATE projects
         SET status = 'paused', pause_reason = 'budget', paused_at = COALESCE(paused_at, ?), updated_at = ?
         WHERE id = ? AND company_id = ? AND status NOT IN ('paused', 'archived')`,
      )
      .run(now, now, scopeId, companyId);
    paused = Number(result.changes ?? 0) > 0;
  }

  return { paused, cancelledRuns: cancelActiveRuns(companyId, policy.scope, scopeId, now) };
}

function warningAlreadyLogged(companyId: string, policyId: string, start: number): boolean {
  const existing = db()
    .prepare(
      `SELECT id FROM activity_events
       WHERE company_id = ? AND action = 'budget.warning' AND entity_type = 'budget_policy'
         AND entity_id = ? AND created_at >= ?
       LIMIT 1`,
    )
    .get(companyId, policyId, start) as { id: string } | undefined;
  return !!existing;
}

function logWarning(companyId: string, policy: PolicyRow, observed: number, threshold: number, now: number): WarningResult {
  const id = randomUUID();
  const scopeId = scopeIdForPolicy(companyId, policy);
  const warningPct = Number(policy.warning_pct ?? 80);

  db()
    .prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id,
       details, created_at)
       VALUES (?, ?, 'system', 'budget-service', 'budget.warning', 'budget_policy', ?, ?, ?)`,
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
        windowStart: windowStart(policy),
      }),
      now,
    );

  return {
    id,
    policyId: policy.id,
    scope: policy.scope,
    scopeId,
    currentSpend: observed,
    threshold,
    warningPct,
  };
}

function hasOtherActiveHardStop(companyId: string, scope: string, scopeId: string, incidentId: string): boolean {
  const row = db()
    .prepare(
      `SELECT bi.id
       FROM budget_incidents bi
       JOIN budget_policies bp ON bp.id = bi.budget_policy_id
       WHERE bi.company_id = ? AND bi.status = 'active' AND bp.hard_stop = 1
         AND bp.scope = ? AND COALESCE(bp.scope_id, ?) = ? AND bi.id != ?
       LIMIT 1`,
    )
    .get(companyId, scope, scopeId, scopeId, incidentId) as { id: string } | undefined;
  return !!row;
}

function resumeScope(companyId: string, scope: string, scopeId: string, incidentId: string, now: number) {
  if (hasOtherActiveHardStop(companyId, scope, scopeId, incidentId)) return;

  if (scope === "company") {
    db()
      .prepare(
        "UPDATE companies SET status = 'active', pause_reason = NULL, paused_at = NULL, updated_at = ? WHERE id = ? AND status = 'paused' AND pause_reason = 'budget'",
      )
      .run(now, companyId);
  } else if (scope === "agent") {
    db()
      .prepare(
        "UPDATE agents SET status = 'active', pause_reason = NULL, paused_at = NULL, updated_at = ? WHERE id = ? AND company_id = ? AND status = 'paused' AND pause_reason = 'budget'",
      )
      .run(now, scopeId, companyId);
  } else if (scope === "project") {
    db()
      .prepare(
        "UPDATE projects SET status = 'active', pause_reason = NULL, paused_at = NULL, updated_at = ? WHERE id = ? AND company_id = ? AND status = 'paused' AND pause_reason = 'budget'",
      )
      .run(now, scopeId, companyId);
  }
}

export const budgetService = {
  /** Reconcile company/agent month spend counters to the current UTC month window. */
  ensureCurrentMonthSpendWindow(companyId: string) {
    reconcileCurrentMonthSpend(companyId, nowEpoch());
  },

  /** List budget policies for a company. */
  list(companyId: string) {
    const rows = db()
      .prepare("SELECT * FROM budget_policies WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return toCamelArray(rows);
  },

  /** Create a budget policy for a company. */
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
    validatePolicyScope(companyId, data.scope, data.scopeId ?? null);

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

  /** Update a budget policy for a company. */
  update(companyId: string, id: string, data: Record<string, any>) {
    const current = db()
      .prepare("SELECT scope, scope_id FROM budget_policies WHERE id = ? AND company_id = ?")
      .get(id, companyId) as { scope: string; scope_id: string | null } | undefined;
    if (!current) return null;

    const nextScope = "scope" in data ? data.scope : current.scope;
    const nextScopeId = "scopeId" in data ? data.scopeId ?? null : current.scope_id;
    validatePolicyScope(companyId, nextScope, nextScopeId);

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

  /** Delete a budget policy for a company. */
  delete(companyId: string, id: string) {
    db().prepare("DELETE FROM budget_policies WHERE id = ? AND company_id = ?").run(id, companyId);
  },

  /** Evaluate active budget policies for a company. */
  evaluate(companyId: string, options: EvaluationOptions = {}) {
    const now = nowEpoch();
    reconcileCurrentMonthSpend(companyId, now);

    const policies = db()
      .prepare("SELECT * FROM budget_policies WHERE company_id = ? AND active = 1")
      .all(companyId) as PolicyRow[];

    const event = options.costEventId
      ? (db()
          .prepare("SELECT id, company_id, agent_id, project_id, cost_cents FROM cost_events WHERE id = ? AND company_id = ?")
          .get(options.costEventId, companyId) as CostEventRow | undefined) ?? null
      : null;

    const incidents: IncidentResult[] = [];
    const warnings: WarningResult[] = [];

    for (const policy of policies) {
      const amount = Number(policy.amount ?? 0);
      if (!Number.isFinite(amount) || amount <= 0) continue;

      const start = windowStart(policy);
      const currentSpend = getCurrentSpendForScope(companyId, policy.scope, policy.scope_id, start);
      const scopeId = scopeIdForPolicy(companyId, policy);
      const warningPct = Number(policy.warning_pct ?? 80);
      const warningThreshold = amount * (warningPct / 100);

      if (
        notificationsEnabled(policy) &&
        warningThreshold > 0 &&
        currentSpend >= warningThreshold
      ) {
        const eventCost = eventAppliesToPolicy(event, policy) ? Number(event?.cost_cents ?? 0) : 0;
        const crossedWarning = event ? currentSpend - eventCost < warningThreshold : true;
        if (crossedWarning && !warningAlreadyLogged(companyId, policy.id, start)) {
          warnings.push(logWarning(companyId, policy, currentSpend, warningThreshold, now));
        }
      }

      if (!isHardStop(policy) || currentSpend < amount) continue;

      const incidentResult = getOrCreateActiveIncident({
        companyId,
        policy,
        observed: currentSpend,
        now,
      });
      const incidentId = incidentResult.id;
      ensureIncidentApproval({
        companyId,
        policy,
        incidentId,
        observed: currentSpend,
        threshold: amount,
        scopeId,
        now,
      });

      const enforcement = pauseScope(companyId, policy, now);
      incidents.push({
        id: incidentId,
        policyId: policy.id,
        scope: policy.scope,
        scopeId,
        currentSpend,
        threshold: amount,
        hardStop: true,
        created: incidentResult.created,
        paused: enforcement.paused,
        cancelledRuns: enforcement.cancelledRuns,
      });
    }

    return {
      companyId,
      costEventId: options.costEventId ?? null,
      evaluatedAt: now,
      evaluatedPolicies: policies.length,
      breached: incidents.length > 0,
      incidents,
      warnings,
    };
  },

  /** Build a budget overview for a company. */
  overview(companyId: string) {
    reconcileCurrentMonthSpend(companyId, nowEpoch());

    const company = db()
      .prepare("SELECT current_month_spend, monthly_budget FROM companies WHERE id = ?")
      .get(companyId) as { current_month_spend: number; monthly_budget: number | null } | undefined;

    const policies = db()
      .prepare("SELECT * FROM budget_policies WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as PolicyRow[];

    const activeIncidents = db()
      .prepare("SELECT * FROM budget_incidents WHERE company_id = ? AND status = 'active' ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];

    const activeIncidentIds = new Map(
      activeIncidents.map((incident) => [incident.budget_policy_id as string, incident.id as string]),
    );

    const policySummaries = policies.map((policy) => {
      const amount = Number(policy.amount ?? 0);
      const currentSpend = getCurrentSpendForScope(companyId, policy.scope, policy.scope_id, windowStart(policy));
      const warningPct = Number(policy.warning_pct ?? 80);
      const warningThreshold = amount > 0 ? amount * (warningPct / 100) : 0;
      const utilizationPercent = amount > 0 ? Math.round((currentSpend / amount) * 100) : 0;
      return {
        ...toCamel(policy),
        scopeId: scopeIdForPolicy(companyId, policy),
        currentSpend,
        utilizationPercent,
        warningThreshold,
        warningBreached: warningThreshold > 0 && currentSpend >= warningThreshold,
        hardStopBreached: isHardStop(policy) && amount > 0 && currentSpend >= amount,
        activeIncidentId: activeIncidentIds.get(policy.id) ?? null,
      };
    });

    const monthSpendCents = getCurrentSpendForScope(companyId, "company", null, monthStart());
    const monthBudgetCents = Number(company?.monthly_budget ?? 0);

    const pausedAgents = (
      db()
        .prepare("SELECT COUNT(*) as count FROM agents WHERE company_id = ? AND status = 'paused'")
        .get(companyId) as { count: number }
    ).count;
    const pausedProjects = (
      db()
        .prepare("SELECT COUNT(*) as count FROM projects WHERE company_id = ? AND status = 'paused'")
        .get(companyId) as { count: number }
    ).count;

    return {
      companyId,
      monthSpendCents,
      monthBudgetCents,
      utilizationPercent: monthBudgetCents > 0 ? Math.round((monthSpendCents / monthBudgetCents) * 100) : 0,
      windowStart: monthStart(),
      windowEnd: monthEnd(),
      policies: policySummaries,
      activeIncidents: toCamelArray(activeIncidents),
      activeIncidentCount: activeIncidents.length,
      pausedAgentCount: pausedAgents,
      pausedProjectCount: pausedProjects,
    };
  },

  /** List budget incidents for a company. */
  listIncidents(companyId: string) {
    const rows = db()
      .prepare("SELECT * FROM budget_incidents WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return toCamelArray(rows);
  },

  /** Resolve a budget incident. */
  resolveIncident(
    companyId: string,
    id: string,
    action: ResolveAction,
    options: { amount?: number } = {},
  ) {
    const now = nowEpoch();
    const row = db()
      .prepare(
        `SELECT bi.*, bp.scope, bp.scope_id, bp.amount AS policy_amount
         FROM budget_incidents bi
         JOIN budget_policies bp ON bp.id = bi.budget_policy_id
         WHERE bi.id = ? AND bi.company_id = ?`,
      )
      .get(id, companyId) as Record<string, any> | undefined;
    if (!row) return null;

    const normalizedAction = action === "raise_budget_and_resume" ? "raise_and_resume" : action;
    const scope = row.scope as string;
    const scopeId = scope === "company" ? companyId : String(row.scope_id);
    const status = normalizedAction === "keep_paused" ? "resolved_paused" : "resolved_resumed";

    if (normalizedAction === "raise_and_resume") {
      const currentPolicyAmount = Number(row.policy_amount ?? row.threshold ?? 0);
      const observedAmount = Number(row.observed_amount ?? 0);
      const nextAmount = options.amount ?? Math.max(currentPolicyAmount + 1, observedAmount + 1);
      db()
        .prepare("UPDATE budget_policies SET amount = ?, updated_at = ? WHERE id = ? AND company_id = ?")
        .run(nextAmount, now, row.budget_policy_id, companyId);
    }

    db()
      .prepare(
        "UPDATE budget_incidents SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND company_id = ?",
      )
      .run(status, now, now, id, companyId);

    if (normalizedAction === "raise_and_resume") {
      resumeScope(companyId, scope, scopeId, id, now);
    }

    const linkedApprovalId = String(row.linked_approval_id ?? "");
    if (linkedApprovalId) {
      db()
        .prepare(
          "UPDATE approvals SET status = ?, decision_note = COALESCE(decision_note, ?), decision_at = COALESCE(decision_at, ?), updated_at = ? WHERE id = ? AND company_id = ? AND status IN ('pending', 'revision_requested')",
        )
        .run(
          normalizedAction === "raise_and_resume" ? "approved" : "rejected",
          normalizedAction === "raise_and_resume"
            ? "Budget incident resolved by raising budget."
            : "Budget incident kept paused.",
          now,
          now,
          linkedApprovalId,
          companyId,
        );
    }

    const updated = db()
      .prepare("SELECT * FROM budget_incidents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return updated ? toCamel(updated) : null;
  },

  /** Check whether a run is allowed under active budget incidents. */
  checkInvocationAllowed(
    companyId: string,
    agentId: string,
    projectId?: string | null,
  ): { allowed: boolean; reason?: string; incidentId?: string } {
    reconcileCurrentMonthSpend(companyId, nowEpoch());

    const companyIncident = db()
      .prepare(
        `SELECT bi.id FROM budget_incidents bi
         JOIN budget_policies bp ON bp.id = bi.budget_policy_id
         WHERE bi.company_id = ? AND bi.status = 'active' AND bp.hard_stop = 1 AND bp.scope = 'company'
         LIMIT 1`,
      )
      .get(companyId) as { id: string } | undefined;

    if (companyIncident) {
      return { allowed: false, reason: "Company budget hard stop is active", incidentId: companyIncident.id };
    }

    const agentIncident = db()
      .prepare(
        `SELECT bi.id FROM budget_incidents bi
         JOIN budget_policies bp ON bp.id = bi.budget_policy_id
         WHERE bi.company_id = ? AND bi.status = 'active' AND bp.hard_stop = 1
           AND bp.scope = 'agent' AND bp.scope_id = ?
         LIMIT 1`,
      )
      .get(companyId, agentId) as { id: string } | undefined;

    if (agentIncident) {
      return { allowed: false, reason: "Agent budget hard stop is active", incidentId: agentIncident.id };
    }

    if (projectId) {
      const projectIncident = db()
        .prepare(
          `SELECT bi.id FROM budget_incidents bi
           JOIN budget_policies bp ON bp.id = bi.budget_policy_id
           WHERE bi.company_id = ? AND bi.status = 'active' AND bp.hard_stop = 1
             AND bp.scope = 'project' AND bp.scope_id = ?
           LIMIT 1`,
        )
        .get(companyId, projectId) as { id: string } | undefined;

      if (projectIncident) {
        return { allowed: false, reason: "Project budget hard stop is active", incidentId: projectIncident.id };
      }
    }

    return { allowed: true };
  },
};
