/**
 * Plugin management routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, nowEpoch } from "../helpers.js";
import { requireBoard } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";

export function pluginRoutes() {
  const app = new Hono<AppEnv>();

  // Plugin management is instance-level and was unauthenticated; require board access.
  app.use("*", requireBoard());

  // GET /plugins — list plugins
  app.get("/plugins", (c) => {
    const db = getSqlite();

    const rows = db
      .prepare("SELECT * FROM plugins ORDER BY install_order ASC, installed_at ASC")
      .all();

    return c.json(rows.map((r) => toJson(enrichRow(r, "plugin"))));
  });

  // GET /plugins/ui-contributions — UI contributions from all active plugins
  app.get("/plugins/ui-contributions", (c) => {
    const db = getSqlite();

    const rows = db
      .prepare(
        `SELECT pus.*, p.plugin_key, p.status as plugin_status
         FROM plugin_ui_slots pus
         JOIN plugins p ON p.id = pus.plugin_id
         WHERE p.status IN ('ready', 'installed')
         ORDER BY pus.slot_type ASC, pus."order" ASC`
      )
      .all();

    return c.json(rows.map((r) => toJson(enrichRow(r, "plugin"))));
  });

  // GET /plugins/:id — get plugin
  app.get("/plugins/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM plugins WHERE id = ?")
      .get(id) as any;
    if (!row) {
      // Try by plugin_key
      const byKey = db
        .prepare("SELECT * FROM plugins WHERE plugin_key = ?")
        .get(id) as any;
      if (!byKey) {
        return httpError(c, 404, "NOT_FOUND", "Plugin not found");
      }
      return c.json(toJson(enrichRow(byKey, "plugin")));
    }

    return c.json(toJson(enrichRow(row, "plugin")));
  });

  // POST /plugins/install — install
  app.post("/plugins/install", async (c) => {
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.pluginKey) {
      return httpError(c, 400, "VALIDATION", "pluginKey is required");
    }
    if (!body.packageName) {
      return httpError(c, 400, "VALIDATION", "packageName is required");
    }

    // Check for existing plugin
    const existing = db
      .prepare("SELECT id FROM plugins WHERE plugin_key = ?")
      .get(body.pluginKey);
    if (existing) {
      return httpError(c, 409, "DUPLICATE", "Plugin already installed");
    }

    // Get next install order
    const maxOrder = (
      db
        .prepare("SELECT MAX(install_order) as max_order FROM plugins")
        .get() as { max_order: number | null }
    ).max_order;
    const installOrder = (maxOrder ?? 0) + 1;

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO plugins (id, plugin_key, package_name, version, api_version, categories, manifest_json, status, install_order, package_path, installed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'installed', ?, ?, ?, ?)`
    ).run(
      id,
      body.pluginKey,
      body.packageName,
      body.version ?? "0.0.0",
      body.apiVersion ?? 1,
      body.categories ? JSON.stringify(body.categories) : "[]",
      body.manifest ? JSON.stringify(body.manifest) : "{}",
      installOrder,
      body.packagePath ?? null,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM plugins WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "plugin")), 201);
  });

  // DELETE /plugins/:id — uninstall
  app.delete("/plugins/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM plugins WHERE id = ? OR plugin_key = ?")
      .get(id, id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const pluginId = existing.id;
    const now = nowEpoch();

    db.prepare(
      "UPDATE plugins SET status = 'uninstalled', updated_at = ? WHERE id = ?"
    ).run(now, pluginId);

    return c.body(null, 204);
  });

  // POST /plugins/:id/enable — enable
  app.post("/plugins/:id/enable", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM plugins WHERE id = ? OR plugin_key = ?")
      .get(id, id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    if (existing.status === "uninstalled") {
      return httpError(c, 400, "INVALID_STATE", "Cannot enable an uninstalled plugin");
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE plugins SET status = 'ready', last_error = NULL, updated_at = ? WHERE id = ?"
    ).run(now, existing.id);

    const row = db.prepare("SELECT * FROM plugins WHERE id = ?").get(existing.id);
    return c.json(toJson(enrichRow(row, "plugin")));
  });

  // POST /plugins/:id/disable — disable
  app.post("/plugins/:id/disable", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM plugins WHERE id = ? OR plugin_key = ?")
      .get(id, id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE plugins SET status = 'disabled', updated_at = ? WHERE id = ?"
    ).run(now, existing.id);

    const row = db.prepare("SELECT * FROM plugins WHERE id = ?").get(existing.id);
    return c.json(toJson(enrichRow(row, "plugin")));
  });

  // GET /plugins/:id/health — health check
  app.get("/plugins/:id/health", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM plugins WHERE id = ? OR plugin_key = ?")
      .get(id, id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const isHealthy = ["ready", "installed"].includes(existing.status);

    return c.json({
        pluginId: existing.id,
        pluginKey: existing.plugin_key,
        status: existing.status,
        healthy: isHealthy,
        lastError: existing.last_error,
        updatedAt: existing.updated_at,
      });
  });

  // GET /plugins/:id/config — get config
  app.get("/plugins/:id/config", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM plugins WHERE id = ? OR plugin_key = ?")
      .get(id, id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const config = db
      .prepare("SELECT * FROM plugin_configs WHERE plugin_id = ?")
      .get(existing.id) as any;

    if (!config) {
      return c.json({ pluginId: existing.id, config: {} });
    }

    return c.json({
        pluginId: existing.id,
        config: typeof config.config_json === "string"
          ? JSON.parse(config.config_json)
          : config.config_json ?? {},
        lastError: config.last_error,
        updatedAt: config.updated_at,
      });
  });

  // POST /plugins/:id/config — save config
  app.post("/plugins/:id/config", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM plugins WHERE id = ? OR plugin_key = ?")
      .get(id, id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const now = nowEpoch();
    const configJson = JSON.stringify(body.config ?? body);

    const existingConfig = db
      .prepare("SELECT id FROM plugin_configs WHERE plugin_id = ?")
      .get(existing.id);

    if (existingConfig) {
      db.prepare(
        "UPDATE plugin_configs SET config_json = ?, last_error = NULL, updated_at = ? WHERE plugin_id = ?"
      ).run(configJson, now, existing.id);
    } else {
      db.prepare(
        "INSERT INTO plugin_configs (id, plugin_id, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
      ).run(randomUUID(), existing.id, configJson, now, now);
    }

    return c.json({
        pluginId: existing.id,
        config: body.config ?? body,
        updatedAt: now,
      });
  });

  return app;
}
