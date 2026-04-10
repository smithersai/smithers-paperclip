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
