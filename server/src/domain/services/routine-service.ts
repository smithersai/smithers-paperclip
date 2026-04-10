/**
 * Routine domain service.
 *
 * Manages routine CRUD, variable interpolation, trigger management,
 * concurrency/catch-up policies, and routine run history.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, parseJson, nowEpoch, buildSetClause } from "./helpers.js";

function db() {
  return getSqlite();
}

function hydrateRoutine(row: Record<string, any>): Record<string, any> {
  const routine = toCamel(row);
  routine.variables = parseJson(row.variables);
  return routine;
}

export const routineService = {
  list(companyId: string) {
    const rows = db()
      .prepare("SELECT * FROM routines WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return rows.map(hydrateRoutine);
  },

  getById(companyId: string, id: string) {
    const row = db()
      .prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? hydrateRoutine(row) : null;
  },

  create(
    companyId: string,
    data: {
      title: string;
      description?: string;
      projectId?: string;
      goalId?: string;
      parentIssueId?: string;
      assigneeId?: string;
      priority?: string;
      status?: string;
      concurrencyPolicy?: string;
      catchUpPolicy?: string;
      variables?: any[];
      createdById?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    db()
      .prepare(
        `INSERT INTO routines (id, company_id, project_id, goal_id, parent_issue_id, title, description,
         assignee_id, priority, status, concurrency_policy, catch_up_policy, variables,
         created_by_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.projectId ?? null,
        data.goalId ?? null,
        data.parentIssueId ?? null,
        data.title,
        data.description ?? null,
        data.assigneeId ?? null,
        data.priority ?? "medium",
        data.status ?? "active",
        data.concurrencyPolicy ?? "coalesce_if_active",
        data.catchUpPolicy ?? "skip_missed",
        data.variables ? JSON.stringify(data.variables) : "[]",
        data.createdById ?? null,
        now,
        now,
      );

    return this.getById(companyId, id);
  },

  update(companyId: string, id: string, data: Record<string, any>) {
    if ("variables" in data && Array.isArray(data.variables)) {
      data.variables = JSON.stringify(data.variables);
    }

    const { clause, params } = buildSetClause(data, [
      "title",
      "description",
      "projectId",
      "goalId",
      "parentIssueId",
      "assigneeId",
      "priority",
      "status",
      "concurrencyPolicy",
      "catchUpPolicy",
      "variables",
      "updatedById",
    ]);
    if (!clause) return this.getById(companyId, id);

    const now = nowEpoch();
    db()
      .prepare(`UPDATE routines SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
      .run(...params, now, id, companyId);

    return this.getById(companyId, id);
  },

  delete(companyId: string, id: string) {
    db().prepare("DELETE FROM routines WHERE id = ? AND company_id = ?").run(id, companyId);
  },

  // ── Trigger management ──

  addTrigger(
    companyId: string,
    routineId: string,
    data: {
      type: string;
      cronExpression?: string;
      timezone?: string;
      publicTriggerId?: string;
      signingMode?: string;
      signingSecret?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    db()
      .prepare(
        `INSERT INTO routine_triggers (id, routine_id, company_id, type, cron_expression, timezone,
         public_trigger_id, signing_mode, signing_secret, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        routineId,
        companyId,
        data.type,
        data.cronExpression ?? null,
        data.timezone ?? "UTC",
        data.publicTriggerId ?? null,
        data.signingMode ?? "none",
        data.signingSecret ?? null,
        now,
        now,
      );

    const row = db().prepare("SELECT * FROM routine_triggers WHERE id = ?").get(id) as Record<string, any>;
    return toCamel(row);
  },

  updateTrigger(companyId: string, routineId: string, triggerId: string, data: Record<string, any>) {
    const { clause, params } = buildSetClause(data, [
      "type",
      "cronExpression",
      "timezone",
      "publicTriggerId",
      "signingMode",
      "signingSecret",
    ]);
    if (!clause) {
      const row = db()
        .prepare("SELECT * FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?")
        .get(triggerId, routineId, companyId) as Record<string, any> | undefined;
      return row ? toCamel(row) : null;
    }

    const now = nowEpoch();
    db()
      .prepare(
        `UPDATE routine_triggers SET ${clause}, updated_at = ? WHERE id = ? AND routine_id = ? AND company_id = ?`,
      )
      .run(...params, now, triggerId, routineId, companyId);

    const row = db()
      .prepare("SELECT * FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?")
      .get(triggerId, routineId, companyId) as Record<string, any> | undefined;
    return row ? toCamel(row) : null;
  },

  deleteTrigger(companyId: string, routineId: string, triggerId: string) {
    db()
      .prepare("DELETE FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?")
      .run(triggerId, routineId, companyId);
  },

  manualRun(companyId: string, routineId: string) {
    const routine = this.getById(companyId, routineId);
    if (!routine) throw new Error("Routine not found");

    const now = nowEpoch();
    const runId = randomUUID();

    // Create routine run
    db()
      .prepare(
        `INSERT INTO routine_runs (id, routine_id, company_id, source, trigger_payload, status, created_at, updated_at)
         VALUES (?, ?, ?, 'manual', '{}', 'pending', ?, ?)`,
      )
      .run(runId, routineId, companyId, now, now);

    // Create linked issue
    // Get company for issue numbering
    const counterRow = db()
      .prepare(
        "UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ? RETURNING issue_counter, issue_prefix",
      )
      .get(now, companyId) as { issue_counter: number; issue_prefix: string } | undefined;

    if (!counterRow) throw new Error(`Company not found: ${companyId}`);

    const issueId = randomUUID();
    const issueNumber = counterRow.issue_counter;
    const identifier = `${counterRow.issue_prefix}-${issueNumber}`;

    db()
      .prepare(
        `INSERT INTO issues (id, company_id, project_id, parent_id, title, description, status, priority,
         agent_assignee_id, issue_number, identifier, origin_kind, origin_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, 'routine', ?, ?, ?)`,
      )
      .run(
        issueId,
        companyId,
        routine.projectId ?? null,
        routine.parentIssueId ?? null,
        routine.title,
        routine.description ?? null,
        routine.priority ?? "medium",
        routine.assigneeId ?? null,
        issueNumber,
        identifier,
        routineId,
        now,
        now,
      );

    // Link the run to the issue
    db()
      .prepare("UPDATE routine_runs SET linked_issue_id = ?, updated_at = ? WHERE id = ?")
      .run(issueId, now, runId);

    // Update routine last triggered
    db()
      .prepare("UPDATE routines SET last_triggered_at = ?, last_enqueued_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, now, routineId);

    const runRow = db().prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any>;
    return toCamel(runRow);
  },
};
