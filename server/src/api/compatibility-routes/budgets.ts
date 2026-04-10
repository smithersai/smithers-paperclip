/**
 * Budget policy and incident routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, httpError, paginate, nowEpoch } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function budgetRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list budget policies
  app.get("/", (c) => {
    const companyId = c.req.param("companyId");
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const rows = db
      .prepare(
        "SELECT * FROM budget_policies WHERE company_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(companyId, limit, offset);

    return c.json({ data: rows.map((r) => toJson(r)) });
  });

  // POST / — create budget policy
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId");
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.scope || body.amount === undefined) {
      return httpError(c, 400, "VALIDATION", "scope and amount are required");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO budget_policies (id, company_id, scope, scope_id, metric, window, amount, warning_pct, hard_stop, notifications, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      companyId,
      body.scope,
      body.scopeId ?? null,
      body.metric ?? "billed_cents",
      body.window ?? "calendar_month_utc",
      body.amount,
      body.warningPct ?? 80,
      body.hardStop ? 1 : 0,
      body.notifications !== false ? 1 : 0,
      body.active !== false ? 1 : 0,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM budget_policies WHERE id = ?").get(id);
    return c.json({ data: toJson(row) }, 201);
  });

  // PATCH /:id — update budget policy
  app.patch("/:id", async (c) => {
    const companyId = c.req.param("companyId");
    const id = c.req.param("id");
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM budget_policies WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Budget policy not found");
    }

    const allowedFields: Record<string, string> = {
      scope: "scope",
      scopeId: "scope_id",
      metric: "metric",
      window: "window",
      amount: "amount",
      warningPct: "warning_pct",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(body[camel]);
      }
    }
    if ("hardStop" in body) {
      sets.push("hard_stop = ?");
      vals.push(body.hardStop ? 1 : 0);
    }
    if ("notifications" in body) {
      sets.push("notifications = ?");
      vals.push(body.notifications ? 1 : 0);
    }
    if ("active" in body) {
      sets.push("active = ?");
      vals.push(body.active ? 1 : 0);
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE budget_policies SET ${sets.join(", ")} WHERE id = ?`).run(
      ...vals
    );

    const row = db.prepare("SELECT * FROM budget_policies WHERE id = ?").get(id);
    return c.json({ data: toJson(row) });
  });

  // DELETE /:id — delete budget policy
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId");
    const id = c.req.param("id");
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM budget_policies WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Budget policy not found");
    }

    db.prepare("DELETE FROM budget_policies WHERE id = ?").run(id);
    return c.json({ data: { id, deleted: true } });
  });

  // GET /incidents — list budget incidents
  app.get("/incidents", (c) => {
    const companyId = c.req.param("companyId");
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const status = c.req.query("status");

    let query = "SELECT * FROM budget_incidents WHERE company_id = ?";
    const params: any[] = [companyId];

    if (status) {
      query += " AND status = ?";
      params.push(status);
    }

    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json({ data: rows.map((r) => toJson(r)) });
  });

  // POST /incidents/:id/resolve — resolve incident
  app.post("/incidents/:id/resolve", async (c) => {
    const companyId = c.req.param("companyId");
    const id = c.req.param("id");
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM budget_incidents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Budget incident not found");
    }
    if (existing.status === "resolved") {
      return httpError(c, 400, "INVALID_STATE", "Incident is already resolved");
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE budget_incidents SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?"
    ).run(now, now, id);

    const row = db.prepare("SELECT * FROM budget_incidents WHERE id = ?").get(id);
    return c.json({ data: toJson(row) });
  });

  return app;
}
