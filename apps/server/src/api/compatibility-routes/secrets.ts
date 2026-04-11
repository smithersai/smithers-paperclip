/**
 * Company secrets routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { secretService } from "../../domain/services/secret-service.js";
import { httpError, requireCompanyAccess } from "../helpers.js";
import { requireBoard } from "../middleware/auth.js";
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
      return c.json(secretService.list(companyId));
    }
  );

  // POST /companies/:companyId/secrets — create
  app.post(
    "/companies/:companyId/secrets",
    companyScopeMiddleware(),
    requireBoard(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const body = await c.req.json().catch(() => ({})) as Record<string, any>;

      if (typeof body.name !== "string" || !body.name.trim()) {
        return httpError(c, 400, "VALIDATION", "name is required");
      }
      if (typeof body.value !== "string") {
        return httpError(c, 400, "VALIDATION", "value is required");
      }

      try {
        const row = secretService.create(companyId, {
          name: body.name.trim(),
          description: body.description ?? undefined,
          provider: typeof body.provider === "string" ? body.provider : undefined,
          value: body.value,
        });
        return c.json(row, 201);
      } catch (error) {
        return secretRouteError(c, error);
      }
    }
  );

  // PATCH /secrets/:id — update metadata
  app.patch("/secrets/:id", requireBoard(), async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({})) as Record<string, any>;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM company_secrets WHERE id = ?")
      .get(id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Secret not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;

    if ("name" in body && (typeof body.name !== "string" || !body.name.trim())) {
      return httpError(c, 400, "VALIDATION", "name must be a non-empty string");
    }

    if (!("name" in body) && !("description" in body)) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    try {
      const row = secretService.update(existing.company_id, id, {
        name: "name" in body ? body.name.trim() : undefined,
        description: "description" in body ? body.description : undefined,
      });
      return c.json(row);
    } catch (error) {
      return secretRouteError(c, error);
    }
  });

  // DELETE /secrets/:id — delete
  app.delete("/secrets/:id", requireBoard(), (c) => {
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

    secretService.delete(existing.company_id, id);
    return c.body(null, 204);
  });

  // POST /secrets/:id/rotate — rotate
  app.post("/secrets/:id/rotate", requireBoard(), async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    if (typeof body.value !== "string") {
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

    secretService.rotate(existing.company_id, id, body.value);
    return c.json(secretService.get(existing.company_id, id));
  });

  return app;
}

function secretRouteError(c: any, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/already exists/i.test(message)) {
    return httpError(c, 409, "DUPLICATE", message);
  }
  return httpError(c, 400, "SECRET_ERROR", message);
}
