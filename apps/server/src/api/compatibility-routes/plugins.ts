/**
 * Plugin management routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, nowEpoch } from "../helpers.js";
import { requireBoard } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";
import { loadPluginFromDirectory, PluginManifestValidationError } from "../../plugins/loader.js";
import { pluginRegistryService, PluginRegistryError } from "../../plugins/registry.js";

function pluginError(c: any, error: unknown) {
  if (error instanceof PluginRegistryError) {
    return httpError(c, error.status, error.code, error.message);
  }
  if (error instanceof PluginManifestValidationError) {
    return httpError(c, 400, error.code, error.message);
  }
  throw error;
}

function installPathFromBody(body: any): string | null {
  const path =
    body?.path ??
    body?.localPath ??
    body?.pluginPath ??
    body?.packagePath;
  return typeof path === "string" && path.trim() !== "" ? path : null;
}

function pluginConfigColumns(db: ReturnType<typeof getSqlite>): Set<string> {
  const rows = db.prepare("PRAGMA table_info(plugin_configs)").all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

export function pluginRoutes() {
  const app = new Hono<AppEnv>();

  // Plugin management is instance-level and was unauthenticated; require board access.
  app.use("*", requireBoard());

  // GET /plugins — list plugins
  app.get("/plugins", (c) => {
    const db = getSqlite();
    return c.json(pluginRegistryService.listPlugins(db));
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

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    return c.json(plugin);
  });

  // POST /plugins/install — install
  app.post("/plugins/install", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const pluginPath = installPathFromBody(body);

    if (!pluginPath) {
      return httpError(c, 400, "VALIDATION", "path is required");
    }

    try {
      const loaded = await loadPluginFromDirectory(pluginPath);
      const plugin = pluginRegistryService.installPlugin(db, loaded);
      return c.json(plugin, 201);
    } catch (error) {
      return pluginError(c, error);
    }
  });

  // DELETE /plugins/:id — uninstall
  app.delete("/plugins/:id", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    try {
      pluginRegistryService.uninstallPlugin(db, id);
      return c.body(null, 204);
    } catch (error) {
      return pluginError(c, error);
    }
  });

  // POST /plugins/:id/enable — enable
  app.post("/plugins/:id/enable", async (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    try {
      const plugin = await pluginRegistryService.enablePlugin(db, id);
      return c.json(plugin);
    } catch (error) {
      return pluginError(c, error);
    }
  });

  // POST /plugins/:id/disable — disable
  app.post("/plugins/:id/disable", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    try {
      const plugin = pluginRegistryService.disablePlugin(db, id);
      return c.json(plugin);
    } catch (error) {
      return pluginError(c, error);
    }
  });

  // GET /plugins/:id/health — health check
  app.get("/plugins/:id/health", async (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    try {
      const health = await pluginRegistryService.getPluginHealth(db, id);
      return c.json(health);
    } catch (error) {
      return pluginError(c, error);
    }
  });

  // GET /plugins/:id/tools — list plugin tools
  app.get("/plugins/:id/tools", async (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    try {
      const tools = await pluginRegistryService.listPluginTools(db, id);
      return c.json(tools);
    } catch (error) {
      return pluginError(c, error);
    }
  });

  // GET /plugins/:id/config — get config
  app.get("/plugins/:id/config", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const columns = pluginConfigColumns(db);
    const config = columns.has("config_json")
      ? db
          .prepare("SELECT * FROM plugin_configs WHERE plugin_id = ?")
          .get(plugin.id) as any
      : db
          .prepare("SELECT * FROM plugin_configs WHERE plugin_id = ? AND key = ?")
          .get(plugin.id, "default") as any;

    if (!config) {
      return c.json({ pluginId: plugin.id, config: {} });
    }

    const configValue = columns.has("config_json") ? config.config_json : config.value;
    return c.json({
        pluginId: plugin.id,
        config: typeof configValue === "string"
          ? JSON.parse(configValue)
          : configValue ?? {},
        lastError: config.last_error ?? null,
        updatedAt: config.updated_at,
      });
  });

  // POST /plugins/:id/config — save config
  app.post("/plugins/:id/config", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const now = nowEpoch();
    const configJson = JSON.stringify(body.config ?? body);
    const columns = pluginConfigColumns(db);

    const existingConfig = columns.has("config_json")
      ? db
          .prepare("SELECT id FROM plugin_configs WHERE plugin_id = ?")
          .get(plugin.id)
      : db
          .prepare("SELECT id FROM plugin_configs WHERE plugin_id = ? AND key = ?")
          .get(plugin.id, "default");

    if (existingConfig) {
      if (columns.has("config_json")) {
        db.prepare(
          "UPDATE plugin_configs SET config_json = ?, last_error = NULL, updated_at = ? WHERE plugin_id = ?"
        ).run(configJson, now, plugin.id);
      } else {
        db.prepare(
          "UPDATE plugin_configs SET value = ?, updated_at = ? WHERE plugin_id = ? AND key = ?"
        ).run(configJson, now, plugin.id, "default");
      }
    } else {
      if (columns.has("config_json")) {
        db.prepare(
          "INSERT INTO plugin_configs (id, plugin_id, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
        ).run(randomUUID(), plugin.id, configJson, now, now);
      } else {
        db.prepare(
          "INSERT INTO plugin_configs (id, plugin_id, key, value, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(randomUUID(), plugin.id, "default", configJson, now, now);
      }
    }

    return c.json({
        pluginId: plugin.id,
        config: body.config ?? body,
        updatedAt: now,
      });
  });

  return app;
}
