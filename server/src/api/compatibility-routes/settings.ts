/**
 * Instance settings routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, httpError, nowEpoch } from "../helpers.js";
import type { AppEnv } from "../types.js";

export function settingsRoutes() {
  const app = new Hono<AppEnv>();

  // GET /settings — get all instance settings
  app.get("/settings", (c) => {
    const db = getSqlite();

    const rows = db.prepare("SELECT * FROM instance_settings ORDER BY key ASC").all() as {
      key: string;
      value: string;
      updated_at: number;
    }[];

    // Convert to key-value map
    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json({ data: settings });
  });

  // PATCH /settings — update instance settings
  app.patch("/settings", async (c) => {
    const body = await c.req.json();
    const db = getSqlite();

    if (typeof body !== "object" || body === null) {
      return httpError(c, 400, "VALIDATION", "Request body must be an object of key-value pairs");
    }

    const now = nowEpoch();

    const upsert = db.prepare(
      `INSERT INTO instance_settings (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    );

    const updateMany = db.transaction((entries: [string, any][]) => {
      for (const [key, value] of entries) {
        const serialized = typeof value === "string" ? value : JSON.stringify(value);
        upsert.run(key, serialized, now);
      }
    });

    updateMany(Object.entries(body));

    // Return updated settings
    const rows = db.prepare("SELECT * FROM instance_settings ORDER BY key ASC").all() as {
      key: string;
      value: string;
      updated_at: number;
    }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json({ data: settings });
  });

  return app;
}
