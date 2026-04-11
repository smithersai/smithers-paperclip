/**
 * Work product routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch, requireCompanyAccess } from "../helpers.js";
import type { AppEnv } from "../types.js";

export function workProductRoutes() {
  const app = new Hono<AppEnv>();

  // GET /issues/:issueId/work-products — list
  app.get("/issues/:issueId/work-products", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const issue = db.prepare("SELECT id, company_id FROM issues WHERE id = ?").get(issueId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const rows = db
      .prepare(
        "SELECT * FROM work_products WHERE issue_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(issueId, limit, offset);

    return c.json(rows.map((r) => toJson(enrichRow(r, "workProduct"))));
  });

  // POST /issues/:issueId/work-products — create
  app.post("/issues/:issueId/work-products", async (c) => {
    const issueId = c.req.param("issueId") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const issue = db
      .prepare("SELECT id, company_id, project_id FROM issues WHERE id = ?")
      .get(issueId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    // Top-level issue work-product routes previously skipped company authorization.
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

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
      `INSERT INTO work_products (id, company_id, issue_id, type, provider, external_id, title, url, status, review_state, health, is_primary, summary, metadata, creator_run_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      issue.company_id,
      issueId,
      body.type ?? null,
      body.provider || "paperclip",
      body.externalId ?? null,
      body.title,
      body.url ?? null,
      body.status ?? "active",
      body.reviewState ?? "none",
      body.health ?? "unknown",
      body.isPrimary ? 1 : 0,
      body.summary ?? null,
      body.metadata ? JSON.stringify(body.metadata) : "{}",
      body.creatorRunId ?? null,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM work_products WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "workProduct")), 201);
  });

  // PATCH /work-products/:id — update
  app.patch("/work-products/:id", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM work_products WHERE id = ?")
      .get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Work product not found");
    }
    const accessError = requireCompanyAccess(c, (existing as any).company_id);
    if (accessError) return accessError;

    const allowedFields: Record<string, string> = {
      title: "title",
      url: "url",
      status: "status",
      reviewState: "review_state",
      isPrimary: "is_primary",
      summary: "summary",
      externalId: "external_id",
      // healthStatus used to update a non-existent column; the table stores health.
      healthStatus: "health",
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
    return c.json(toJson(enrichRow(row, "workProduct")));
  });

  // DELETE /work-products/:id — delete
  app.delete("/work-products/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id, company_id FROM work_products WHERE id = ?")
      .get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Work product not found");
    }
    const accessError = requireCompanyAccess(c, (existing as any).company_id);
    if (accessError) return accessError;

    db.prepare("DELETE FROM work_products WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  return app;
}
