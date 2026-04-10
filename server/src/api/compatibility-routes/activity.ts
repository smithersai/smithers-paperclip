/**
 * Activity event routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, paginate } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function activityRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list activity events (paginated)
  app.get("/", (c) => {
    const companyId = c.req.param("companyId");
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const entityType = c.req.query("entityType");
    const entityId = c.req.query("entityId");
    const action = c.req.query("action");
    const actorType = c.req.query("actorType");

    let query = "SELECT * FROM activity_events WHERE company_id = ?";
    const params: any[] = [companyId];

    if (entityType) {
      query += " AND entity_type = ?";
      params.push(entityType);
    }
    if (entityId) {
      query += " AND entity_id = ?";
      params.push(entityId);
    }
    if (action) {
      query += " AND action = ?";
      params.push(action);
    }
    if (actorType) {
      query += " AND actor_type = ?";
      params.push(actorType);
    }

    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);

    // Get total count for pagination
    let countQuery = "SELECT COUNT(*) as cnt FROM activity_events WHERE company_id = ?";
    const countParams: any[] = [companyId];
    if (entityType) {
      countQuery += " AND entity_type = ?";
      countParams.push(entityType);
    }
    if (entityId) {
      countQuery += " AND entity_id = ?";
      countParams.push(entityId);
    }
    if (action) {
      countQuery += " AND action = ?";
      countParams.push(action);
    }
    if (actorType) {
      countQuery += " AND actor_type = ?";
      countParams.push(actorType);
    }

    const total = (db.prepare(countQuery).get(...countParams) as { cnt: number }).cnt;

    return c.json({
      data: rows.map((r) => toJson(enrichRow(r))),
      pagination: { total, limit, offset },
    });
  });

  return app;
}
