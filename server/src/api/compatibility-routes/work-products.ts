/**
 * Work product routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import type { AppEnv } from "../types.js";

export function workProductRoutes() {
  const app = new Hono<AppEnv>();

  // GET /issues/:issueId/work-products — list
  app.get("/issues/:issueId/work-products", (c) => {
    const issueId = c.req.param("issueId");
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const issue = db.prepare("SELECT id FROM issues WHERE id = ?").get(issueId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const rows = db
      .prepare(
        "SELECT * FROM work_products WHERE issue_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(issueId, limit, offset);

    return c.json({ data: rows.map((r) => toJson(enrichRow(r))) });
  });

  // POST /issues/:issueId/work-products — create
  app.post("/issues/:issueId/work-products", async (c) => {
    const issueId = c.req.param("issueId");
    const body = await c.req.json();
    const db = getSqlite();

    const issue = db
      .prepare("SELECT id, company_id, project_id FROM issues WHERE id = ?")
      .get(issueId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    if (!body.title) {
      return httpError(c, 400, "VALIDATION", "title is required");
    }
    if (!body.type) {
      return httpError(c, 400, "VALIDATION", "type is required");
    }
    if (!body.provider) {
      return httpError(c, 400, "VALIDATION", "provider is required");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO work_products (id, company_id, project_id, issue_id, execution_workspace_id, runtime_service_id, type, provider, external_id, title, url, status, review_state, is_primary, summary, metadata, created_by_run_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      issue.company_id,
      issue.project_id ?? null,
      issueId,
      body.executionWorkspaceId ?? null,
      body.runtimeServiceId ?? null,
      body.type,
      body.provider,
      body.externalId ?? null,
      body.title,
      body.url ?? null,
      body.status ?? "active",
      body.reviewState ?? "none",
      body.isPrimary ? 1 : 0,
      body.summary ?? null,
      body.metadata ? JSON.stringify(body.metadata) : null,
      body.createdByRunId ?? null,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM work_products WHERE id = ?").get(id);
    return c.json({ data: toJson(enrichRow(row)) }, 201);
  });

  // PATCH /work-products/:id — update
  app.patch("/work-products/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM work_products WHERE id = ?")
      .get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Work product not found");
    }

    const allowedFields: Record<string, string> = {
      title: "title",
      url: "url",
      status: "status",
      reviewState: "review_state",
      isPrimary: "is_primary",
      summary: "summary",
      externalId: "external_id",
      healthStatus: "health_status",
    };
    const jsonFields: Record<string, string> = {
      metadata: "metadata",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        let val = body[camel];
        if (snake === "is_primary") {
          val = val ? 1 : 0;
        }
        vals.push(val);
      }
    }
    for (const [camel, snake] of Object.entries(jsonFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(JSON.stringify(body[camel]));
      }
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE work_products SET ${sets.join(", ")} WHERE id = ?`).run(
      ...vals
    );

    const row = db.prepare("SELECT * FROM work_products WHERE id = ?").get(id);
    return c.json({ data: toJson(enrichRow(row)) });
  });

  // DELETE /work-products/:id — delete
  app.delete("/work-products/:id", (c) => {
    const id = c.req.param("id");
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM work_products WHERE id = ?")
      .get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Work product not found");
    }

    db.prepare("DELETE FROM work_products WHERE id = ?").run(id);
    return c.json({ data: { id, deleted: true } });
  });

  return app;
}
