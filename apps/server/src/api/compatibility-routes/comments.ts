/**
 * Comment CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import { publishActivityLogged } from "../../events/live-events.js";

export function commentRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list comments for issue
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    // Verify issue exists and belongs to company
    const issue = db
      .prepare("SELECT id, identifier, title, status, priority, agent_assignee_id, human_assignee_id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const rows = db
      .prepare(
        "SELECT * FROM comments WHERE issue_id = ? AND company_id = ? ORDER BY created_at ASC LIMIT ? OFFSET ?"
      )
      .all(issueId, companyId, limit, offset);

    return c.json(rows.map((r) => toJson(enrichRow(r, "comment"))));
  });

  // POST / — create comment
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (!body.body) {
      return httpError(c, 400, "VALIDATION", "body is required");
    }

    // Verify issue exists
    const issue = db
      .prepare("SELECT id, identifier, title, status, priority, agent_assignee_id, human_assignee_id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    // Parse @mentions from the body text
    const mentionedAgents: string[] = [];
    const mentionedProjects: string[] = [];

    // Match @agent-name patterns
    const agentMentions = body.body.match(/@([a-zA-Z0-9_-]+)/g);
    if (agentMentions) {
      for (const mention of agentMentions) {
        const name = mention.slice(1);
        const agent = db
          .prepare(
            "SELECT id FROM agents WHERE (url_key = ? OR name = ?) AND company_id = ?"
          )
          .get(name, name, companyId) as { id: string } | undefined;
        if (agent) {
          mentionedAgents.push(agent.id);
        }
      }
    }

    // Match #project-name patterns
    const projectMentions = body.body.match(/#([a-zA-Z0-9_-]+)/g);
    if (projectMentions) {
      for (const mention of projectMentions) {
        const name = mention.slice(1);
        const project = db
          .prepare(
            "SELECT id FROM projects WHERE (url_key = ? OR name = ?) AND company_id = ?"
          )
          .get(name, name, companyId) as { id: string } | undefined;
        if (project) {
          mentionedProjects.push(project.id);
        }
      }
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO comments (id, company_id, issue_id, author_type, author_id, body, heartbeat_run_id, mentioned_agents, mentioned_projects, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      companyId,
      issueId,
      actor.type,
      actor.id ?? "anonymous",
      body.body,
      body.heartbeatRunId ?? null,
      JSON.stringify(mentionedAgents),
      JSON.stringify(mentionedProjects),
      now,
      now
    );

    // Update issue updated_at to reflect activity
    db.prepare("UPDATE issues SET updated_at = ? WHERE id = ?").run(now, issueId);

    // Log activity
    db.prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, 'commented', 'issue', ?, ?, ?)`
    ).run(
      randomUUID(),
      companyId,
      actor.type,
      actor.id,
      issueId,
      JSON.stringify({ commentId: id }),
      now
    );

    publishIssueCommentActivity(companyId, actor, issue, id, body.body, body.heartbeatRunId ?? null);

    const row = db.prepare("SELECT * FROM comments WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "comment")), 201);
  });

  // PATCH /:id — update comment
  app.patch("/:id", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT * FROM comments WHERE id = ? AND issue_id = ? AND company_id = ?"
      )
      .get(id, issueId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Comment not found");
    }

    if (!body.body) {
      return httpError(c, 400, "VALIDATION", "body is required");
    }

    const now = nowEpoch();
    db.prepare("UPDATE comments SET body = ?, updated_at = ? WHERE id = ?").run(
      body.body,
      now,
      id
    );

    const row = db.prepare("SELECT * FROM comments WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "comment")));
  });

  // DELETE /:id — delete comment
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM comments WHERE id = ? AND issue_id = ? AND company_id = ?"
      )
      .get(id, issueId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Comment not found");
    }

    db.prepare("DELETE FROM comments WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  return app;
}

function publishIssueCommentActivity(
  companyId: string | undefined,
  actor: Actor | undefined,
  issue: any,
  commentId: string,
  body: string,
  heartbeatRunId: string | null,
) {
  publishActivityLogged(companyId, {
    actorType: actor?.type ?? "system",
    actorId: actor?.id ?? null,
    action: "issue.comment_added",
    entityType: "issue",
    entityId: issue.id,
    runId: heartbeatRunId,
    details: {
      commentId,
      heartbeatRunId,
      identifier: issue.identifier ?? null,
      issueIdentifier: issue.identifier ?? null,
      title: issue.title ?? null,
      issueTitle: issue.title ?? null,
      status: issue.status ?? null,
      priority: issue.priority ?? null,
      assigneeAgentId: issue.agent_assignee_id ?? null,
      assigneeUserId: issue.human_assignee_id ?? null,
      bodySnippet: body.replace(/\s+/g, " ").slice(0, 180),
    },
  });
}
