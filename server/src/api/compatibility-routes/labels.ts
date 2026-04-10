/**
 * Label CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, httpError, nowEpoch, requireCompanyAccess } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function labelRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list labels
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();

    const rows = db
      .prepare("SELECT * FROM labels WHERE company_id = ? ORDER BY name ASC")
      .all(companyId);

    return c.json(rows.map((r) => toJson(r)));
  });

  // POST / — create label
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.name) {
      return httpError(c, 400, "VALIDATION", "name is required");
    }

    // Check for duplicate
    const existing = db
      .prepare("SELECT id FROM labels WHERE company_id = ? AND name = ?")
      .get(companyId, body.name);
    if (existing) {
      return httpError(c, 409, "DUPLICATE", "A label with this name already exists");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      "INSERT INTO labels (id, company_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(id, companyId, body.name, body.color ?? null, now);

    const row = db.prepare("SELECT * FROM labels WHERE id = ?").get(id);
    return c.json(toJson(row), 201);
  });

  // DELETE /:id — delete label
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM labels WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Label not found");
    }

    // Delete label (issue_labels will cascade)
    db.prepare("DELETE FROM labels WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  return app;
}

/**
 * Top-level label routes for non-company-scoped operations.
 * Mounted at API root level.
 */
export function labelTopLevelRoutes() {
  const app = new Hono<AppEnv>();

  // DELETE /labels/:id — delete label (top-level)
  app.delete("/labels/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id, company_id FROM labels WHERE id = ?")
      .get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Label not found");
    }
    const accessError = requireCompanyAccess(c, (existing as any).company_id);
    if (accessError) return accessError;

    // Top-level label deletion previously deleted across companies by id only.
    db.prepare("DELETE FROM labels WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  return app;
}
