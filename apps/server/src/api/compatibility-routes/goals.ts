/**
 * Goal CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function goalRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list goals
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const status = c.req.query("status");
    const level = c.req.query("level");

    let query = "SELECT * FROM goals WHERE company_id = ?";
    const params: any[] = [companyId];

    if (status) {
      query += " AND status = ?";
      params.push(status);
    }
    if (level) {
      query += " AND level = ?";
      params.push(level);
    }

    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((r) => toJson(enrichRow(r, "goal"))));
  });

  // POST / — create goal
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.title) {
      return httpError(c, 400, "VALIDATION", "title is required");
    }

    // Validate parent exists if specified
    if (body.parentId) {
      const parent = db
        .prepare("SELECT id FROM goals WHERE id = ? AND company_id = ?")
        .get(body.parentId, companyId);
      if (!parent) {
        return httpError(c, 400, "VALIDATION", "Parent goal not found");
      }
    }

    // Validate owner agent exists if specified
    if (body.ownerAgentId) {
      const agent = db
        .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
        .get(body.ownerAgentId, companyId);
      if (!agent) {
        return httpError(c, 400, "VALIDATION", "Owner agent not found");
      }
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO goals (id, company_id, title, description, level, status, parent_id, owner_agent_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      companyId,
      body.title,
      body.description ?? null,
      body.level ?? "company",
      body.status ?? "planned",
      body.parentId ?? null,
      body.ownerAgentId ?? null,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM goals WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "goal")), 201);
  });

  // GET /:id — get goal
  app.get("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM goals WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Goal not found");
    }

    return c.json(toJson(enrichRow(row, "goal")));
  });

  // PATCH /:id — update goal
  app.patch("/:id", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM goals WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Goal not found");
    }

    const allowedFields: Record<string, string> = {
      title: "title",
      description: "description",
      level: "level",
      status: "status",
      parentId: "parent_id",
      ownerAgentId: "owner_agent_id",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(body[camel]);
      }
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE goals SET ${sets.join(", ")} WHERE id = ?`).run(...vals);

    const row = db.prepare("SELECT * FROM goals WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "goal")));
  });

  // DELETE /:id — delete goal
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM goals WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Goal not found");
    }

    db.prepare("UPDATE issues SET goal_id = NULL WHERE goal_id = ?").run(id);
    db.prepare("UPDATE routines SET goal_id = NULL WHERE goal_id = ?").run(id);
    db.prepare("DELETE FROM project_goals WHERE goal_id = ?").run(id);
    db.prepare("DELETE FROM goals WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  return app;
}
