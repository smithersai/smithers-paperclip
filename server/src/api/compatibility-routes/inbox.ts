/**
 * Inbox routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function inboxRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — inbox items (issues with unread state)
  app.get("/", (c) => {
    const companyId = c.req.param("companyId");
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";
    const showArchived = c.req.query("archived") === "true";

    // Get issues assigned or relevant to the user, with read state
    // Exclude archived issues unless explicitly requested
    let query: string;
    let params: any[];

    if (showArchived) {
      query = `
        SELECT
          i.*,
          irs.read_at,
          ia.archived_at
        FROM issues i
        LEFT JOIN issue_read_states irs ON irs.issue_id = i.id AND irs.user_id = ?
        LEFT JOIN inbox_archives ia ON ia.issue_id = i.id AND ia.user_id = ?
        WHERE i.company_id = ?
          AND i.status NOT IN ('done', 'cancelled')
          AND ia.id IS NOT NULL
        ORDER BY i.updated_at DESC
        LIMIT ? OFFSET ?
      `;
      params = [userId, userId, companyId, limit, offset];
    } else {
      query = `
        SELECT
          i.*,
          irs.read_at,
          NULL as archived_at
        FROM issues i
        LEFT JOIN issue_read_states irs ON irs.issue_id = i.id AND irs.user_id = ?
        LEFT JOIN inbox_archives ia ON ia.issue_id = i.id AND ia.user_id = ?
        WHERE i.company_id = ?
          AND i.status NOT IN ('done', 'cancelled')
          AND ia.id IS NULL
        ORDER BY i.updated_at DESC
        LIMIT ? OFFSET ?
      `;
      params = [userId, userId, companyId, limit, offset];
    }

    const rows = db.prepare(query).all(...params);

    const items = rows.map((r: any) => {
      const issue = toJson(enrichRow(r));
      issue.isRead = r.read_at !== null && r.read_at >= r.updated_at;
      issue.readAt = r.read_at;
      issue.archivedAt = r.archived_at;
      return issue;
    });

    return c.json({ data: items });
  });

  // POST /:issueId/read — mark issue as read
  app.post("/:issueId/read", (c) => {
    const companyId = c.req.param("companyId");
    const issueId = c.req.param("issueId");
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const now = nowEpoch();

    // Upsert read state
    const existing = db
      .prepare("SELECT id FROM issue_read_states WHERE issue_id = ? AND user_id = ?")
      .get(issueId, userId) as { id: string } | undefined;

    if (existing) {
      db.prepare("UPDATE issue_read_states SET read_at = ? WHERE id = ?").run(
        now,
        existing.id
      );
    } else {
      db.prepare(
        "INSERT INTO issue_read_states (id, issue_id, user_id, read_at) VALUES (?, ?, ?, ?)"
      ).run(randomUUID(), issueId, userId, now);
    }

    return c.json({ data: { issueId, readAt: now } });
  });

  // POST /:issueId/archive — archive issue from inbox
  app.post("/:issueId/archive", (c) => {
    const companyId = c.req.param("companyId");
    const issueId = c.req.param("issueId");
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    // Check if already archived
    const existing = db
      .prepare("SELECT id FROM inbox_archives WHERE issue_id = ? AND user_id = ?")
      .get(issueId, userId);
    if (existing) {
      return c.json({ data: { issueId, archived: true } });
    }

    const now = nowEpoch();
    db.prepare(
      "INSERT INTO inbox_archives (id, issue_id, user_id, archived_at) VALUES (?, ?, ?, ?)"
    ).run(randomUUID(), issueId, userId, now);

    return c.json({ data: { issueId, archived: true, archivedAt: now } });
  });

  // POST /:issueId/unarchive — unarchive issue
  app.post("/:issueId/unarchive", (c) => {
    const companyId = c.req.param("companyId");
    const issueId = c.req.param("issueId");
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    db.prepare("DELETE FROM inbox_archives WHERE issue_id = ? AND user_id = ?").run(
      issueId,
      userId
    );

    return c.json({ data: { issueId, archived: false } });
  });

  return app;
}
