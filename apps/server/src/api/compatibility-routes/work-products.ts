/**
 * Work product routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { workProductService } from "../../domain/services/work-product-service.js";
import { toJson, enrichRow, httpError, paginate, requireCompanyAccess } from "../helpers.js";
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

    const row = workProductService.create(
      {
        id: issueId,
        companyId: issue.company_id,
        projectId: issue.project_id ?? null,
      },
      body ?? {},
    );
    if (!row) {
      return httpError(c, 500, "INTERNAL", "Failed to create work product");
    }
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

    const allowedFields = [
      "title",
      "url",
      "status",
      "reviewState",
      "isPrimary",
      "summary",
      "externalId",
      "healthStatus",
      "health",
      "metadata",
      "executionWorkspaceId",
      "runtimeServiceId",
      "type",
      "provider",
    ];
    const hasPatch = allowedFields.some((field) => Object.prototype.hasOwnProperty.call(body, field));
    if (!hasPatch) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }
    const row = workProductService.update(id, body ?? {});
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Work product not found");
    }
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

    workProductService.remove(id);
    return c.body(null, 204);
  });

  return app;
}
