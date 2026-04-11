/**
 * Asset upload and serving routes.
 */

import { Hono } from "hono";
import { randomUUID, createHash } from "node:crypto";
import { writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ServerConfig } from "../../config.js";
import { getSqlite } from "../../domain/db/client.js";
import { assetService } from "../../domain/services/asset-service.js";
import { toJson, httpError, nowEpoch, requireCompanyAccess } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function assetRoutes(config: Pick<ServerConfig, "instanceDir">) {
  const app = new Hono<AppEnv>();
  const assetsDir = resolve(process.cwd(), config.instanceDir, "assets");

  // POST /companies/:companyId/assets/images — upload image (handle FormData)
  app.post(
    "/companies/:companyId/assets/images",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const actor = c.get("actor") as Actor;

      const formData = await c.req.formData();
      const file = formData.get("file") as File | null;
      if (!file) {
        return httpError(c, 400, "VALIDATION", "file is required");
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      const contentType = file.type || "application/octet-stream";
      const originalFilename = file.name || "upload";

      const id = randomUUID();
      const objectKey = `images/${companyId}/${id}`;
      const contentPath = join(assetsDir, objectKey);

      // Write file to disk
      mkdirSync(join(assetsDir, "images", companyId), { recursive: true });
      writeFileSync(contentPath, buffer);

      const row = assetService.create(
        companyId,
        {
          objectKey,
          contentType,
          byteSize: buffer.length,
          hash: sha256,
          originalFilename,
          creatorType: actor.type,
          creatorId: actor.id ?? actor.agentId ?? undefined,
          contentPath,
        },
      );
      return c.json(row, 201);
    }
  );

  // POST /companies/:companyId/logo — upload logo
  app.post(
    "/companies/:companyId/logo",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const actor = c.get("actor") as Actor;
      const db = getSqlite();

      const formData = await c.req.formData();
      const file = formData.get("file") as File | null;
      if (!file) {
        return httpError(c, 400, "VALIDATION", "file is required");
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      const contentType = file.type || "image/png";
      const originalFilename = file.name || "logo";

      const id = randomUUID();
      const now = nowEpoch();
      const objectKey = `logos/${companyId}/${id}`;
      const contentPath = join(assetsDir, objectKey);

      // Write file to disk
      mkdirSync(join(assetsDir, "logos", companyId), { recursive: true });
      writeFileSync(contentPath, buffer);

      const row = assetService.create(
        companyId,
        {
          objectKey,
          contentType,
          byteSize: buffer.length,
          hash: sha256,
          originalFilename,
          creatorType: actor.type,
          creatorId: actor.id ?? actor.agentId ?? undefined,
          contentPath,
        },
      );

      // Update company logo_asset_id
      db.prepare(
        "UPDATE companies SET logo_asset_id = ?, updated_at = ? WHERE id = ?"
      ).run(row?.id, now, companyId);

      return c.json(row, 201);
    }
  );

  // GET /assets/:id/content — serve asset content
  app.get("/assets/:id/content", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const asset = db
      .prepare("SELECT * FROM assets WHERE id = ?")
      .get(id) as any;
    if (!asset) {
      return httpError(c, 404, "NOT_FOUND", "Asset not found");
    }
    // Asset content was served by id only, allowing cross-company file reads.
    const accessError = requireCompanyAccess(c, asset.company_id);
    if (accessError) return accessError;

    const contentPath = asset.content_path;
    if (!existsSync(contentPath)) {
      return httpError(c, 404, "NOT_FOUND", "Asset content file not found");
    }

    const buffer = readFileSync(contentPath);
    return new Response(buffer, {
      headers: {
        "Content-Type": asset.content_type,
        "Content-Length": String(asset.byte_size),
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  });

  return app;
}
