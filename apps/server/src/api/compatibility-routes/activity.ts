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
    const companyId = c.req.param("companyId") as string;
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

    return c.json(rows.map((r) => toJson(enrichRow(r, "activityEvent"))));
  });

  return app;
}
