/**
 * Approval CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import { requireBoard, type Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function approvalRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list approvals
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const status = c.req.query("status");

    let query = "SELECT * FROM approvals WHERE company_id = ?";
    const params: any[] = [companyId];

    if (status) {
      query += " AND status = ?";
      params.push(status);
    }

    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((r) => toJson(enrichRow(r, "approval"))));
  });

  // POST / — create approval
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (!body.title || !body.type) {
      return httpError(c, 400, "VALIDATION", "title and type are required");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO approvals (id, company_id, type, title, description, payload, requester_id, requester_type, status, linked_issue_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    ).run(
      id,
      companyId,
      body.type,
      body.title,
      body.description ?? null,
      body.payload ? JSON.stringify(body.payload) : "{}",
      actor.id ?? "system",
      actor.type,
      body.linkedIssueId ?? null,
      now,
      now
    );

    // Log activity
    db.prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, created_at)
       VALUES (?, ?, ?, ?, 'created', 'approval', ?, ?)`
    ).run(randomUUID(), companyId, actor.type, actor.id, id, now);

    const row = db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "approval")), 201);
  });

  // GET /:id — get approval detail
  app.get("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Approval not found");
    }

    return c.json(toJson(enrichRow(row, "approval")));
  });

  // POST /:id/approve
  app.post("/:id/approve", requireBoard(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const existing = db
      .prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Approval not found");
    }
    if (existing.status !== "pending" && existing.status !== "revision_requested") {
      return httpError(c, 400, "INVALID_STATE", `Cannot approve when status is '${existing.status}'`);
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE approvals SET status = 'approved', decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ?"
    ).run(body.note ?? null, actor.id, now, now, id);

    const row = db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "approval")));
  });

  // POST /:id/reject
  app.post("/:id/reject", requireBoard(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const existing = db
      .prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Approval not found");
    }
    if (existing.status !== "pending" && existing.status !== "revision_requested") {
      return httpError(c, 400, "INVALID_STATE", `Cannot reject when status is '${existing.status}'`);
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE approvals SET status = 'rejected', decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ?"
    ).run(body.note ?? null, actor.id, now, now, id);

    const row = db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "approval")));
  });

  // POST /:id/request-revision
  app.post("/:id/request-revision", requireBoard(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const existing = db
      .prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Approval not found");
    }
    if (existing.status !== "pending") {
      return httpError(c, 400, "INVALID_STATE", `Cannot request revision when status is '${existing.status}'`);
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE approvals SET status = 'revision_requested', decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ?"
    ).run(body.note ?? null, actor.id, now, now, id);

    const row = db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "approval")));
  });

  // POST /:id/resubmit
  app.post("/:id/resubmit", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Approval not found");
    }
    if (existing.status !== "revision_requested" && existing.status !== "rejected") {
      return httpError(c, 400, "INVALID_STATE", `Cannot resubmit when status is '${existing.status}'`);
    }

    const now = nowEpoch();
    const updates: string[] = ["status = 'pending'", "decision_note = NULL", "decision_user_id = NULL", "decision_at = NULL", "updated_at = ?"];
    const vals: any[] = [now];

    if (body.payload) {
      updates.push("payload = ?");
      vals.push(JSON.stringify(body.payload));
    }
    if (body.description) {
      updates.push("description = ?");
      vals.push(body.description);
    }

    vals.push(id);
    db.prepare(`UPDATE approvals SET ${updates.join(", ")} WHERE id = ?`).run(...vals);

    const row = db.prepare("SELECT * FROM approvals WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "approval")));
  });

  // GET /:id/comments — list approval comments
  app.get("/:id/comments", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const approval = db
      .prepare("SELECT id FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!approval) {
      return httpError(c, 404, "NOT_FOUND", "Approval not found");
    }

    const rows = db
      .prepare(
        "SELECT * FROM approval_comments WHERE approval_id = ? ORDER BY created_at ASC LIMIT ? OFFSET ?"
      )
      .all(id, limit, offset);

    return c.json(rows.map((r) => toJson(r)));
  });

  // POST /:id/comments — add approval comment
  app.post("/:id/comments", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const approvalId = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (!body.body) {
      return httpError(c, 400, "VALIDATION", "body is required");
    }

    const approval = db
      .prepare("SELECT id FROM approvals WHERE id = ? AND company_id = ?")
      .get(approvalId, companyId);
    if (!approval) {
      return httpError(c, 404, "NOT_FOUND", "Approval not found");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO approval_comments (id, approval_id, company_id, author_type, author_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, approvalId, companyId, actor.type, actor.id ?? "anonymous", body.body, now);

    const row = db.prepare("SELECT * FROM approval_comments WHERE id = ?").get(id);
    return c.json(toJson(row), 201);
  });

  return app;
}
