/**
 * Feedback routes — votes and traces.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch, requireCompanyAccess } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";

export function feedbackRoutes() {
  const app = new Hono<AppEnv>();

  // GET /issues/:issueId/feedback-votes — list votes
  app.get("/issues/:issueId/feedback-votes", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const issue = db
      .prepare("SELECT id, company_id FROM issues WHERE id = ?")
      .get(issueId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const rows = db
      .prepare(
        "SELECT * FROM feedback_votes WHERE issue_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(issueId, limit, offset);

    return c.json(rows.map((r) => toJson(enrichRow(r, "feedbackVote"))));
  });

  // POST /issues/:issueId/feedback-votes — create vote
  app.post("/issues/:issueId/feedback-votes", async (c) => {
    const issueId = c.req.param("issueId") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const issue = db
      .prepare("SELECT id, company_id FROM issues WHERE id = ?")
      .get(issueId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    // Top-level feedback aliases previously accepted any issue id without scoping.
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    if (!body.vote || !["up", "down"].includes(body.vote)) {
      return httpError(c, 400, "VALIDATION", "vote must be 'up' or 'down'");
    }
    if (!body.targetType) {
      return httpError(c, 400, "VALIDATION", "targetType is required");
    }
    if (!body.targetId) {
      return httpError(c, 400, "VALIDATION", "targetId is required");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO feedback_votes (id, company_id, issue_id, target_type, target_id, author_user_id, vote, reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      issue.company_id,
      issueId,
      body.targetType,
      body.targetId,
      actor.id ?? "__local_board__",
      body.vote,
      body.reason ?? null,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM feedback_votes WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "feedbackVote")), 201);
  });

  // GET /issues/:issueId/feedback-traces — list traces
  app.get("/issues/:issueId/feedback-traces", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const issue = db
      .prepare("SELECT id, company_id FROM issues WHERE id = ?")
      .get(issueId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const rows = db
      .prepare(
        "SELECT * FROM feedback_traces WHERE issue_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(issueId, limit, offset);

    return c.json(rows.map((r) => toJson(enrichRow(r, "feedbackVote"))));
  });

  return app;
}
