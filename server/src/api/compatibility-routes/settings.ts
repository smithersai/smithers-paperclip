/**
 * Instance settings routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { httpError, nowEpoch } from "../helpers.js";
import { requireBoard } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";

export function settingsRoutes() {
  const app = new Hono<AppEnv>();

  // Instance settings were reachable without an actor; only board users may read or mutate them.
  app.use("*", requireBoard());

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

    return c.json(settings);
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

    return c.json(settings);
  });

  // GET /settings/general — get general settings
  app.get("/settings/general", (c) => {
    const db = getSqlite();

    const generalKeys = [
      "instance_name",
      "instance_url",
      "default_language",
      "timezone",
      "theme",
      "telemetry_enabled",
      "auto_update_enabled",
    ];

    const placeholders = generalKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM instance_settings WHERE key IN (${placeholders}) ORDER BY key ASC`
      )
      .all(...generalKeys) as { key: string; value: string; updated_at: number }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(settings);
  });

  // PATCH /settings/general — update general settings
  app.patch("/settings/general", async (c) => {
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

    // Return updated general settings
    const generalKeys = [
      "instance_name",
      "instance_url",
      "default_language",
      "timezone",
      "theme",
      "telemetry_enabled",
      "auto_update_enabled",
    ];

    const placeholders = generalKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM instance_settings WHERE key IN (${placeholders}) ORDER BY key ASC`
      )
      .all(...generalKeys) as { key: string; value: string; updated_at: number }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(settings);
  });

  // GET /settings/experimental — get experimental settings
  app.get("/settings/experimental", (c) => {
    const db = getSqlite();

    const experimentalKeys = [
      "experimental_agent_autonomy",
      "experimental_multi_agent",
      "experimental_code_execution",
      "experimental_plugin_system",
      "experimental_mcp_enabled",
      "experimental_worktrees",
    ];

    const placeholders = experimentalKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM instance_settings WHERE key IN (${placeholders}) ORDER BY key ASC`
      )
      .all(...experimentalKeys) as { key: string; value: string; updated_at: number }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(settings);
  });

  // PATCH /settings/experimental — update experimental settings
  app.patch("/settings/experimental", async (c) => {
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

    // Return updated experimental settings
    const experimentalKeys = [
      "experimental_agent_autonomy",
      "experimental_multi_agent",
      "experimental_code_execution",
      "experimental_plugin_system",
      "experimental_mcp_enabled",
      "experimental_worktrees",
    ];

    const placeholders = experimentalKeys.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT * FROM instance_settings WHERE key IN (${placeholders}) ORDER BY key ASC`
      )
      .all(...experimentalKeys) as { key: string; value: string; updated_at: number }[];

    const settings: Record<string, any> = {};
    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return c.json(settings);
  });

  return app;
}
