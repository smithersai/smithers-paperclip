/**
 * Plugin registry.
 *
 * Tracks installed plugins, their Smithers defineTool() registrations, runtime
 * availability, and health metadata.
 */

import { randomUUID } from "node:crypto";
import type { AppDatabase as Database } from "../domain/db/client.js";
import { dirname } from "node:path";
import type {
  LoadedPlugin,
  LoadedPluginMetadata,
  PluginToolRegistration,
  PluginUiSlotManifest,
  PluginLauncherManifest,
} from "./loader.js";
import { loadPluginFromDirectory } from "./loader.js";

type PluginStatus = "installed" | "ready" | "disabled" | "error" | "upgrade_pending" | "uninstalled";

export type StoredPlugin = {
  id: string;
  pluginKey: string;
  packageName: string;
  version: string;
  apiVersion: number;
  categories: string[];
  capabilities: string[];
  manifestJson: Record<string, unknown>;
  status: PluginStatus;
  installOrder: number | null;
  packagePath: string | null;
  entrypointPath: string | null;
  lastError: string | null;
  installedAt: number | null;
  updatedAt: number | null;
  displayName: string | null;
  description: string | null;
  author: string | null;
};

export type RegisteredPluginTool = {
  pluginId: string;
  pluginKey: string;
  name: string;
  description: string;
  capabilities: string[];
  sideEffect: boolean;
  idempotent: boolean;
  enabled: boolean;
  lastError: string | null;
};

export type PluginHealth = {
  pluginId: string;
  pluginKey: string;
  status: PluginStatus;
  healthy: boolean;
  workerAlive: boolean;
  lastError: string | null;
  toolCount: number;
  enabledToolCount: number;
  lastHeartbeatAt: number | null;
  updatedAt: number | null;
};

type InstalledPluginRecord = {
  metadata: LoadedPluginMetadata;
  registrations: PluginToolRegistration[];
  status: PluginStatus;
  workerAlive: boolean;
  lastError: string | null;
  lastHeartbeatAt: number | null;
};

export class PluginRegistryError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "PluginRegistryError";
  }
}

function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

function isEnabledStatus(status: PluginStatus): boolean {
  return status === "installed" || status === "ready";
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function safeNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function tableColumns(db: Database, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function hasTable(db: Database, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name: string } | null;
  return Boolean(row?.name);
}

function insertRow(db: Database, table: string, values: Record<string, unknown>) {
  const columns = Object.keys(values);
  const columnNames = columns.map((column) => `"${column}"`).join(", ");
  const placeholders = columns.map(() => "?").join(", ");
  const statement = db.prepare(
    `INSERT INTO ${table} (${columnNames}) VALUES (${placeholders})`,
  );
  (statement.run as (...args: any[]) => unknown)(...columns.map((column) => values[column]));
}

function updateRowById(db: Database, table: string, id: string, values: Record<string, unknown>) {
  const columns = Object.keys(values);
  if (columns.length === 0) return;
  const assignments = columns.map((column) => `"${column}" = ?`).join(", ");
  const statement = db.prepare(`UPDATE ${table} SET ${assignments} WHERE id = ?`);
  (statement.run as (...args: any[]) => unknown)(
    ...columns.map((column) => values[column]),
    id,
  );
}

function toToolResponse(registration: PluginToolRegistration): RegisteredPluginTool {
  return {
    pluginId: registration.pluginId,
    pluginKey: registration.pluginKey,
    name: registration.name,
    description: registration.description,
    capabilities: registration.capabilities,
    sideEffect: registration.sideEffect,
    idempotent: registration.idempotent,
    enabled: registration.enabled,
    lastError: registration.lastError,
  };
}

function statusFromRow(value: unknown): PluginStatus {
  const status = typeof value === "string" ? value : "installed";
  if (
    status === "installed" ||
    status === "ready" ||
    status === "disabled" ||
    status === "error" ||
    status === "upgrade_pending" ||
    status === "uninstalled"
  ) {
    return status;
  }
  return "installed";
}

function metadataBundle(row: Record<string, unknown>): Record<string, unknown> {
  const config = parseJson<Record<string, unknown>>(row.config_schema, {});
  return config && typeof config === "object" ? config : {};
}

function parseManifestLaunchers(manifest: Record<string, unknown>): PluginLauncherManifest[] {
  const raw = manifest.launchers;
  if (!Array.isArray(raw)) return [];
  return raw.filter((launcher) => launcher && typeof launcher === "object") as PluginLauncherManifest[];
}

function parseManifestUiSlots(manifest: Record<string, unknown>): PluginUiSlotManifest[] {
  const ui = manifest.ui;
  if (!ui || typeof ui !== "object") return [];
  const raw = (ui as Record<string, unknown>).slots;
  if (!Array.isArray(raw)) return [];
  return raw.filter((slot) => slot && typeof slot === "object") as PluginUiSlotManifest[];
}

function parseManifestUiLaunchers(manifest: Record<string, unknown>): PluginLauncherManifest[] {
  const ui = manifest.ui;
  if (!ui || typeof ui !== "object") return [];
  const raw = (ui as Record<string, unknown>).launchers;
  if (!Array.isArray(raw)) return [];
  return raw.filter((launcher) => launcher && typeof launcher === "object") as PluginLauncherManifest[];
}

export class PluginRegistryService {
  private installed = new Map<string, InstalledPluginRecord>();
  private pluginKeyToId = new Map<string, string>();
  private toolIndex = new Map<string, PluginToolRegistration>();

  listPlugins(db: Database): StoredPlugin[] {
    const columns = tableColumns(db, "plugins");
    const orderBy = columns.has("install_order")
      ? "install_order ASC, installed_at ASC"
      : columns.has("created_at")
        ? "created_at ASC"
        : "updated_at ASC";
    const rows = db.prepare(`SELECT * FROM plugins ORDER BY ${orderBy}`).all() as Record<string, unknown>[];
    return rows.map((row) => this.normalizePluginRow(row));
  }

  getPlugin(db: Database, idOrKey: string): StoredPlugin | null {
    const row = this.findPluginRow(db, idOrKey);
    return row ? this.normalizePluginRow(row) : null;
  }

  installPlugin(db: Database, loaded: LoadedPlugin): StoredPlugin {
    const existing = this.findPluginRow(db, loaded.metadata.pluginKey);
    if (existing) {
      throw new PluginRegistryError("DUPLICATE", 409, "Plugin already installed");
    }

    this.assertNoToolConflicts(loaded);
    this.insertPluginRow(db, loaded.metadata);
    this.syncPluginDeclarations(db, loaded.metadata.id, loaded.metadata);
    this.trackLoadedPlugin(loaded, "installed");

    const row = this.findPluginRow(db, loaded.metadata.id);
    if (!row) {
      throw new PluginRegistryError("INSTALL_FAILED", 500, "Plugin install did not persist");
    }
    return this.normalizePluginRow(row);
  }

  async enablePlugin(db: Database, idOrKey: string): Promise<StoredPlugin> {
    const row = this.requirePluginRow(db, idOrKey);
    const plugin = this.normalizePluginRow(row);
    if (plugin.status === "uninstalled") {
      throw new PluginRegistryError("INVALID_STATE", 400, "Cannot enable an uninstalled plugin");
    }

    await this.ensureTracked(db, plugin);
    const record = this.installed.get(plugin.id);
    if (record) {
      record.status = "ready";
      record.workerAlive = true;
      record.lastError = null;
      record.lastHeartbeatAt = nowEpoch();
      for (const registration of record.registrations) {
        registration.enabled = true;
        registration.lastError = null;
      }
      this.syncPluginDeclarations(db, plugin.id, record.metadata);
    }

    this.updatePluginStatus(db, plugin.id, "ready", null);
    return this.normalizePluginRow(this.requirePluginRow(db, plugin.id));
  }

  disablePlugin(db: Database, idOrKey: string): StoredPlugin {
    const row = this.requirePluginRow(db, idOrKey);
    const plugin = this.normalizePluginRow(row);
    if (plugin.status === "uninstalled") {
      throw new PluginRegistryError("INVALID_STATE", 400, "Cannot disable an uninstalled plugin");
    }

    const record = this.installed.get(plugin.id);
    if (record) {
      record.status = "disabled";
      record.workerAlive = false;
      record.lastHeartbeatAt = nowEpoch();
      for (const registration of record.registrations) {
        registration.enabled = false;
      }
    }

    this.updatePluginStatus(db, plugin.id, "disabled");
    return this.normalizePluginRow(this.requirePluginRow(db, plugin.id));
  }

  uninstallPlugin(db: Database, idOrKey: string): void {
    const row = this.requirePluginRow(db, idOrKey);
    const plugin = this.normalizePluginRow(row);
    const record = this.installed.get(plugin.id);
    if (record) {
      for (const registration of record.registrations) {
        registration.enabled = false;
        this.toolIndex.delete(registration.name);
      }
      this.installed.delete(plugin.id);
      this.pluginKeyToId.delete(plugin.pluginKey);
    }

    this.updatePluginStatus(db, plugin.id, "uninstalled");
  }

  async getPluginHealth(db: Database, idOrKey: string): Promise<PluginHealth> {
    const row = this.requirePluginRow(db, idOrKey);
    const plugin = this.normalizePluginRow(row);

    let rehydrateError: string | null = null;
    if (plugin.status !== "disabled" && plugin.status !== "uninstalled") {
      try {
        await this.ensureTracked(db, plugin);
      } catch (error) {
        rehydrateError = error instanceof Error ? error.message : String(error);
      }
    }

    const record = this.installed.get(plugin.id);
    const registrationErrors =
      record?.registrations.map((registration) => registration.lastError).filter(Boolean) ?? [];
    const lastError = rehydrateError ?? record?.lastError ?? registrationErrors[0] ?? plugin.lastError;
    const workerAlive = Boolean(record?.workerAlive && plugin.status !== "disabled" && plugin.status !== "uninstalled");
    const toolCount = record?.registrations.length ?? 0;
    const enabledToolCount = record?.registrations.filter((registration) => registration.enabled).length ?? 0;

    return {
      pluginId: plugin.id,
      pluginKey: plugin.pluginKey,
      status: plugin.status,
      healthy: workerAlive && !lastError && isEnabledStatus(plugin.status),
      workerAlive,
      lastError,
      toolCount,
      enabledToolCount,
      lastHeartbeatAt: record?.lastHeartbeatAt ?? null,
      updatedAt: plugin.updatedAt,
    };
  }

  async listPluginTools(db: Database, idOrKey?: string): Promise<RegisteredPluginTool[]> {
    if (!idOrKey) {
      return [...this.toolIndex.values()]
        .map(toToolResponse)
        .sort((a, b) => a.name.localeCompare(b.name));
    }

    const row = this.requirePluginRow(db, idOrKey);
    const plugin = this.normalizePluginRow(row);
    if (plugin.status === "uninstalled") return [];

    try {
      await this.ensureTracked(db, plugin);
    } catch {
      return [];
    }

    const record = this.installed.get(plugin.id);
    return (record?.registrations ?? [])
      .map(toToolResponse)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async runtimeToolMap(db: Database): Promise<Record<string, unknown>> {
    const tools: Record<string, unknown> = {};
    const rows = this.listPlugins(db).filter((plugin) => isEnabledStatus(plugin.status));

    for (const plugin of rows) {
      try {
        await this.ensureTracked(db, plugin);
      } catch {
        continue;
      }
      const record = this.installed.get(plugin.id);
      if (!record) continue;
      for (const registration of record.registrations) {
        if (!registration.enabled || !registration.smithersTool) continue;
        tools[registration.name] = registration.smithersTool;
      }
    }

    return tools;
  }

  runtimeToolMapSync(): Record<string, unknown> {
    const tools: Record<string, unknown> = {};
    for (const registration of this.toolIndex.values()) {
      if (!registration.enabled || !registration.smithersTool) continue;
      tools[registration.name] = registration.smithersTool;
    }
    return tools;
  }

  private trackLoadedPlugin(loaded: LoadedPlugin, status: PluginStatus) {
    const enabled = isEnabledStatus(status);
    const heartbeat = nowEpoch();

    for (const registration of loaded.registrations) {
      registration.enabled = enabled;
      this.toolIndex.set(registration.name, registration);
    }

    this.installed.set(loaded.metadata.id, {
      metadata: loaded.metadata,
      registrations: loaded.registrations,
      status,
      workerAlive: enabled,
      lastError: null,
      lastHeartbeatAt: heartbeat,
    });
    this.pluginKeyToId.set(loaded.metadata.pluginKey, loaded.metadata.id);
  }

  private assertNoToolConflicts(loaded: LoadedPlugin) {
    for (const registration of loaded.registrations) {
      const existing = this.toolIndex.get(registration.name);
      if (existing && existing.pluginId !== loaded.metadata.id) {
        throw new PluginRegistryError(
          "DUPLICATE_TOOL",
          409,
          `Plugin tool already registered: ${registration.name}`,
        );
      }
    }
  }

  private async ensureTracked(db: Database, plugin: StoredPlugin): Promise<void> {
    if (this.installed.has(plugin.id)) return;
    if (!plugin.packagePath) {
      throw new PluginRegistryError("PLUGIN_NOT_LOADABLE", 500, "Plugin package path is missing");
    }

    const loaded = await loadPluginFromDirectory(plugin.packagePath, {
      pluginId: plugin.id,
      packageName: plugin.packageName,
    });
    this.assertNoToolConflicts(loaded);
    this.trackLoadedPlugin(loaded, plugin.status);
    this.syncPluginDeclarations(db, plugin.id, loaded.metadata);

    const record = this.installed.get(plugin.id);
    if (record) {
      record.workerAlive = isEnabledStatus(plugin.status);
      record.lastError = plugin.lastError;
    }
  }

  private syncPluginDeclarations(db: Database, pluginId: string, metadata: LoadedPluginMetadata) {
    const now = nowEpoch();

    this.syncPluginJobs(db, pluginId, metadata, now);
    this.syncPluginWebhooks(db, pluginId, metadata, now);
    this.syncPluginUiSlots(db, pluginId, metadata, now);
  }

  private syncPluginJobs(db: Database, pluginId: string, metadata: LoadedPluginMetadata, now: number) {
    if (!hasTable(db, "plugin_jobs")) return;

    const columns = tableColumns(db, "plugin_jobs");
    db.prepare("DELETE FROM plugin_jobs WHERE plugin_id = ?").run(pluginId);

    for (const job of metadata.manifest.jobs) {
      const row: Record<string, unknown> = {
        id: randomUUID(),
        plugin_id: pluginId,
        status: "active",
        updated_at: now,
      };

      if (columns.has("job_key")) row.job_key = job.jobKey;
      if (columns.has("name")) row.name = job.jobKey;
      if (columns.has("display_name")) row.display_name = job.displayName;
      if (columns.has("description")) row.description = job.description ?? null;
      if (columns.has("schedule")) row.schedule = job.schedule ?? "* * * * *";
      if (columns.has("last_run_at")) row.last_run_at = null;
      if (columns.has("next_run_at")) row.next_run_at = now;
      if (columns.has("created_at")) row.created_at = now;

      const filtered = Object.fromEntries(
        Object.entries(row).filter(([column]) => columns.has(column)),
      );
      insertRow(db, "plugin_jobs", filtered);
    }
  }

  private syncPluginWebhooks(db: Database, pluginId: string, metadata: LoadedPluginMetadata, now: number) {
    if (!hasTable(db, "plugin_webhooks")) return;

    const columns = tableColumns(db, "plugin_webhooks");
    db.prepare("DELETE FROM plugin_webhooks WHERE plugin_id = ?").run(pluginId);

    for (const webhook of metadata.manifest.webhooks) {
      const row: Record<string, unknown> = {
        id: randomUUID(),
        plugin_id: pluginId,
        status: "active",
        updated_at: now,
      };

      if (columns.has("endpoint_key")) row.endpoint_key = webhook.endpointKey;
      if (columns.has("name")) row.name = webhook.endpointKey;
      if (columns.has("display_name")) row.display_name = webhook.displayName;
      if (columns.has("description")) row.description = webhook.description ?? null;
      if (columns.has("created_at")) row.created_at = now;

      const filtered = Object.fromEntries(
        Object.entries(row).filter(([column]) => columns.has(column)),
      );
      insertRow(db, "plugin_webhooks", filtered);
    }
  }

  private syncPluginUiSlots(db: Database, pluginId: string, metadata: LoadedPluginMetadata, now: number) {
    if (!hasTable(db, "plugin_ui_slots")) return;

    const columns = tableColumns(db, "plugin_ui_slots");
    db.prepare("DELETE FROM plugin_ui_slots WHERE plugin_id = ?").run(pluginId);

    const allSlots = [...metadata.manifest.ui.slots];
    for (const slot of allSlots) {
      const row: Record<string, unknown> = {
        id: randomUUID(),
        plugin_id: pluginId,
        created_at: now,
      };

      if (columns.has("slot_type")) row.slot_type = slot.type;
      if (columns.has("slot_id")) row.slot_id = slot.id;
      if (columns.has("display_name")) row.display_name = slot.displayName;
      if (columns.has("export_name")) row.export_name = slot.exportName;
      if (columns.has("entity_types")) row.entity_types = JSON.stringify(slot.entityTypes ?? []);
      if (columns.has("route_path")) row.route_path = slot.routePath ?? null;
      if (columns.has("order")) row.order = slot.order ?? null;

      // legacy schema support
      if (columns.has("title")) row.title = slot.displayName;
      if (columns.has("route")) row.route = slot.routePath ?? null;
      if (columns.has("sort_order")) row.sort_order = slot.order ?? 0;

      const filtered = Object.fromEntries(
        Object.entries(row).filter(([column]) => columns.has(column)),
      );
      insertRow(db, "plugin_ui_slots", filtered);
    }
  }

  private insertPluginRow(db: Database, metadata: LoadedPluginMetadata) {
    const columns = tableColumns(db, "plugins");
    const now = nowEpoch();
    const values: Record<string, unknown> = {
      id: metadata.id,
      status: "installed",
      updated_at: now,
    };

    if (columns.has("plugin_key")) values.plugin_key = metadata.pluginKey;
    if (columns.has("global_id")) values.global_id = metadata.pluginKey;
    if (columns.has("package_name")) values.package_name = metadata.packageName;
    if (columns.has("package_version")) values.package_version = metadata.version;
    if (columns.has("version")) values.version = metadata.version;
    if (columns.has("api_version")) values.api_version = metadata.apiVersion;
    if (columns.has("categories")) values.categories = JSON.stringify(metadata.categories);
    if (columns.has("capabilities")) values.capabilities = JSON.stringify(metadata.capabilities);
    if (columns.has("manifest_json")) values.manifest_json = JSON.stringify(metadata.manifest);
    if (columns.has("package_path")) values.package_path = metadata.packagePath;
    if (columns.has("worker_entrypoint")) values.worker_entrypoint = metadata.entrypointPath;
    if (columns.has("ui_bundle_path")) values.ui_bundle_path = metadata.uiEntrypointPath;
    if (columns.has("display_name")) values.display_name = metadata.manifest.displayName ?? metadata.pluginKey;
    if (columns.has("description")) values.description = metadata.manifest.description ?? null;
    if (columns.has("author")) values.author = metadata.manifest.author ?? null;
    if (columns.has("config_schema")) {
      values.config_schema = JSON.stringify({
        manifest: metadata.manifest,
        packagePath: metadata.packagePath,
        uiEntrypointPath: metadata.uiEntrypointPath,
      });
    }
    if (columns.has("installed_at")) values.installed_at = now;
    if (columns.has("created_at")) values.created_at = now;
    if (columns.has("install_order")) {
      const maxOrder = db
        .prepare("SELECT MAX(install_order) as max_order FROM plugins")
        .get() as { max_order: number | null };
      values.install_order = (maxOrder.max_order ?? 0) + 1;
    }

    const filtered = Object.fromEntries(
      Object.entries(values).filter(([column]) => columns.has(column)),
    );
    insertRow(db, "plugins", filtered);
  }

  private updatePluginStatus(db: Database, pluginId: string, status: PluginStatus, lastError?: string | null) {
    const columns = tableColumns(db, "plugins");
    const values: Record<string, unknown> = {
      status,
      updated_at: nowEpoch(),
    };
    if (columns.has("last_error") && lastError !== undefined) {
      values.last_error = lastError;
    }

    const filtered = Object.fromEntries(
      Object.entries(values).filter(([column]) => columns.has(column)),
    );
    updateRowById(db, "plugins", pluginId, filtered);
  }

  private requirePluginRow(db: Database, idOrKey: string): Record<string, unknown> {
    const row = this.findPluginRow(db, idOrKey);
    if (!row) {
      throw new PluginRegistryError("NOT_FOUND", 404, "Plugin not found");
    }
    return row;
  }

  private findPluginRow(db: Database, idOrKey: string): Record<string, unknown> | null {
    const columns = tableColumns(db, "plugins");
    if (columns.has("plugin_key")) {
      return db
        .prepare("SELECT * FROM plugins WHERE id = ? OR plugin_key = ?")
        .get(idOrKey, idOrKey) as Record<string, unknown> | null;
    }

    return db
      .prepare("SELECT * FROM plugins WHERE id = ? OR global_id = ?")
      .get(idOrKey, idOrKey) as Record<string, unknown> | null;
  }

  private normalizePluginRow(row: Record<string, unknown>): StoredPlugin {
    const bundle = metadataBundle(row);
    const manifest = (bundle.manifest && typeof bundle.manifest === "object"
      ? bundle.manifest
      : parseJson<Record<string, unknown>>(row.manifest_json, {})) as Record<string, unknown>;
    const workerEntrypoint = typeof row.worker_entrypoint === "string" ? row.worker_entrypoint : null;
    const packagePath =
      (typeof row.package_path === "string" && row.package_path) ||
      (typeof bundle.packagePath === "string" && bundle.packagePath) ||
      (workerEntrypoint ? dirname(workerEntrypoint) : null);
    const pluginKey =
      (typeof row.plugin_key === "string" && row.plugin_key) ||
      (typeof row.global_id === "string" && row.global_id) ||
      (typeof manifest.id === "string" ? manifest.id : typeof manifest.name === "string" ? manifest.name : String(row.id));
    const version =
      (typeof row.version === "string" && row.version) ||
      (typeof row.package_version === "string" && row.package_version) ||
      (typeof manifest.version === "string" ? manifest.version : "0.0.0");

    return {
      id: String(row.id),
      pluginKey,
      packageName:
        (typeof row.package_name === "string" && row.package_name) ||
        (typeof row.global_id === "string" && row.global_id) ||
        pluginKey,
      version,
      apiVersion: safeNumber(row.api_version, safeNumber(manifest.apiVersion, 1)),
      categories: parseJson<string[]>(row.categories, []),
      capabilities: parseJson<string[]>(row.capabilities, parseJson<string[]>(manifest.capabilities, [])),
      manifestJson: {
        ...manifest,
        launchers: parseManifestLaunchers(manifest),
        ui: {
          ...(manifest.ui && typeof manifest.ui === "object" ? manifest.ui : {}),
          slots: parseManifestUiSlots(manifest),
          launchers: parseManifestUiLaunchers(manifest),
        },
      },
      status: statusFromRow(row.status),
      installOrder: row.install_order === null || row.install_order === undefined
        ? null
        : safeNumber(row.install_order, 0),
      packagePath,
      entrypointPath:
        (typeof row.worker_entrypoint === "string" && row.worker_entrypoint) ||
        (typeof manifest.entrypoint === "string" && packagePath ? `${packagePath}/${manifest.entrypoint}` : null),
      lastError: typeof row.last_error === "string" ? row.last_error : null,
      installedAt: row.installed_at === undefined
        ? safeNumber(row.created_at, 0) || null
        : safeNumber(row.installed_at, 0) || null,
      updatedAt: safeNumber(row.updated_at, 0) || null,
      displayName:
        (typeof row.display_name === "string" && row.display_name) ||
        (typeof manifest.displayName === "string" ? manifest.displayName : null),
      description:
        (typeof row.description === "string" && row.description) ||
        (typeof manifest.description === "string" ? manifest.description : null),
      author:
        (typeof row.author === "string" && row.author) ||
        (typeof manifest.author === "string" ? manifest.author : null),
    };
  }
}

export const pluginRegistryService = new PluginRegistryService();
