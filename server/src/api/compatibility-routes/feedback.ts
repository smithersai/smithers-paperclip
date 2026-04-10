/**
 * Feedback routes — votes and traces.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch, requireCompanyAccess, parseJsonField } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";

export function feedbackRoutes() {
  const app = new Hono<AppEnv>();

  // GET /issues/:issueId/feedback-votes — list votes
  app.get("/issues/:issueId/feedback-votes", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const issue = resolveIssue(db, issueId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const rows = db
      .prepare(
        "SELECT * FROM feedback_votes WHERE issue_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(issue.id, limit, offset);

    return c.json(rows.map((r) => feedbackVote(r)));
  });

  // POST /issues/:issueId/feedback-votes — create vote
  app.post("/issues/:issueId/feedback-votes", async (c) => {
    const issueId = c.req.param("issueId") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const issue = resolveIssue(db, issueId);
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
      `INSERT INTO feedback_votes (id, company_id, issue_id, comment_id, user_id, vote, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      issue.company_id,
      issue.id,
      body.targetId,
      actor.id ?? "__local_board__",
      body.vote,
      body.reason ?? null,
      now
    );

    const row = db.prepare("SELECT * FROM feedback_votes WHERE id = ?").get(id);
    return c.json(feedbackVote(row), 201);
  });

  // GET /issues/:issueId/feedback-traces — list traces
  app.get("/issues/:issueId/feedback-traces", (c) => {
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const issue = resolveIssue(db, issueId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const rows = db
      .prepare(
        "SELECT * FROM feedback_traces WHERE issue_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(issue.id, limit, offset);

    return c.json(rows.map((r) => feedbackTrace(r, issue)));
  });

  return app;
}

function resolveIssue(db: ReturnType<typeof getSqlite>, issueId: string) {
  return db
    .prepare("SELECT id, company_id, project_id, identifier, title FROM issues WHERE id = ? OR identifier = ?")
    .get(issueId, issueId) as any;
}

function feedbackVote(row: any) {
  const json = toJson(enrichRow(row, "feedbackVote"));
  return {
    ...json,
    targetType: json.targetType ?? "issue_comment",
    targetId: json.targetId ?? json.commentId ?? "",
    authorUserId: json.authorUserId ?? json.userId ?? null,
    sharedWithLabs: !!json.sharedWithLabs,
    sharedAt: json.sharedAt ?? null,
    consentVersion: json.consentVersion ?? null,
    redactionSummary: json.redactionSummary ?? null,
    updatedAt: json.updatedAt ?? json.createdAt,
  };
}

function feedbackTrace(row: any, issue: any) {
  const json = toJson(enrichRow(row, "feedbackTrace"));
  const data = parseJsonField(json.data) ?? {};
  const targetSummary = data.targetSummary && typeof data.targetSummary === "object"
    ? data.targetSummary
    : {};
  return {
    ...json,
    feedbackVoteId: json.feedbackVoteId ?? data.feedbackVoteId ?? "",
    issueId: issue.id,
    projectId: issue.project_id ?? null,
    issueIdentifier: issue.identifier ?? null,
    issueTitle: issue.title ?? "",
    authorUserId: json.authorUserId ?? data.authorUserId ?? "",
    targetType: json.targetType ?? data.targetType ?? "issue_comment",
    targetId: json.targetId ?? data.targetId ?? "",
    vote: json.vote ?? data.vote ?? "up",
    status: json.status ?? (json.redacted ? "local_only" : "pending"),
    destination: json.destination ?? data.destination ?? null,
    exportId: json.exportId ?? data.exportId ?? null,
    consentVersion: json.consentVersion ?? data.consentVersion ?? null,
    schemaVersion: json.schemaVersion ?? data.schemaVersion ?? "feedback-trace-v1",
    bundleVersion: json.bundleVersion ?? data.bundleVersion ?? "1",
    payloadVersion: json.payloadVersion ?? data.payloadVersion ?? "1",
    payloadDigest: json.payloadDigest ?? data.payloadDigest ?? null,
    payloadSnapshot: json.payloadSnapshot ?? data.payloadSnapshot ?? null,
    targetSummary: {
      label: targetSummary.label ?? "Feedback target",
      excerpt: targetSummary.excerpt ?? null,
      authorAgentId: targetSummary.authorAgentId ?? null,
      authorUserId: targetSummary.authorUserId ?? null,
      createdAt: targetSummary.createdAt ?? null,
      documentKey: targetSummary.documentKey ?? null,
      documentTitle: targetSummary.documentTitle ?? null,
      revisionNumber: targetSummary.revisionNumber ?? null,
    },
    redactionSummary: json.redactionSummary ?? data.redactionSummary ?? null,
    attemptCount: json.attemptCount ?? data.attemptCount ?? 0,
    lastAttemptedAt: json.lastAttemptedAt ?? data.lastAttemptedAt ?? null,
    exportedAt: json.exportedAt ?? data.exportedAt ?? null,
    failureReason: json.failureReason ?? data.failureReason ?? null,
    updatedAt: json.updatedAt ?? json.createdAt,
  };
}
