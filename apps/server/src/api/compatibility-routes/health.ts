/**
 * Health check route.
 */

import { Hono } from "hono";
import type { ServerConfig } from "../../config.js";
import { getSqlite } from "../../domain/db/client.js";
import type { AppEnv } from "../types.js";

export function healthRoutes(config: ServerConfig) {
  const app = new Hono<AppEnv>();

  app.get("/", (c) => {
    const db = getSqlite();
    // Check if we have at least one company (bootstrapped) or zero (fresh)
    const row = db.prepare("SELECT COUNT(*) as cnt FROM companies").get() as { cnt: number };
    const bootstrapStatus = row.cnt > 0 ? "ready" : "needs_setup";

    return c.json({
      status: "ok",
      deploymentMode: config.deploymentMode,
      bootstrapStatus,
      timestamp: Math.floor(Date.now() / 1000),
    });
  });

  return app;
}
