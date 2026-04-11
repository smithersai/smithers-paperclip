/**
 * Goal domain service.
 *
 * Standard CRUD with company scoping for goals.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch, buildSetClause } from "./helpers.js";

function db() {
  return getSqlite();
}

export const goalService = {
  ensureGoalCompany(companyId: string, id: string, fieldName = "Goal") {
    const row = db()
      .prepare("SELECT company_id FROM goals WHERE id = ?")
      .get(id) as { company_id: string } | undefined;
    if (!row || row.company_id !== companyId) {
      throw new Error(`${fieldName} not found in this company`);
    }
  },

  ensureAgentCompany(companyId: string, id: string, fieldName = "Owner agent") {
    const row = db()
      .prepare("SELECT company_id FROM agents WHERE id = ?")
      .get(id) as { company_id: string } | undefined;
    if (!row || row.company_id !== companyId) {
      throw new Error(`${fieldName} not found in this company`);
    }
  },

  /** List goals for a company. */
  list(companyId: string) {
    const rows = db()
      .prepare("SELECT * FROM goals WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return toCamelArray(rows);
  },

  /** Fetch a goal by id for a company. */
  getById(companyId: string, id: string) {
    const row = db()
      .prepare("SELECT * FROM goals WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? toCamel(row) : null;
  },

  /** Create a goal for a company. */
  create(
    companyId: string,
    data: {
      title: string;
      description?: string;
      level?: string;
      status?: string;
      parentId?: string;
      ownerAgentId?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    if (data.parentId) {
      this.ensureGoalCompany(companyId, data.parentId, "Parent goal");
    }
    if (data.ownerAgentId) {
      this.ensureAgentCompany(companyId, data.ownerAgentId);
    }

    db()
      .prepare(
        `INSERT INTO goals (id, company_id, title, description, level, status, parent_id, owner_agent_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.title,
        data.description ?? null,
        data.level ?? "company",
        data.status ?? "planned",
        data.parentId ?? null,
        data.ownerAgentId ?? null,
        now,
        now,
      );

    return this.getById(companyId, id);
  },

  /** Update a goal for a company. */
  update(companyId: string, id: string, data: Record<string, any>) {
    if (data.parentId) {
      this.ensureGoalCompany(companyId, data.parentId, "Parent goal");
    }
    if (data.ownerAgentId) {
      this.ensureAgentCompany(companyId, data.ownerAgentId);
    }

    const { clause, params } = buildSetClause(data, [
      "title",
      "description",
      "level",
      "status",
      "parentId",
      "ownerAgentId",
    ]);
    if (!clause) return this.getById(companyId, id);
    const now = nowEpoch();
    db()
      .prepare(`UPDATE goals SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
      .run(...params, now, id, companyId);
    return this.getById(companyId, id);
  },

  /** Delete a goal for a company. */
  delete(companyId: string, id: string) {
    db().prepare("DELETE FROM goals WHERE id = ? AND company_id = ?").run(id, companyId);
  },
};
