/**
 * Company scoping middleware.
 *
 * Ensures all requests accessing company-scoped resources are
 * authorized for the target company. Extracts companyId from the
 * route param and validates against the actor's companyIds list.
 */

import { createMiddleware } from "hono/factory";
import type { Actor } from "./auth.js";
import type { AppEnv } from "../types.js";
import { getSqlite } from "../../domain/db/client.js";
import { canActorAccessCompany } from "../helpers.js";

/**
 * Middleware that validates the actor has access to the company specified
 * in the :companyId route param. Also verifies the company exists.
 * Sets c.set("companyId", companyId) on success.
 */
export function companyScopeMiddleware() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const companyId = c.req.param("companyId");
    if (!companyId) {
      return c.json(
        { error: { code: "BAD_REQUEST", message: "Missing companyId parameter" } },
        400
      );
    }

    // Verify company exists
    const db = getSqlite();
    const company = db.prepare("SELECT id FROM companies WHERE id = ?").get(companyId) as
      | { id: string }
      | undefined;

    if (!company) {
      return c.json(
        { error: { code: "NOT_FOUND", message: "Company not found" } },
        404
      );
    }

    // Anonymous actors used to pass company scoping, exposing company data by ID.
    const actor = c.get("actor") as Actor | undefined;
    if (!actor || actor.type === "none") {
      return c.json(
        { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
        401
      );
    }
    if (!canActorAccessCompany(actor, companyId)) {
      return c.json(
        { error: { code: "FORBIDDEN", message: "Access to this company is denied" } },
        403
      );
    }

    c.set("companyId", companyId);
    return next();
  });
}

/**
 * Simple function form for checking company access without middleware context.
 */
export function enforceCompanyScope(
  companyId: string,
  actor: { companyIds: string[] }
): boolean {
  return actor.companyIds.includes(companyId);
}
