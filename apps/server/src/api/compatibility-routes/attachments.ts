/**
 * Attachment CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID, createHash } from "node:crypto";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { ServerConfig } from "../../config.js";
import { getSqlite } from "../../domain/db/client.js";
import { assetService } from "../../domain/services/asset-service.js";
import { toJson, httpError, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function attachmentRoutes(config: Pick<ServerConfig, "instanceDir">) {
  const app = new Hono<AppEnv>();
  const assetsDir = resolve(process.cwd(), config.instanceDir, "assets");

  app.use("/*", companyScopeMiddleware());

  // GET / — list attachments for issue
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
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

    return c.json(rows.map((r) => toJson(r)));
  });

  // POST / — create attachment (multipart upload)
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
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
      const assetObjectId = randomUUID();
      const objectKey = `attachments/${companyId}/${issueId}/${assetObjectId}`;
      const contentPath = join(assetsDir, objectKey);
      const fileContentType = file.type || "application/octet-stream";
      const originalFilename = file.name || "unnamed";
      const hash = createHash("sha256").update(fileBuffer).digest("hex");
      mkdirSync(dirname(contentPath), { recursive: true });
      writeFileSync(contentPath, fileBuffer);

      const asset = assetService.create(
        companyId,
        {
          objectKey,
          contentType: fileContentType,
          byteSize: fileBuffer.length,
          hash,
          originalFilename,
          creatorType: actor.type,
          creatorId: actor.id ?? actor.agentId ?? undefined,
          contentPath,
        },
      );
      if (!asset) {
        return httpError(c, 500, "INTERNAL_ERROR", "Failed to create asset");
      }

      // Create attachment record
      const attachmentId = randomUUID();
      const commentId =
        (formData.get("commentId") as string | null) ??
        (formData.get("issueCommentId") as string | null);

      db.prepare(
        `INSERT INTO attachments (id, company_id, issue_id, comment_id, asset_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(attachmentId, companyId, issueId, commentId, asset.id, now);

      return c.json(
        {
            id: attachmentId,
            companyId,
            issueId,
            commentId,
            assetId: asset.id,
            contentType: fileContentType,
            byteSize: fileBuffer.length,
            originalFilename,
            createdAt: now,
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
    return c.json(toJson(row), 201);
  });

  // DELETE /:id — delete attachment
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id, asset_id FROM attachments WHERE id = ? AND issue_id = ? AND company_id = ?"
      )
      .get(id, issueId, companyId) as { id: string; asset_id: string | null } | undefined;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Attachment not found");
    }

    db.prepare("DELETE FROM attachments WHERE id = ?").run(id);
    if (existing.asset_id) {
      const remainingRefs = db
        .prepare("SELECT COUNT(*) as cnt FROM attachments WHERE asset_id = ?")
        .get(existing.asset_id) as { cnt: number };
      if ((remainingRefs?.cnt ?? 0) === 0) {
        const asset = db
          .prepare("SELECT content_path FROM assets WHERE id = ? AND company_id = ?")
          .get(existing.asset_id, companyId) as { content_path?: string | null } | undefined;
        assetService.delete(companyId, existing.asset_id);
        const path = asset?.content_path ?? null;
        if (path && existsSync(path)) {
          try {
            unlinkSync(path);
          } catch {
            // best-effort cleanup
          }
        }
      }
    }
    return c.body(null, 204);
  });

  return app;
}
