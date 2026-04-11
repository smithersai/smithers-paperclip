/**
 * Inbox routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch, requireCompanyAccess } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function inboxRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — inbox items (issues with unread state)
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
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
      const issue = toJson(enrichRow(r, "issue"));
      issue.isRead = r.read_at !== null && r.read_at >= r.updated_at;
      issue.readAt = r.read_at;
      issue.archivedAt = r.archived_at;
      return issue;
    });

    return c.json(items);
  });

  // POST /:issueId/read — mark issue as read
  app.post("/:issueId/read", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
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

    return c.json({ issueId, readAt: now });
  });

  // POST /:issueId/archive — archive issue from inbox
  app.post("/:issueId/archive", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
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
      return c.json({ issueId, archived: true });
    }

    const now = nowEpoch();
    db.prepare(
      "INSERT INTO inbox_archives (id, issue_id, user_id, archived_at) VALUES (?, ?, ?, ?)"
    ).run(randomUUID(), issueId, userId, now);

    return c.json({ issueId, archived: true, archivedAt: now });
  });

  // POST /:issueId/unarchive — unarchive issue
  app.post("/:issueId/unarchive", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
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

    return c.json({ issueId, archived: false });
  });

  // DELETE /:issueId/read — mark issue as unread
  app.delete("/:issueId/read", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    db.prepare("DELETE FROM issue_read_states WHERE issue_id = ? AND user_id = ?").run(
      issueId,
      userId
    );

    return c.body(null, 204);
  });

  return app;
}

/**
 * Sidebar badge counts and top-level inbox actions.
 * These routes are mounted at the API root level.
 */
export function inboxActionRoutes() {
  const app = new Hono<AppEnv>();

  // GET /companies/:companyId/sidebar-badges — sidebar badge counts
  app.get("/companies/:companyId/sidebar-badges", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    // Count unread inbox items
    const unreadCount = (
      db
        .prepare(
          `SELECT COUNT(*) as cnt FROM issues i
           LEFT JOIN issue_read_states irs ON irs.issue_id = i.id AND irs.user_id = ?
           LEFT JOIN inbox_archives ia ON ia.issue_id = i.id AND ia.user_id = ?
           WHERE i.company_id = ?
             AND i.status NOT IN ('done', 'cancelled')
             AND ia.id IS NULL
             AND (irs.read_at IS NULL OR irs.read_at < i.updated_at)`
        )
        .get(userId, userId, companyId) as { cnt: number }
    ).cnt;

    // Count pending approvals
    const pendingApprovals = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM approvals WHERE company_id = ? AND status = 'pending'"
        )
        .get(companyId) as { cnt: number }
    ).cnt;

    // Count failed runs and current live runs for runtime badges.
    const failedRuns = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM heartbeat_runs WHERE company_id = ? AND status = 'failed'"
        )
        .get(companyId) as { cnt: number }
    ).cnt;
    const activeRuns = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM heartbeat_runs WHERE company_id = ? AND status IN ('queued', 'running')"
        )
        .get(companyId) as { cnt: number }
    ).cnt;

    // Count open issues
    const openIssues = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM issues WHERE company_id = ? AND status NOT IN ('done', 'cancelled')"
        )
        .get(companyId) as { cnt: number }
    ).cnt;
    const joinRequests = (
      db
        .prepare(
          "SELECT COUNT(*) as cnt FROM join_requests WHERE company_id = ? AND status IN ('pending', 'pending_approval')"
        )
        .get(companyId) as { cnt: number }
    ).cnt;

    return c.json({
        inbox: unreadCount,
        approvals: pendingApprovals,
        failedRuns,
        joinRequests,
        activeRuns,
        openIssues,
      });
  });

  // POST /issues/:issueId/read — mark issue read (top-level)
  app.post("/issues/:issueId/read", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    const issue = db.prepare("SELECT id, company_id FROM issues WHERE id = ?").get(issueId) as {
      id: string;
      company_id: string;
    } | undefined;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const now = nowEpoch();
    const existing = db
      .prepare("SELECT id FROM issue_read_states WHERE issue_id = ? AND user_id = ?")
      .get(issueId, userId) as { id: string } | undefined;

    if (existing) {
      db.prepare("UPDATE issue_read_states SET read_at = ? WHERE id = ?").run(now, existing.id);
    } else {
      db.prepare(
        "INSERT INTO issue_read_states (id, issue_id, user_id, read_at) VALUES (?, ?, ?, ?)"
      ).run(randomUUID(), issueId, userId, now);
    }

    return c.json({ issueId, readAt: now });
  });

  // DELETE /issues/:issueId/read — mark issue unread (top-level)
  app.delete("/issues/:issueId/read", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    const issue = db.prepare("SELECT id, company_id FROM issues WHERE id = ?").get(issueId) as {
      id: string;
      company_id: string;
    } | undefined;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    db.prepare("DELETE FROM issue_read_states WHERE issue_id = ? AND user_id = ?").run(
      issueId,
      userId
    );

    return c.body(null, 204);
  });

  // POST /issues/:issueId/inbox-archive — archive
  app.post("/issues/:issueId/inbox-archive", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    const issue = db.prepare("SELECT id, company_id FROM issues WHERE id = ?").get(issueId) as {
      id: string;
      company_id: string;
    } | undefined;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const existing = db
      .prepare("SELECT id FROM inbox_archives WHERE issue_id = ? AND user_id = ?")
      .get(issueId, userId);
    if (existing) {
      return c.json({ issueId, archived: true });
    }

    const now = nowEpoch();
    db.prepare(
      "INSERT INTO inbox_archives (id, issue_id, user_id, archived_at) VALUES (?, ?, ?, ?)"
    ).run(randomUUID(), issueId, userId, now);

    return c.json({ issueId, archived: true, archivedAt: now });
  });

  // DELETE /issues/:issueId/inbox-archive — unarchive
  app.delete("/issues/:issueId/inbox-archive", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const userId = actor.id ?? "__local_board__";

    const issue = db.prepare("SELECT id, company_id FROM issues WHERE id = ?").get(issueId) as {
      id: string;
      company_id: string;
    } | undefined;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    db.prepare("DELETE FROM inbox_archives WHERE issue_id = ? AND user_id = ?").run(
      issueId,
      userId
    );

    return c.body(null, 204);
  });

  return app;
}
