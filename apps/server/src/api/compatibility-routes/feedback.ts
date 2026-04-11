/**
 * Feedback routes — votes, traces, and export bundles.
 */

import {
  DEFAULT_FEEDBACK_DATA_SHARING_TERMS_VERSION,
  FEEDBACK_TARGET_TYPES,
  FEEDBACK_VOTE_VALUES,
  type FeedbackTargetType,
  type FeedbackTraceBundle,
  type FeedbackTraceBundleFile,
  type FeedbackVoteValue,
} from "@paperclipai/shared";
import { Hono, type Context } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { redactSecretText, redactSensitiveFields } from "../../domain/services/redaction.js";
import {
  toJson,
  enrichRow,
  httpError,
  paginate,
  nowEpoch,
  requireCompanyAccess,
  parseJsonField,
  epochToIso,
} from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

const TRACE_SCHEMA_VERSION = "feedback-trace-v1";
const TRACE_BUNDLE_VERSION = "1";
const TRACE_PAYLOAD_VERSION = "1";
const FREEFORM_TEXT_KEY_PATTERN = /(body|excerpt|content|chunk|message|stdout|stderr|output|diff|transcript|text)/i;

export function feedbackRoutes() {
  const app = new Hono<AppEnv>();

  // GET /issues/:issueId/feedback-votes — list votes
  app.get("/issues/:issueId/feedback-votes", (c) => {
    const issueRef = c.req.param("issueId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const issue = resolveIssue(db, issueRef);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const rows = db
      .prepare(
        "SELECT * FROM feedback_votes WHERE issue_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT ? OFFSET ?",
      )
      .all(issue.id, limit, offset);

    return c.json(rows.map((row) => feedbackVote(row)));
  });

  // POST /issues/:issueId/feedback-votes — upsert vote and capture a trace snapshot
  app.post("/issues/:issueId/feedback-votes", async (c) => {
    const issueRef = c.req.param("issueId") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const actor = c.get("actor") as Actor | undefined;

    const issue = resolveIssue(db, issueRef);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;

    const targetTypeRaw = body.targetType;
    const targetIdRaw = body.targetId;
    const voteRaw = body.vote;
    const reasonRaw = body.reason;
    const allowSharing = body.allowSharing === true;

    if (!isFeedbackTargetType(targetTypeRaw)) {
      return httpError(c, 400, "VALIDATION", `targetType must be one of: ${FEEDBACK_TARGET_TYPES.join(", ")}`);
    }
    if (typeof targetIdRaw !== "string" || targetIdRaw.trim().length === 0) {
      return httpError(c, 400, "VALIDATION", "targetId is required");
    }
    if (!isFeedbackVoteValue(voteRaw)) {
      return httpError(c, 400, "VALIDATION", `vote must be one of: ${FEEDBACK_VOTE_VALUES.join(", ")}`);
    }
    if (reasonRaw !== undefined && (typeof reasonRaw !== "string" || reasonRaw.trim().length > 1000)) {
      return httpError(c, 400, "VALIDATION", "reason must be a string up to 1000 chars");
    }

    const targetType = targetTypeRaw;
    const targetId = targetIdRaw.trim();
    const vote = voteRaw;
    const reason = typeof reasonRaw === "string" ? reasonRaw.trim() || null : null;
    const authorUserId = actor?.id ?? "__local_board__";
    const company = db
      .prepare("SELECT id, feedback_sharing, terms_version FROM companies WHERE id = ?")
      .get(issue.company_id) as { id: string; feedback_sharing?: number | null; terms_version?: string | null } | undefined;
    if (!company) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    const sharingEnabled = Number(company.feedback_sharing ?? 0) === 1;
    const consentVersion = allowSharing
      ? (company.terms_version ?? DEFAULT_FEEDBACK_DATA_SHARING_TERMS_VERSION)
      : null;
    const sharedWithLabs = allowSharing && sharingEnabled;
    const now = nowEpoch();

    const existing = db.prepare(
      `SELECT id
       FROM feedback_votes
       WHERE issue_id = ? AND target_type = ? AND target_id = ? AND author_user_id = ?`,
    ).get(issue.id, targetType, targetId, authorUserId) as { id: string } | undefined;

    let voteId = existing?.id ?? randomUUID();
    if (existing) {
      db.prepare(
        `UPDATE feedback_votes
         SET vote = ?,
             reason = ?,
             comment_id = ?,
             user_id = ?,
             shared_with_labs = ?,
             shared_at = ?,
             consent_version = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(
        vote,
        reason,
        targetType === "issue_comment" ? targetId : null,
        authorUserId,
        sharedWithLabs ? 1 : 0,
        sharedWithLabs ? now : null,
        consentVersion,
        now,
        existing.id,
      );
    } else {
      db.prepare(
        `INSERT INTO feedback_votes
         (id, company_id, issue_id, target_type, target_id, comment_id, author_user_id, user_id, vote, reason,
          shared_with_labs, shared_at, consent_version, redaction_summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        voteId,
        issue.company_id,
        issue.id,
        targetType,
        targetId,
        targetType === "issue_comment" ? targetId : null,
        authorUserId,
        authorUserId,
        vote,
        reason,
        sharedWithLabs ? 1 : 0,
        sharedWithLabs ? now : null,
        consentVersion,
        null,
        now,
        now,
      );
    }

    const voteRow = db.prepare("SELECT * FROM feedback_votes WHERE id = ?").get(voteId);
    if (!voteRow) {
      return httpError(c, 500, "INTERNAL_ERROR", "Failed to persist feedback vote");
    }
    const normalizedVote = feedbackVote(voteRow);
    upsertTraceFromVote({
      db,
      issue,
      vote: normalizedVote,
      companySharingEnabled: sharingEnabled,
    });

    return c.json(normalizedVote, existing ? 200 : 201);
  });

  // GET /issues/:issueId/feedback-traces — list issue traces (board-only)
  app.get("/issues/:issueId/feedback-traces", (c) => {
    const issueRef = c.req.param("issueId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const issue = resolveIssue(db, issueRef);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    const accessError = requireCompanyAccess(c, issue.company_id);
    if (accessError) return accessError;
    const boardError = requireBoardActor(c);
    if (boardError) return boardError;

    const status = c.req.query("status");
    const targetType = c.req.query("targetType");
    let query = "SELECT * FROM feedback_traces WHERE issue_id = ?";
    const params: any[] = [issue.id];
    if (status) {
      query += " AND status = ?";
      params.push(status);
    }
    if (targetType) {
      query += " AND target_type = ?";
      params.push(targetType);
    }
    query += " ORDER BY updated_at DESC, created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((row) => feedbackTrace(row, issue)));
  });

  // GET /companies/:companyId/feedback/traces — list traces by company (board-only)
  app.get("/companies/:companyId/feedback/traces", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const boardError = requireBoardActor(c);
    if (boardError) return boardError;

    const status = c.req.query("status");
    let query = "SELECT * FROM feedback_traces WHERE company_id = ?";
    const params: any[] = [companyId];
    if (status) {
      query += " AND status = ?";
      params.push(status);
    }
    query += " ORDER BY updated_at DESC, created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((row) => feedbackTrace(row)));
  });

  // POST /companies/:companyId/feedback/export — build a redacted trace bundle export (board-only)
  app.post("/companies/:companyId/feedback/export", companyScopeMiddleware(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const boardError = requireBoardActor(c);
    if (boardError) return boardError;

    const company = db
      .prepare("SELECT id, feedback_sharing FROM companies WHERE id = ?")
      .get(companyId) as { id: string; feedback_sharing?: number | null } | undefined;
    if (!company) {
      return httpError(c, 404, "NOT_FOUND", "Company not found");
    }

    const includeLocalOnly = body.includeLocalOnly === true;
    const requestedIds = Array.isArray(body.traceIds)
      ? body.traceIds.filter((id: unknown): id is string => typeof id === "string" && id.length > 0)
      : [];
    const sharingEnabled = Number(company.feedback_sharing ?? 0) === 1;

    const traceRows = requestedIds.length > 0
      ? db
          .prepare(
            `SELECT *
             FROM feedback_traces
             WHERE company_id = ?
               AND id IN (${requestedIds.map(() => "?").join(",")})
             ORDER BY updated_at DESC, created_at DESC`,
          )
          .all(companyId, ...requestedIds)
      : db
          .prepare(
            `SELECT *
             FROM feedback_traces
             WHERE company_id = ?
               AND status IN (${includeLocalOnly ? "?, ?, ?" : "?, ?"})
             ORDER BY updated_at DESC, created_at DESC`,
          )
          .all(
            companyId,
            ...(includeLocalOnly ? ["pending", "failed", "local_only"] : ["pending", "failed"]),
          );

    const traces = traceRows.map((row) => feedbackTrace(row));
    const bundles = traces.map((trace) => buildTraceBundle(db, trace));
    const now = nowEpoch();
    const exportId = randomUUID();
    const summary = {
      traceCount: traces.length,
      sharedTraceCount: traces.filter((trace) => trace.status !== "local_only").length,
      captureSummary: {
        full: bundles.filter((bundle) => bundle.captureStatus === "full").length,
        partial: bundles.filter((bundle) => bundle.captureStatus === "partial").length,
        unavailable: bundles.filter((bundle) => bundle.captureStatus === "unavailable").length,
      },
      generatedAt: epochToIso(now),
      sharingEnabled,
      bundles,
    };

    db.prepare(
      `INSERT INTO feedback_exports
       (id, company_id, status, bundle_data, error, created_at, completed_at)
       VALUES (?, ?, 'completed', ?, NULL, ?, ?)`,
    ).run(exportId, companyId, JSON.stringify(summary), now, now);

    for (const trace of traces) {
      const nextStatus = trace.status === "pending" || trace.status === "failed"
        ? "sent"
        : trace.status;
      db.prepare(
        `UPDATE feedback_traces
         SET export_id = ?,
             exported_at = ?,
             updated_at = ?,
             status = ?,
             failure_reason = NULL
         WHERE id = ?`,
      ).run(exportId, now, now, nextStatus, trace.id);
    }

    const row = db.prepare("SELECT * FROM feedback_exports WHERE id = ?").get(exportId);
    return c.json(feedbackExport(row), 201);
  });

  // GET /companies/:companyId/feedback/exports — list export records
  app.get("/companies/:companyId/feedback/exports", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const boardError = requireBoardActor(c);
    if (boardError) return boardError;

    const rows = db
      .prepare(
        "SELECT * FROM feedback_exports WHERE company_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
      )
      .all(companyId, limit, offset);
    return c.json(rows.map((row) => feedbackExport(row)));
  });

  return app;
}

function isFeedbackTargetType(value: unknown): value is FeedbackTargetType {
  return typeof value === "string" && (FEEDBACK_TARGET_TYPES as readonly string[]).includes(value);
}

function isFeedbackVoteValue(value: unknown): value is FeedbackVoteValue {
  return typeof value === "string" && (FEEDBACK_VOTE_VALUES as readonly string[]).includes(value);
}

function resolveIssue(db: ReturnType<typeof getSqlite>, issueRef: string) {
  return db
    .prepare("SELECT id, company_id, project_id, identifier, title FROM issues WHERE id = ? OR identifier = ?")
    .get(issueRef, issueRef) as {
    id: string;
    company_id: string;
    project_id: string | null;
    identifier: string | null;
    title: string;
  } | undefined;
}

function requireBoardActor(c: Context<AppEnv>): Response | null {
  const actor = c.get("actor") as Actor | undefined;
  if (!actor || actor.type === "none") {
    return c.json({ error: { code: "UNAUTHORIZED", message: "Authentication required" } }, 401);
  }
  if (actor.type !== "board") {
    return c.json({ error: { code: "FORBIDDEN", message: "Board access required" } }, 403);
  }
  return null;
}

function toIsoOrNull(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return epochToIso(value);
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function buildRedactionSummary(payloadSnapshot: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!payloadSnapshot) return null;
  const redacted = redactSensitiveFields(payloadSnapshot) as Record<string, unknown>;
  const paths: string[] = [];

  const walk = (value: unknown, path: string) => {
    if (value === "[REDACTED]") {
      paths.push(path || "$");
      return;
    }
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index += 1) {
        walk(value[index], `${path}[${index}]`);
      }
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      walk(nested, path ? `${path}.${key}` : key);
    }
  };

  walk(redacted, "");
  return {
    redacted: paths.length > 0,
    fieldCount: paths.length,
    fields: paths.slice(0, 50),
  };
}

function sanitizeFeedbackContent(value: unknown, keyHint: string | null = null): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    if (!keyHint || !FREEFORM_TEXT_KEY_PATTERN.test(keyHint)) return value;
    return redactSecretText(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeFeedbackContent(entry, keyHint));
  }
  if (typeof value !== "object") return value;

  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    out[key] = sanitizeFeedbackContent(nested, key);
  }
  return out;
}

function loadTargetSnapshot(input: {
  db: ReturnType<typeof getSqlite>;
  issue: {
    id: string;
    identifier: string | null;
    title: string;
  };
  targetType: FeedbackTargetType;
  targetId: string;
}): {
  runId: string | null;
  payloadSnapshot: Record<string, unknown> | null;
  targetSummary: Record<string, unknown>;
} {
  const { db, issue, targetType, targetId } = input;
  if (targetType === "issue_comment") {
    const comment = db.prepare(
      "SELECT id, author_type, author_id, body, heartbeat_run_id, created_at FROM comments WHERE id = ? AND issue_id = ?",
    ).get(targetId, issue.id) as {
      id: string;
      author_type: string;
      author_id: string;
      body: string;
      heartbeat_run_id: string | null;
      created_at: number;
    } | undefined;

    if (!comment) {
      return {
        runId: null,
        payloadSnapshot: null,
        targetSummary: {
          label: "Issue comment",
          excerpt: null,
          authorAgentId: null,
          authorUserId: null,
          createdAt: null,
          documentKey: null,
          documentTitle: null,
          revisionNumber: null,
        },
      };
    }

    return {
      runId: comment.heartbeat_run_id ?? null,
      payloadSnapshot: {
        kind: "issue_comment",
        commentId: comment.id,
        issueId: issue.id,
        issueIdentifier: issue.identifier,
        issueTitle: issue.title,
        body: comment.body,
        authorType: comment.author_type,
        authorId: comment.author_id,
        createdAt: toIsoOrNull(comment.created_at),
      },
      targetSummary: {
        label: "Issue comment",
        excerpt: comment.body?.slice(0, 280) ?? null,
        authorAgentId: comment.author_type === "agent" ? comment.author_id : null,
        authorUserId: comment.author_type !== "agent" ? comment.author_id : null,
        createdAt: toIsoOrNull(comment.created_at),
        documentKey: null,
        documentTitle: null,
        revisionNumber: null,
      },
    };
  }

  const revision = db.prepare(
    `SELECT dr.id, dr.body, dr.changed_by, dr.created_at, d.key AS document_key
     FROM document_revisions dr
     INNER JOIN documents d ON d.id = dr.document_id
     WHERE dr.id = ? AND d.issue_id = ?`,
  ).get(targetId, issue.id) as {
    id: string;
    body: string;
    changed_by: string | null;
    created_at: number;
    document_key: string;
  } | undefined;

  if (!revision) {
    return {
      runId: null,
      payloadSnapshot: null,
      targetSummary: {
        label: "Issue document revision",
        excerpt: null,
        authorAgentId: null,
        authorUserId: null,
        createdAt: null,
        documentKey: null,
        documentTitle: null,
        revisionNumber: null,
      },
    };
  }

  return {
    runId: null,
    payloadSnapshot: {
      kind: "issue_document_revision",
      revisionId: revision.id,
      issueId: issue.id,
      issueIdentifier: issue.identifier,
      issueTitle: issue.title,
      documentKey: revision.document_key,
      body: revision.body,
      changedBy: revision.changed_by,
      createdAt: toIsoOrNull(revision.created_at),
    },
    targetSummary: {
      label: "Issue document revision",
      excerpt: revision.body?.slice(0, 280) ?? null,
      authorAgentId: null,
      authorUserId: revision.changed_by ?? null,
      createdAt: toIsoOrNull(revision.created_at),
      documentKey: revision.document_key,
      documentTitle: revision.document_key,
      revisionNumber: null,
    },
  };
}

function upsertTraceFromVote(input: {
  db: ReturnType<typeof getSqlite>;
  issue: {
    id: string;
    company_id: string;
    project_id: string | null;
    identifier: string | null;
    title: string;
  };
  vote: ReturnType<typeof feedbackVote>;
  companySharingEnabled: boolean;
}) {
  const { db, issue, vote, companySharingEnabled } = input;
  const now = nowEpoch();
  const { runId, payloadSnapshot, targetSummary } = loadTargetSnapshot({
    db,
    issue,
    targetType: vote.targetType,
    targetId: vote.targetId,
  });
  const sanitizedPayloadSnapshot = payloadSnapshot
    ? (sanitizeFeedbackContent(payloadSnapshot) as Record<string, unknown>)
    : null;
  const sanitizedTargetSummary = sanitizeFeedbackContent(targetSummary) as Record<string, unknown>;

  const redactedSnapshot = sanitizedPayloadSnapshot
    ? (redactSensitiveFields(sanitizedPayloadSnapshot) as Record<string, unknown>)
    : null;
  const redactionSummary = buildRedactionSummary(sanitizedPayloadSnapshot);
  const status = vote.sharedWithLabs && companySharingEnabled ? "pending" : "local_only";
  const destination = vote.sharedWithLabs && companySharingEnabled ? "paperclip_labs" : null;
  const payloadDigest = redactedSnapshot ? sha256Hex(JSON.stringify(redactedSnapshot)) : null;

  const existing = db.prepare(
    "SELECT id FROM feedback_traces WHERE feedback_vote_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1",
  ).get(vote.id) as { id: string } | undefined;

  const legacyData = {
    feedbackVoteId: vote.id,
    authorUserId: vote.authorUserId,
    targetType: vote.targetType,
    targetId: vote.targetId,
    vote: vote.vote,
    targetSummary: sanitizedTargetSummary,
    payloadSnapshot: redactedSnapshot,
    redactionSummary,
    schemaVersion: TRACE_SCHEMA_VERSION,
    bundleVersion: TRACE_BUNDLE_VERSION,
    payloadVersion: TRACE_PAYLOAD_VERSION,
  };

  if (existing) {
    db.prepare(
      `UPDATE feedback_traces
       SET run_id = ?,
           data = ?,
           redacted = ?,
           project_id = ?,
           issue_identifier = ?,
           issue_title = ?,
           author_user_id = ?,
           target_type = ?,
           target_id = ?,
           vote = ?,
           status = ?,
           destination = ?,
           export_id = NULL,
           consent_version = ?,
           schema_version = ?,
           bundle_version = ?,
           payload_version = ?,
           payload_digest = ?,
           payload_snapshot = ?,
           target_summary = ?,
           redaction_summary = ?,
           attempt_count = 0,
           last_attempted_at = NULL,
           exported_at = NULL,
           failure_reason = NULL,
           updated_at = ?
       WHERE id = ?`,
    ).run(
      runId,
      JSON.stringify(legacyData),
      redactionSummary?.redacted ? 1 : 0,
      issue.project_id,
      issue.identifier,
      issue.title,
      vote.authorUserId,
      vote.targetType,
      vote.targetId,
      vote.vote,
      status,
      destination,
      vote.consentVersion,
      TRACE_SCHEMA_VERSION,
      TRACE_BUNDLE_VERSION,
      TRACE_PAYLOAD_VERSION,
      payloadDigest,
      redactedSnapshot ? JSON.stringify(redactedSnapshot) : null,
      JSON.stringify(sanitizedTargetSummary),
      redactionSummary ? JSON.stringify(redactionSummary) : null,
      now,
      existing.id,
    );
    return;
  }

  const traceId = randomUUID();
  db.prepare(
    `INSERT INTO feedback_traces
     (id, company_id, feedback_vote_id, issue_id, run_id, data, redacted, project_id, issue_identifier, issue_title,
      author_user_id, target_type, target_id, vote, status, destination, export_id, consent_version, schema_version,
      bundle_version, payload_version, payload_digest, payload_snapshot, target_summary, redaction_summary, attempt_count,
      last_attempted_at, exported_at, failure_reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, ?, ?)`,
  ).run(
    traceId,
    issue.company_id,
    vote.id,
    issue.id,
    runId,
    JSON.stringify(legacyData),
    redactionSummary?.redacted ? 1 : 0,
    issue.project_id,
    issue.identifier,
    issue.title,
    vote.authorUserId,
    vote.targetType,
    vote.targetId,
    vote.vote,
    status,
    destination,
    vote.consentVersion,
    TRACE_SCHEMA_VERSION,
    TRACE_BUNDLE_VERSION,
    TRACE_PAYLOAD_VERSION,
    payloadDigest,
    redactedSnapshot ? JSON.stringify(redactedSnapshot) : null,
    JSON.stringify(sanitizedTargetSummary),
    redactionSummary ? JSON.stringify(redactionSummary) : null,
    now,
    now,
  );
}

function feedbackVote(row: any) {
  const json = toJson(enrichRow(row, "feedbackVote"));
  const redactionSummary = parseJsonField(json.redactionSummary);
  return {
    ...json,
    targetType: json.targetType ?? "issue_comment",
    targetId: json.targetId ?? json.commentId ?? "",
    authorUserId: json.authorUserId ?? json.userId ?? null,
    sharedWithLabs: !!json.sharedWithLabs,
    sharedAt: json.sharedAt ?? null,
    consentVersion: json.consentVersion ?? null,
    redactionSummary: redactionSummary ?? null,
    updatedAt: json.updatedAt ?? json.createdAt,
  };
}

function feedbackTrace(row: any, issue?: { id: string; project_id: string | null; identifier: string | null; title: string }) {
  const json = toJson(enrichRow(row, "feedbackTrace"));
  const data = parseJsonField(json.data) ?? {};
  const payloadSnapshot = parseJsonField(json.payloadSnapshot) ?? data.payloadSnapshot ?? null;
  const targetSummary = parseJsonField(json.targetSummary) ?? data.targetSummary ?? {};
  const redactionSummary = parseJsonField(json.redactionSummary) ?? data.redactionSummary ?? null;
  return {
    ...json,
    feedbackVoteId: json.feedbackVoteId ?? data.feedbackVoteId ?? "",
    issueId: issue?.id ?? json.issueId,
    projectId: issue?.project_id ?? json.projectId ?? null,
    issueIdentifier: issue?.identifier ?? json.issueIdentifier ?? null,
    issueTitle: issue?.title ?? json.issueTitle ?? "",
    authorUserId: json.authorUserId ?? data.authorUserId ?? "",
    targetType: json.targetType ?? data.targetType ?? "issue_comment",
    targetId: json.targetId ?? data.targetId ?? "",
    vote: json.vote ?? data.vote ?? "up",
    status: json.status ?? (json.redacted ? "local_only" : "pending"),
    destination: json.destination ?? data.destination ?? null,
    exportId: json.exportId ?? data.exportId ?? null,
    consentVersion: json.consentVersion ?? data.consentVersion ?? null,
    schemaVersion: json.schemaVersion ?? data.schemaVersion ?? TRACE_SCHEMA_VERSION,
    bundleVersion: json.bundleVersion ?? data.bundleVersion ?? TRACE_BUNDLE_VERSION,
    payloadVersion: json.payloadVersion ?? data.payloadVersion ?? TRACE_PAYLOAD_VERSION,
    payloadDigest: json.payloadDigest ?? data.payloadDigest ?? null,
    payloadSnapshot,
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
    redactionSummary,
    attemptCount: json.attemptCount ?? data.attemptCount ?? 0,
    lastAttemptedAt: json.lastAttemptedAt ?? data.lastAttemptedAt ?? null,
    exportedAt: json.exportedAt ?? data.exportedAt ?? null,
    failureReason: json.failureReason ?? data.failureReason ?? null,
    updatedAt: json.updatedAt ?? json.createdAt,
  };
}

function feedbackExport(row: any) {
  const json = toJson(enrichRow(row, "feedbackExport"));
  return {
    ...json,
    bundleData: parseJsonField(json.bundleData),
  };
}

function bundleFile(
  path: string,
  source: FeedbackTraceBundleFile["source"],
  content: unknown,
): FeedbackTraceBundleFile {
  const contents = typeof content === "string"
    ? (redactSecretText(content) ?? content)
    : JSON.stringify(
        sanitizeFeedbackContent(redactSensitiveFields(content)),
        null,
        2,
      );
  return {
    path,
    contentType: "application/json",
    encoding: "utf8",
    byteLength: Buffer.byteLength(contents, "utf8"),
    sha256: sha256Hex(contents),
    source,
    contents,
  };
}

function buildTraceBundle(
  db: ReturnType<typeof getSqlite>,
  trace: ReturnType<typeof feedbackTrace>,
): FeedbackTraceBundle {
  const files: FeedbackTraceBundleFile[] = [
    bundleFile(`traces/${trace.id}/trace.json`, "paperclip_run_events", trace),
  ];
  const notes: string[] = [];
  let captureStatus: FeedbackTraceBundle["captureStatus"] = "unavailable";

  const runId = (trace.payloadSnapshot as Record<string, unknown> | null)?.runId;
  const resolvedRunId = typeof runId === "string" && runId.length > 0
    ? runId
    : (typeof trace.runId === "string" && trace.runId.length > 0 ? trace.runId : null);

  let runRow: Record<string, unknown> | null = null;
  if (resolvedRunId) {
    const run = db
      .prepare("SELECT * FROM heartbeat_runs WHERE id = ? AND company_id = ?")
      .get(resolvedRunId, trace.companyId) as Record<string, unknown> | undefined;
    if (run) {
      runRow = toJson(enrichRow(run, "heartbeatRun"));
      files.push(bundleFile(`traces/${trace.id}/heartbeat-run.json`, "paperclip_run", runRow));

      const events = db
        .prepare("SELECT * FROM heartbeat_run_events WHERE run_id = ? ORDER BY seq ASC")
        .all(resolvedRunId) as Record<string, unknown>[];
      files.push(bundleFile(`traces/${trace.id}/heartbeat-run-events.json`, "paperclip_run_events", events.map((row) => toJson(enrichRow(row)))));

      const logs = db
        .prepare("SELECT * FROM run_logs WHERE run_id = ? ORDER BY created_at ASC")
        .all(resolvedRunId) as Record<string, unknown>[];
      files.push(bundleFile(`traces/${trace.id}/heartbeat-run-log.json`, "paperclip_run_log", logs.map((row) => toJson(enrichRow(row)))));
      captureStatus = "full";
    } else {
      notes.push("Referenced run was not found in heartbeat projections.");
      captureStatus = "partial";
    }
  } else {
    notes.push("Trace is not linked to a heartbeat run.");
    captureStatus = files.length > 0 ? "partial" : "unavailable";
  }

  const envelope = {
    traceId: trace.id,
    voteId: trace.feedbackVoteId,
    issueId: trace.issueId,
    issueIdentifier: trace.issueIdentifier,
    targetType: trace.targetType,
    targetId: trace.targetId,
    status: trace.status,
    destination: trace.destination,
    exportedAt: new Date().toISOString(),
  };
  const integrity = {
    payloadDigest: trace.payloadDigest,
    envelopeDigest: sha256Hex(JSON.stringify(envelope)),
    fileDigest: sha256Hex(files.map((file) => file.sha256).join("|")),
  };

  return {
    traceId: trace.id,
    exportId: trace.exportId ?? null,
    companyId: trace.companyId,
    issueId: trace.issueId,
    issueIdentifier: trace.issueIdentifier ?? null,
    adapterType: (runRow?.adapterType as string | undefined) ?? (runRow?.runtimeType as string | undefined) ?? null,
    captureStatus,
    notes,
    envelope,
    surface: {
      issueTitle: trace.issueTitle,
      targetSummary: trace.targetSummary,
      vote: trace.vote,
      reason: trace.reason ?? null,
    },
    paperclipRun: runRow,
    rawAdapterTrace: null,
    normalizedAdapterTrace: trace.payloadSnapshot ?? null,
    privacy: trace.redactionSummary ?? null,
    integrity,
    files,
  };
}
