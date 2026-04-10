/**
 * Company skills routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch, slugify, requireCompanyAccess } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function skillRoutes() {
  const app = new Hono<AppEnv>();

  // GET /companies/:companyId/skills — list company skills
  app.get(
    "/companies/:companyId/skills",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const db = getSqlite();
      const { limit, offset } = paginate(c);

      const rows = db
        .prepare(
          "SELECT * FROM company_skills WHERE company_id = ? ORDER BY name ASC LIMIT ? OFFSET ?"
        )
        .all(companyId, limit, offset);

      return c.json(rows.map((r) => toJson(enrichRow(r, "skill"))));
    }
  );

  // POST /companies/:companyId/skills — create skill
  app.post(
    "/companies/:companyId/skills",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const body = await c.req.json();
      const db = getSqlite();

      if (!body.name) {
        return httpError(c, 400, "VALIDATION", "name is required");
      }

      const key = body.key ?? slugify(body.name);
      const slug = body.slug ?? slugify(body.name);

      // Check for duplicate key
      const existingKey = db
        .prepare("SELECT id FROM company_skills WHERE company_id = ? AND key = ?")
        .get(companyId, key);
      if (existingKey) {
        return httpError(c, 409, "DUPLICATE", "A skill with this key already exists");
      }

      // Check for duplicate slug
      const existingSlug = db
        .prepare("SELECT id FROM company_skills WHERE company_id = ? AND slug = ?")
        .get(companyId, slug);
      if (existingSlug) {
        return httpError(c, 409, "DUPLICATE", "A skill with this slug already exists");
      }

      const id = randomUUID();
      const now = nowEpoch();

      db.prepare(
        `INSERT INTO company_skills (id, company_id, key, slug, name, description, markdown, source_type, source_locator, source_ref, trust_level, compatibility, file_inventory, metadata, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        companyId,
        key,
        slug,
        body.name,
        body.description ?? null,
        body.markdown ?? "",
        body.sourceType ?? "manual",
        body.sourceLocator ?? null,
        body.sourceRef ?? null,
        body.trustLevel ?? "markdown_only",
        body.compatibility ?? "unknown",
        body.fileInventory ? JSON.stringify(body.fileInventory) : null,
        body.metadata ? JSON.stringify(body.metadata) : null,
        now,
        now
      );

      const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(id);
      return c.json(toJson(enrichRow(row, "skill")), 201);
    }
  );

  // PATCH /skills/:id — update skill
  app.patch("/skills/:id", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM company_skills WHERE id = ?")
      .get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Skill not found");
    }
    const accessError = requireCompanyAccess(c, (existing as any).company_id);
    if (accessError) return accessError;

    const allowedFields: Record<string, string> = {
      name: "name",
      description: "description",
      markdown: "markdown",
      sourceType: "source_type",
      sourceLocator: "source_locator",
      sourceRef: "source_ref",
      trustLevel: "trust_level",
      compatibility: "compatibility",
    };
    const jsonFields: Record<string, string> = {
      fileInventory: "file_inventory",
      metadata: "metadata",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(body[camel]);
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

    db.prepare(`UPDATE company_skills SET ${sets.join(", ")} WHERE id = ?`).run(
      ...vals
    );

    const row = db.prepare("SELECT * FROM company_skills WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "skill")));
  });

  // DELETE /skills/:id — delete skill
  app.delete("/skills/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id, company_id FROM company_skills WHERE id = ?")
      .get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Skill not found");
    }
    const accessError = requireCompanyAccess(c, (existing as any).company_id);
    if (accessError) return accessError;

    // Top-level skill deletion previously skipped company authorization.
    db.prepare("DELETE FROM company_skills WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  return app;
}
