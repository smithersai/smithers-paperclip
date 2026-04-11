import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { nowEpoch } from "./helpers.js";

type Row = Record<string, any>;

function existsColumn(table: string, column: string): boolean {
  const rows = getSqlite().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

function insertAvailable(table: string, values: Record<string, unknown>) {
  const columns = new Set(
    (getSqlite().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name),
  );
  const keys = Object.keys(values).filter((key) => columns.has(key));
  if (keys.length === 0) return;
  getSqlite()
    .prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
    .run(...(keys.map((key) => values[key]) as any[]));
}

function promotePrimaryTx(issueId: string, nextPrimaryId: string) {
  if (existsColumn("work_products", "is_primary")) {
    getSqlite().prepare("UPDATE work_products SET is_primary = 0 WHERE issue_id = ?").run(issueId);
    getSqlite().prepare("UPDATE work_products SET is_primary = 1 WHERE id = ? AND issue_id = ?").run(nextPrimaryId, issueId);
  }
}

export const workProductService = {
  create(issue: { id: string; companyId: string; projectId?: string | null }, body: Record<string, any>) {
    const now = nowEpoch();
    const id = randomUUID();
    const metadata = body.metadata && typeof body.metadata === "object" ? body.metadata : {};
    const createTx = getSqlite().transaction(() => {
      if (body.isPrimary) {
        promotePrimaryTx(issue.id, id);
      }

      insertAvailable("work_products", {
        id,
        company_id: issue.companyId,
        project_id: issue.projectId ?? null,
        issue_id: issue.id,
        execution_workspace_id: body.executionWorkspaceId ?? null,
        runtime_service_id: body.runtimeServiceId ?? null,
        type: body.type ?? null,
        provider: body.provider ?? "paperclip",
        external_id: body.externalId ?? null,
        title: body.title,
        url: body.url ?? null,
        status: body.status ?? "active",
        review_state: body.reviewState ?? "none",
        is_primary: body.isPrimary ? 1 : 0,
        health: body.healthStatus ?? body.health ?? "unknown",
        health_status: body.healthStatus ?? body.health ?? "unknown",
        summary: body.summary ?? null,
        metadata: JSON.stringify(metadata),
        creator_run_id: body.creatorRunId ?? null,
        created_by_run_id: body.creatorRunId ?? null,
        created_at: now,
        updated_at: now,
      });
    });
    createTx();
    return getSqlite().prepare("SELECT * FROM work_products WHERE id = ?").get(id) as Row | undefined;
  },

  update(id: string, body: Record<string, any>) {
    const existing = getSqlite().prepare("SELECT * FROM work_products WHERE id = ?").get(id) as Row | undefined;
    if (!existing) return null;

    const updates: string[] = [];
    const values: any[] = [];
    const now = nowEpoch();

    const scalarMap: Record<string, string> = {
      title: "title",
      url: "url",
      status: "status",
      reviewState: "review_state",
      externalId: "external_id",
      summary: "summary",
      healthStatus: existsColumn("work_products", "health_status") ? "health_status" : "health",
      health: existsColumn("work_products", "health_status") ? "health_status" : "health",
      executionWorkspaceId: "execution_workspace_id",
      runtimeServiceId: "runtime_service_id",
      type: "type",
      provider: "provider",
    };

    for (const [field, column] of Object.entries(scalarMap)) {
      if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
      updates.push(`${column} = ?`);
      values.push(body[field] ?? null);
    }

    if (Object.prototype.hasOwnProperty.call(body, "isPrimary")) {
      updates.push("is_primary = ?");
      values.push(body.isPrimary ? 1 : 0);
    }
    if (Object.prototype.hasOwnProperty.call(body, "metadata")) {
      updates.push("metadata = ?");
      values.push(JSON.stringify(body.metadata ?? {}));
    }

    if (updates.length === 0) return existing;

    const updateTx = getSqlite().transaction(() => {
      if (body.isPrimary) {
        promotePrimaryTx(existing.issue_id, id);
      }
      updates.push("updated_at = ?");
      values.push(now);
      values.push(id);
      getSqlite().prepare(`UPDATE work_products SET ${updates.join(", ")} WHERE id = ?`).run(...values);
    });
    updateTx();

    return getSqlite().prepare("SELECT * FROM work_products WHERE id = ?").get(id) as Row | undefined;
  },

  remove(id: string) {
    const row = getSqlite().prepare("SELECT * FROM work_products WHERE id = ?").get(id) as Row | undefined;
    if (!row) return null;
    const tx = getSqlite().transaction(() => {
      getSqlite().prepare("DELETE FROM work_products WHERE id = ?").run(id);
      if (row.is_primary) {
        const fallback = getSqlite()
          .prepare("SELECT id FROM work_products WHERE issue_id = ? ORDER BY created_at DESC LIMIT 1")
          .get(row.issue_id) as Row | undefined;
        if (fallback) {
          promotePrimaryTx(row.issue_id, String(fallback.id));
        }
      }
    });
    tx();
    return row;
  },
};
