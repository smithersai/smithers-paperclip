/**
 * Attachment CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, httpError, paginate, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function attachmentRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list attachments for issue
  app.get("/", (c) => {
    const companyId = c.req.param("companyId");
    const issueId = c.req.param("issueId");
    const db = getSqlite();

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const rows = db
      .prepare(
        "SELECT a.*, ast.content_type, ast.byte_size, ast.original_filename FROM attachments a LEFT JOIN assets ast ON a.asset_id = ast.id WHERE a.issue_id = ? AND a.company_id = ? ORDER BY a.created_at DESC"
      )
      .all(issueId, companyId);

    return c.json({ data: rows.map((r) => toJson(r)) });
  });

  // POST / — create attachment (multipart upload)
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId");
    const issueId = c.req.param("issueId");
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const contentType = c.req.header("content-type") ?? "";
    const now = nowEpoch();

    // Handle multipart form data
    if (contentType.includes("multipart/form-data")) {
      const formData = await c.req.formData();
      const file = formData.get("file") as File | null;

      if (!file) {
        return httpError(c, 400, "VALIDATION", "file is required");
      }

      const fileBuffer = Buffer.from(await file.arrayBuffer());

      // Create asset record
      const assetId = randomUUID();
      const objectKey = `attachments/${companyId}/${issueId}/${assetId}`;

      db.prepare(
        `INSERT INTO assets (id, company_id, provider, object_key, content_type, byte_size, original_filename, creator_type, creator_id, created_at)
         VALUES (?, ?, 'local', ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        assetId,
        companyId,
        objectKey,
        file.type || "application/octet-stream",
        fileBuffer.length,
        file.name || "unnamed",
        actor.type,
        actor.id,
        now
      );

      // Create attachment record
      const attachmentId = randomUUID();
      const commentId = formData.get("commentId") as string | null;

      db.prepare(
        `INSERT INTO attachments (id, company_id, issue_id, comment_id, asset_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(attachmentId, companyId, issueId, commentId, assetId, now);

      return c.json(
        {
          data: {
            id: attachmentId,
            companyId,
            issueId,
            commentId,
            assetId,
            contentType: file.type || "application/octet-stream",
            byteSize: fileBuffer.length,
            originalFilename: file.name || "unnamed",
            createdAt: now,
          },
        },
        201
      );
    }

    // JSON body fallback: reference an existing asset
    const body = await c.req.json();
    if (!body.assetId) {
      return httpError(c, 400, "VALIDATION", "assetId is required (or upload a file)");
    }

    const asset = db
      .prepare("SELECT id FROM assets WHERE id = ? AND company_id = ?")
      .get(body.assetId, companyId);
    if (!asset) {
      return httpError(c, 404, "NOT_FOUND", "Asset not found");
    }

    const attachmentId = randomUUID();
    db.prepare(
      `INSERT INTO attachments (id, company_id, issue_id, comment_id, asset_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(attachmentId, companyId, issueId, body.commentId ?? null, body.assetId, now);

    const row = db
      .prepare(
        "SELECT a.*, ast.content_type, ast.byte_size, ast.original_filename FROM attachments a LEFT JOIN assets ast ON a.asset_id = ast.id WHERE a.id = ?"
      )
      .get(attachmentId);
    return c.json({ data: toJson(row) }, 201);
  });

  // DELETE /:id — delete attachment
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId");
    const issueId = c.req.param("issueId");
    const id = c.req.param("id");
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM attachments WHERE id = ? AND issue_id = ? AND company_id = ?"
      )
      .get(id, issueId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Attachment not found");
    }

    db.prepare("DELETE FROM attachments WHERE id = ?").run(id);
    return c.json({ data: { id, deleted: true } });
  });

  return app;
}
