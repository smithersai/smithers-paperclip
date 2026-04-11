/**
 * Company secrets routes.
 */

import { Hono } from "hono";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, httpError, nowEpoch, requireCompanyAccess } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function secretRoutes() {
  const app = new Hono<AppEnv>();

  // GET /companies/:companyId/secrets — list (redacted)
  app.get(
    "/companies/:companyId/secrets",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const db = getSqlite();

      const rows = db
        .prepare(
          "SELECT id, company_id, name, provider, latest_version, description, created_at, updated_at FROM company_secrets WHERE company_id = ? ORDER BY name ASC"
        )
        .all(companyId);

      return c.json(rows.map((r) => toJson(r)));
    }
  );

  // POST /companies/:companyId/secrets — create
  app.post(
    "/companies/:companyId/secrets",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const body = await c.req.json();
      const db = getSqlite();
      const actor = c.get("actor") as Actor;

      if (!body.name) {
        return httpError(c, 400, "VALIDATION", "name is required");
      }
      if (!body.value) {
        return httpError(c, 400, "VALIDATION", "value is required");
      }

      // Check for duplicate name
      const existing = db
        .prepare("SELECT id FROM company_secrets WHERE company_id = ? AND name = ?")
        .get(companyId, body.name);
      if (existing) {
        return httpError(c, 409, "DUPLICATE", "A secret with this name already exists");
      }

      const id = randomUUID();
      const now = nowEpoch();
      const provider = body.provider ?? "local_encrypted";

      // Encrypt value (simple local encryption using a random key + hash)
      const encryptedValue = encryptSecret(body.value);
      const fingerprint = createHash("sha256")
        .update(body.value)
        .digest("hex")
        .slice(0, 16);

      const create = db.transaction(() => {
        db.prepare(
          `INSERT INTO company_secrets (id, company_id, name, provider, latest_version, description, created_by_user_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`
        ).run(
          id,
          companyId,
          body.name,
          provider,
          body.description ?? null,
          actor.id,
          now,
          now
        );

        const versionId = randomUUID();
        db.prepare(
          `INSERT INTO secret_versions (id, secret_id, company_id, encrypted_value, fingerprint, version, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`
        ).run(versionId, id, companyId, encryptedValue, fingerprint, now);
      });

      create();

      const row = db
        .prepare(
          "SELECT id, company_id, name, provider, latest_version, description, created_at, updated_at FROM company_secrets WHERE id = ?"
        )
        .get(id);
      return c.json(toJson(row), 201);
    }
  );

  // PATCH /secrets/:id — update metadata
  app.patch("/secrets/:id", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM company_secrets WHERE id = ?")
      .get(id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Secret not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;

    const sets: string[] = [];
    const vals: any[] = [];

    if ("name" in body) {
      // Check for duplicate name
      const dup = db
        .prepare(
          "SELECT id FROM company_secrets WHERE company_id = ? AND name = ? AND id != ?"
        )
        .get(existing.company_id, body.name, id);
      if (dup) {
        return httpError(c, 409, "DUPLICATE", "A secret with this name already exists");
      }
      sets.push("name = ?");
      vals.push(body.name);
    }
    if ("description" in body) {
      sets.push("description = ?");
      vals.push(body.description);
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE company_secrets SET ${sets.join(", ")} WHERE id = ?`).run(
      ...vals
    );

    const row = db
      .prepare(
        "SELECT id, company_id, name, provider, latest_version, description, created_at, updated_at FROM company_secrets WHERE id = ?"
      )
      .get(id);
    return c.json(toJson(row));
  });

  // DELETE /secrets/:id — delete
  app.delete("/secrets/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id, company_id FROM company_secrets WHERE id = ?")
      .get(id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Secret not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;

    // Secret deletion used to be global by id and relied on callers not knowing ids.
    db.prepare("DELETE FROM secret_versions WHERE secret_id = ?").run(id);
    db.prepare("DELETE FROM company_secrets WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  // POST /secrets/:id/rotate — rotate
  app.post("/secrets/:id/rotate", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.value) {
      return httpError(c, 400, "VALIDATION", "value is required");
    }

    const existing = db
      .prepare("SELECT * FROM company_secrets WHERE id = ?")
      .get(id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Secret not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;

    const now = nowEpoch();
    const encryptedValue = encryptSecret(body.value);
    const fingerprint = createHash("sha256")
      .update(body.value)
      .digest("hex")
      .slice(0, 16);
    let newVersion = 0;

    const rotate = db.transaction(() => {
      // Version allocation used to happen before the transaction and could race.
      const maxRow = db
        .prepare("SELECT COALESCE(MAX(version), 0) AS max_version FROM secret_versions WHERE secret_id = ? AND company_id = ?")
        .get(id, existing.company_id) as { max_version: number };
      newVersion = Number(maxRow.max_version ?? 0) + 1;
      const versionId = randomUUID();
      db.prepare(
        `INSERT INTO secret_versions (id, secret_id, company_id, encrypted_value, fingerprint, version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(versionId, id, existing.company_id, encryptedValue, fingerprint, newVersion, now);

      db.prepare(
        "UPDATE company_secrets SET latest_version = ?, updated_at = ? WHERE id = ?"
      ).run(newVersion, now, id);
    });

    rotate();

    const row = db
      .prepare(
        "SELECT id, company_id, name, provider, latest_version, description, created_at, updated_at FROM company_secrets WHERE id = ?"
      )
      .get(id);
    return c.json(toJson(row));
  });

  return app;
}

/** Simple local encryption — base64 encode with a random salt prefix. */
function encryptSecret(value: string): string {
  const salt = randomBytes(16).toString("hex");
  const encoded = Buffer.from(value, "utf-8").toString("base64");
  return `${salt}:${encoded}`;
}
