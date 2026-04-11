/**
 * Plugin metadata domain service.
 *
 * Data-only metadata service for installed plugins. Runtime execution,
 * scheduling, isolation, and tool wiring remain owned by Smithers/plugin host layers.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { parseJson, nowEpoch, toCamel } from "./helpers.js";

function db() {
  return getSqlite();
}

function hydratePlugin(row: Record<string, any>) {
  const plugin = toCamel(row);
  plugin.categories = parseJson(row.categories) ?? [];
  plugin.capabilities = parseJson(row.capabilities) ?? [];
  plugin.manifestJson = parseJson(row.manifest_json) ?? {};
  plugin.configSchema = parseJson(row.config_schema) ?? {};
  return plugin;
}

export const pluginMetadataService = {
  list() {
    const rows = db()
      .prepare("SELECT * FROM plugins ORDER BY installed_at DESC, updated_at DESC")
      .all() as Record<string, any>[];
    return rows.map(hydratePlugin);
  },

  get(idOrPluginKey: string) {
    const row = db()
      .prepare("SELECT * FROM plugins WHERE id = ? OR plugin_key = ?")
      .get(idOrPluginKey, idOrPluginKey) as Record<string, any> | undefined;
    return row ? hydratePlugin(row) : null;
  },

  upsert(
    data: {
      id?: string;
      pluginKey: string;
      packageName: string;
      version: string;
      apiVersion?: number;
      displayName?: string;
      description?: string;
      author?: string;
      categories?: string[];
      capabilities?: string[];
      compatibility?: "native" | "shim" | "unknown";
      status?: string;
      manifestJson?: Record<string, unknown>;
      configSchema?: Record<string, unknown>;
      packagePath?: string | null;
      entrypointPath?: string | null;
      installOrder?: number | null;
      installedAt?: number;
    },
  ) {
    const now = nowEpoch();
    const id = data.id ?? randomUUID();

    db()
      .prepare(
        `INSERT INTO plugins (
          id, plugin_key, package_name, version, api_version, display_name, description, author,
          categories, capabilities, compatibility, status, manifest_json, config_schema,
          package_path, entrypoint_path, install_order, installed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(plugin_key) DO UPDATE SET
          package_name = excluded.package_name,
          version = excluded.version,
          api_version = excluded.api_version,
          display_name = excluded.display_name,
          description = excluded.description,
          author = excluded.author,
          categories = excluded.categories,
          capabilities = excluded.capabilities,
          compatibility = excluded.compatibility,
          status = excluded.status,
          manifest_json = excluded.manifest_json,
          config_schema = excluded.config_schema,
          package_path = excluded.package_path,
          entrypoint_path = excluded.entrypoint_path,
          install_order = excluded.install_order,
          installed_at = COALESCE(plugins.installed_at, excluded.installed_at),
          updated_at = excluded.updated_at`,
      )
      .run(
        id,
        data.pluginKey,
        data.packageName,
        data.version,
        data.apiVersion ?? 1,
        data.displayName ?? null,
        data.description ?? null,
        data.author ?? null,
        JSON.stringify(data.categories ?? []),
        JSON.stringify(data.capabilities ?? []),
        data.compatibility ?? "unknown",
        data.status ?? "installed",
        JSON.stringify(data.manifestJson ?? {}),
        JSON.stringify(data.configSchema ?? {}),
        data.packagePath ?? null,
        data.entrypointPath ?? null,
        data.installOrder ?? null,
        data.installedAt ?? now,
        now,
      );

    return this.get(data.pluginKey);
  },
};
