/**
 * Routine CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function routineRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list routines
  app.get("/", (c) => {
    const companyId = c.req.param("companyId");
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const status = c.req.query("status");

    let query = "SELECT * FROM routines WHERE company_id = ?";
    const params: any[] = [companyId];

    if (status) {
      query += " AND status = ?";
      params.push(status);
    }

    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json({ data: rows.map((r) => toJson(enrichRow(r))) });
  });

  // POST / — create routine
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId");
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (!body.title) {
      return httpError(c, 400, "VALIDATION", "title is required");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO routines (id, company_id, project_id, goal_id, parent_issue_id, title, description, assignee_id, priority, status, concurrency_policy, catch_up_policy, variables, created_by_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      companyId,
      body.projectId ?? null,
      body.goalId ?? null,
      body.parentIssueId ?? null,
      body.title,
      body.description ?? null,
      body.assigneeId ?? null,
      body.priority ?? "medium",
      body.status ?? "active",
      body.concurrencyPolicy ?? "coalesce_if_active",
      body.catchUpPolicy ?? "skip_missed",
      body.variables ? JSON.stringify(body.variables) : "[]",
      actor.id,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM routines WHERE id = ?").get(id);
    return c.json({ data: toJson(enrichRow(row)) }, 201);
  });

  // GET /:id — get routine detail with triggers and recent runs
  app.get("/:id", (c) => {
    const companyId = c.req.param("companyId");
    const id = c.req.param("id");
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    const triggers = db
      .prepare("SELECT * FROM routine_triggers WHERE routine_id = ? ORDER BY created_at ASC")
      .all(id);

    const recentRuns = db
      .prepare(
        "SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY created_at DESC LIMIT 10"
      )
      .all(id);

    const result = toJson(enrichRow(row));
    result.triggers = triggers.map((t) => toJson(enrichRow(t)));
    result.recentRuns = recentRuns.map((r) => toJson(enrichRow(r)));

    return c.json({ data: result });
  });

  // PATCH /:id — update routine
  app.patch("/:id", async (c) => {
    const companyId = c.req.param("companyId");
    const id = c.req.param("id");
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const existing = db
      .prepare("SELECT id FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    const allowedFields: Record<string, string> = {
      title: "title",
      description: "description",
      assigneeId: "assignee_id",
      priority: "priority",
      status: "status",
      concurrencyPolicy: "concurrency_policy",
      catchUpPolicy: "catch_up_policy",
      projectId: "project_id",
      goalId: "goal_id",
      parentIssueId: "parent_issue_id",
    };
    const jsonFields: Record<string, string> = {
      variables: "variables",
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

    sets.push("updated_by_id = ?");
    vals.push(actor.id);
    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE routines SET ${sets.join(", ")} WHERE id = ?`).run(...vals);

    const row = db.prepare("SELECT * FROM routines WHERE id = ?").get(id);
    return c.json({ data: toJson(enrichRow(row)) });
  });

  // DELETE /:id — delete routine
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId");
    const id = c.req.param("id");
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    db.prepare("DELETE FROM routines WHERE id = ?").run(id);
    return c.json({ data: { id, deleted: true } });
  });

  // POST /:id/triggers — add trigger
  app.post("/:id/triggers", async (c) => {
    const companyId = c.req.param("companyId");
    const routineId = c.req.param("id");
    const body = await c.req.json();
    const db = getSqlite();

    const routine = db
      .prepare("SELECT id FROM routines WHERE id = ? AND company_id = ?")
      .get(routineId, companyId);
    if (!routine) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }

    if (!body.type) {
      return httpError(c, 400, "VALIDATION", "type is required");
    }

    const id = randomUUID();
    const now = nowEpoch();
    const publicTriggerId = body.type === "webhook" ? randomUUID() : null;

    db.prepare(
      `INSERT INTO routine_triggers (id, routine_id, company_id, type, cron_expression, timezone, public_trigger_id, signing_mode, signing_secret, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      routineId,
      companyId,
      body.type,
      body.cronExpression ?? null,
      body.timezone ?? "UTC",
      publicTriggerId,
      body.signingMode ?? "none",
      body.signingSecret ?? null,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM routine_triggers WHERE id = ?").get(id);
    return c.json({ data: toJson(enrichRow(row)) }, 201);
  });

  // PATCH /:id/triggers/:tid — update trigger
  app.patch("/:id/triggers/:tid", async (c) => {
    const companyId = c.req.param("companyId");
    const routineId = c.req.param("id");
    const tid = c.req.param("tid");
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?"
      )
      .get(tid, routineId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Trigger not found");
    }

    const allowedFields: Record<string, string> = {
      cronExpression: "cron_expression",
      timezone: "timezone",
      signingMode: "signing_mode",
      signingSecret: "signing_secret",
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
    vals.push(tid);

    db.prepare(`UPDATE routine_triggers SET ${sets.join(", ")} WHERE id = ?`).run(
      ...vals
    );

    const row = db.prepare("SELECT * FROM routine_triggers WHERE id = ?").get(tid);
    return c.json({ data: toJson(enrichRow(row)) });
  });

  // DELETE /:id/triggers/:tid — delete trigger
  app.delete("/:id/triggers/:tid", (c) => {
    const companyId = c.req.param("companyId");
    const routineId = c.req.param("id");
    const tid = c.req.param("tid");
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?"
      )
      .get(tid, routineId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Trigger not found");
    }

    db.prepare("DELETE FROM routine_triggers WHERE id = ?").run(tid);
    return c.json({ data: { id: tid, deleted: true } });
  });

  // POST /:id/run — manual run
  app.post("/:id/run", async (c) => {
    const companyId = c.req.param("companyId");
    const routineId = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const routine = db
      .prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?")
      .get(routineId, companyId) as any;
    if (!routine) {
      return httpError(c, 404, "NOT_FOUND", "Routine not found");
    }
    if (routine.status !== "active") {
      return httpError(c, 400, "INVALID_STATE", "Routine must be active to run");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO routine_runs (id, routine_id, company_id, source, trigger_payload, status, created_at, updated_at)
       VALUES (?, ?, ?, 'manual', ?, 'pending', ?, ?)`
    ).run(
      id,
      routineId,
      companyId,
      body.payload ? JSON.stringify(body.payload) : "{}",
      now,
      now
    );

    // Update routine last_triggered_at
    db.prepare(
      "UPDATE routines SET last_triggered_at = ?, last_enqueued_at = ?, updated_at = ? WHERE id = ?"
    ).run(now, now, now, routineId);

    const row = db.prepare("SELECT * FROM routine_runs WHERE id = ?").get(id);
    return c.json({ data: toJson(enrichRow(row)) }, 201);
  });

  return app;
}
