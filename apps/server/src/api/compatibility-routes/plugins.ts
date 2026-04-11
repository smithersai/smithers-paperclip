/**
 * Plugin management routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, basename, extname, isAbsolute, resolve } from "node:path";
import { homedir } from "node:os";
import { readdir, readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, nowEpoch, requireCompanyAccess } from "../helpers.js";
import { requireBoard } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";
import type { ServerConfig } from "../../config.js";
import { resolveConfig } from "../../config.js";
import {
  loadPluginFromDirectory,
  validatePluginManifest,
  PluginManifestValidationError,
} from "../../plugins/loader.js";
import { pluginRegistryService, PluginRegistryError, type StoredPlugin } from "../../plugins/registry.js";
import { resolvePluginUiAsset } from "../../plugins/ui-assets.js";
import { startWorkflowRun } from "../../workflows/run-service.js";

const requireFromModule = createRequire(import.meta.url);

type PluginUiContribution = {
  pluginId: string;
  pluginKey: string;
  displayName: string;
  version: string;
  updatedAt?: string;
  uiEntryFile: string;
  slots: Array<Record<string, unknown>>;
  launchers: Array<Record<string, unknown>>;
};

type BridgeErrorCode = "WORKER_UNAVAILABLE" | "CAPABILITY_DENIED" | "WORKER_ERROR" | "TIMEOUT" | "UNKNOWN";

type PluginStateScope = {
  scopeKind?: string;
  scopeId?: string;
  namespace?: string;
};

function pluginError(c: any, error: unknown) {
  if (error instanceof PluginRegistryError) {
    return httpError(c, error.status, error.code, error.message);
  }
  if (error instanceof PluginManifestValidationError) {
    return httpError(c, 400, error.code, error.message);
  }
  throw error;
}

function bridgeError(c: any, status: number, code: BridgeErrorCode, message: string, details?: unknown) {
  return c.json({ code, message, ...(details !== undefined ? { details } : {}) }, status);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasTable(db: ReturnType<typeof getSqlite>, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name: string } | undefined;
  return Boolean(row?.name);
}

function tableColumns(db: ReturnType<typeof getSqlite>, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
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

function statusAllowsRuntime(plugin: StoredPlugin): boolean {
  return plugin.status === "installed" || plugin.status === "ready";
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

function coerceJsonObject(value: unknown): Record<string, unknown> {
  return isObject(value) ? value : {};
}

function normalizedScope(scope?: PluginStateScope) {
  return {
    scopeKind: scope?.scopeKind ?? "plugin",
    scopeId: scope?.scopeId ?? "global",
    namespace: scope?.namespace ?? "default",
  };
}

function readPluginState(pluginId: string, stateKey: string, scope?: PluginStateScope): unknown {
  if (!stateKey || typeof stateKey !== "string") return null;
  const db = getSqlite();
  const normalized = normalizedScope(scope);
  const columns = tableColumns(db, "plugin_state");

  if (columns.has("state_key")) {
    const row = db
      .prepare(
        `SELECT value_json
         FROM plugin_state
         WHERE plugin_id = ? AND scope_kind = ? AND scope_id = ? AND namespace = ? AND state_key = ?`,
      )
      .get(pluginId, normalized.scopeKind, normalized.scopeId, normalized.namespace, stateKey) as
      | { value_json: string | null }
      | undefined;
    return row ? parseJson(row.value_json, null) : null;
  }

  const legacyScope = `${normalized.scopeKind}:${normalized.namespace}`;
  const row = db
    .prepare(
      `SELECT value
       FROM plugin_state
       WHERE plugin_id = ? AND scope = ? AND scope_id = ? AND key = ?`,
    )
    .get(pluginId, legacyScope, normalized.scopeId, stateKey) as { value: string | null } | undefined;
  return row ? parseJson(row.value, null) : null;
}

function writePluginState(pluginId: string, stateKey: string, value: unknown, scope?: PluginStateScope): void {
  if (!stateKey || typeof stateKey !== "string") {
    throw new PluginManifestValidationError("stateKey must be a non-empty string");
  }

  const db = getSqlite();
  const now = nowEpoch();
  const normalized = normalizedScope(scope);
  const columns = tableColumns(db, "plugin_state");
  const valueJson = JSON.stringify(value ?? null);

  if (columns.has("state_key")) {
    const existing = db
      .prepare(
        `SELECT id
         FROM plugin_state
         WHERE plugin_id = ? AND scope_kind = ? AND scope_id = ? AND namespace = ? AND state_key = ?`,
      )
      .get(pluginId, normalized.scopeKind, normalized.scopeId, normalized.namespace, stateKey) as
      | { id: string }
      | undefined;

    if (existing) {
      db.prepare("UPDATE plugin_state SET value_json = ?, updated_at = ? WHERE id = ?")
        .run(valueJson, now, existing.id);
      return;
    }

    db.prepare(
      `INSERT INTO plugin_state
       (id, plugin_id, scope_kind, scope_id, namespace, state_key, value_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      pluginId,
      normalized.scopeKind,
      normalized.scopeId,
      normalized.namespace,
      stateKey,
      valueJson,
      now,
    );
    return;
  }

  const legacyScope = `${normalized.scopeKind}:${normalized.namespace}`;
  const existing = db
    .prepare(
      `SELECT id
       FROM plugin_state
       WHERE plugin_id = ? AND scope = ? AND scope_id = ? AND key = ?`,
    )
    .get(pluginId, legacyScope, normalized.scopeId, stateKey) as { id: string } | undefined;

  if (existing) {
    db.prepare("UPDATE plugin_state SET value = ?, updated_at = ? WHERE id = ?")
      .run(valueJson, now, existing.id);
    return;
  }

  db.prepare(
    `INSERT INTO plugin_state
     (id, plugin_id, scope, scope_id, key, value, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), pluginId, legacyScope, normalized.scopeId, stateKey, valueJson, now, now);
}

function resolvePotentialPath(value: string): string {
  if (value.startsWith("~/")) {
    return resolve(homedir(), value.slice(2));
  }
  return isAbsolute(value) ? value : resolve(process.cwd(), value);
}

function looksLikeFilesystemPath(value: string): boolean {
  return (
    value.startsWith(".") ||
    value.startsWith("/") ||
    value.startsWith("~/") ||
    value.includes("/") ||
    value.includes("\\")
  );
}

async function resolvePluginInstallDirectory(body: any): Promise<{ packagePath: string; packageName?: string }> {
  const explicitPath = installPathFromBody(body);
  if (explicitPath) {
    return { packagePath: resolvePotentialPath(explicitPath), packageName: body?.packageName };
  }

  const packageName = typeof body?.packageName === "string" ? body.packageName.trim() : "";
  if (!packageName) {
    throw new PluginManifestValidationError("path or packageName is required");
  }

  const isLocalPath = body?.isLocalPath === true || looksLikeFilesystemPath(packageName);
  if (isLocalPath) {
    return {
      packagePath: resolvePotentialPath(packageName),
      packageName,
    };
  }

  try {
    const manifestPath = requireFromModule.resolve(`${packageName}/manifest.json`, {
      paths: [process.cwd()],
    });
    return { packagePath: dirname(manifestPath), packageName };
  } catch {
    // fall through
  }

  try {
    const packageJsonPath = requireFromModule.resolve(`${packageName}/package.json`, {
      paths: [process.cwd()],
    });
    const packagePath = dirname(packageJsonPath);
    const manifestPath = resolve(packagePath, "manifest.json");
    const manifestStat = await stat(manifestPath).catch(() => null);
    if (!manifestStat?.isFile()) {
      throw new PluginManifestValidationError(
        `Resolved package ${packageName}, but manifest.json is missing at ${manifestPath}`,
      );
    }
    return { packagePath, packageName };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new PluginManifestValidationError(`Could not resolve plugin package ${packageName}: ${message}`);
  }
}

async function listExamplePlugins() {
  const examplesRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../plugins/examples");
  const entries = await readdir(examplesRoot, { withFileTypes: true }).catch(() => []);
  const examples: Array<{
    packageName: string;
    pluginKey: string;
    displayName: string;
    description: string;
    localPath: string;
    tag: "example";
  }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const localPath = resolve(examplesRoot, entry.name);
    const manifestPath = resolve(localPath, "manifest.json");
    const manifestText = await readFile(manifestPath, "utf8").catch(() => null);
    if (!manifestText) continue;

    try {
      const manifest = validatePluginManifest(JSON.parse(manifestText));
      examples.push({
        packageName: manifest.name,
        pluginKey: manifest.id,
        displayName: manifest.displayName ?? manifest.id,
        description: manifest.description ?? "",
        localPath,
        tag: "example",
      });
    } catch {
      // ignore invalid example manifests
    }
  }

  examples.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return examples;
}

async function readWebhookPayload(req: any): Promise<Record<string, unknown>> {
  const text = await req.text().catch(() => "");
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return isObject(parsed) ? parsed : { value: parsed };
  } catch {
    return { rawBody: text };
  }
}

function manifestLaunchers(manifest: Record<string, unknown>): Array<Record<string, unknown>> {
  const top = Array.isArray(manifest.launchers) ? manifest.launchers : [];
  const ui = isObject(manifest.ui) ? manifest.ui : {};
  const uiLaunchers = Array.isArray(ui.launchers) ? ui.launchers : [];
  return [...top, ...uiLaunchers].filter((item) => isObject(item));
}

function manifestSlots(manifest: Record<string, unknown>): Array<Record<string, unknown>> {
  const ui = isObject(manifest.ui) ? manifest.ui : {};
  const slots = Array.isArray(ui.slots) ? ui.slots : [];
  return slots.filter((item) => isObject(item));
}

function manifestUiEntry(manifest: Record<string, unknown>): string | null {
  const entrypoints = isObject(manifest.entrypoints) ? manifest.entrypoints : {};
  const uiPath = typeof entrypoints.ui === "string" ? entrypoints.ui.trim() : "";
  if (!uiPath) return null;
  return uiPath;
}

function uiEntryFile(entry: string): string {
  if (extname(entry)) {
    return basename(entry);
  }
  return "index.js";
}

function normalizeUiContributions(plugins: StoredPlugin[]): PluginUiContribution[] {
  const rows: PluginUiContribution[] = [];

  for (const plugin of plugins) {
    if (!statusAllowsRuntime(plugin)) continue;
    const manifest = coerceJsonObject(plugin.manifestJson);
    const slots = manifestSlots(manifest);
    const launchers = manifestLaunchers(manifest);
    if (slots.length === 0 && launchers.length === 0) continue;

    const uiEntry = manifestUiEntry(manifest);
    if (!uiEntry) continue;

    rows.push({
      pluginId: plugin.id,
      pluginKey: plugin.pluginKey,
      displayName: plugin.displayName ?? plugin.pluginKey,
      version: plugin.version,
      ...(plugin.updatedAt ? { updatedAt: new Date(plugin.updatedAt * 1000).toISOString() } : {}),
      uiEntryFile: uiEntryFile(uiEntry),
      slots,
      launchers,
    });
  }

  return rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function ensurePluginRuntimeCallable(c: any, plugin: StoredPlugin): Response | null {
  if (!statusAllowsRuntime(plugin)) {
    return bridgeError(c, 409, "WORKER_UNAVAILABLE", `Plugin ${plugin.pluginKey} is ${plugin.status}`);
  }
  return null;
}

function ensureCapability(c: any, plugin: StoredPlugin, capability: string): Response | null {
  if (plugin.capabilities.includes(capability)) return null;
  return bridgeError(
    c,
    403,
    "CAPABILITY_DENIED",
    `Plugin ${plugin.pluginKey} lacks capability ${capability}`,
  );
}

function pluginDashboardJobRuns(pluginId: string) {
  const db = getSqlite();
  if (!hasTable(db, "plugin_job_runs")) return [];

  const rows = db
    .prepare(
      `SELECT *
       FROM plugin_job_runs
       WHERE plugin_id = ?
       ORDER BY created_at DESC
       LIMIT 10`,
    )
    .all(pluginId) as any[];

  return rows.map((row) => {
    const json = toJson(enrichRow(row, "pluginJobRun"));
    return {
      id: json.id,
      jobId: json.jobId,
      jobKey: json.jobKey ?? null,
      trigger: json.trigger ?? "manual",
      status: json.status ?? "unknown",
      durationMs: json.durationMs ?? json.duration ?? null,
      error: json.error ?? null,
      startedAt: json.startedAt ?? null,
      finishedAt: json.finishedAt ?? null,
      createdAt: json.createdAt,
      logs: json.logs ?? null,
    };
  });
}

function pluginDashboardWebhookDeliveries(pluginId: string) {
  const db = getSqlite();
  if (!hasTable(db, "plugin_webhook_deliveries")) return [];

  const rows = db
    .prepare(
      `SELECT *
       FROM plugin_webhook_deliveries
       WHERE plugin_id = ?
       ORDER BY created_at DESC
       LIMIT 10`,
    )
    .all(pluginId) as any[];

  return rows.map((row) => {
    const json = toJson(enrichRow(row, "pluginWebhookDelivery"));
    return {
      id: json.id,
      webhookKey: json.webhookKey ?? json.webhookId ?? "unknown",
      status: json.status ?? "unknown",
      durationMs: json.durationMs ?? json.duration ?? null,
      error: json.error ?? null,
      startedAt: json.startedAt ?? null,
      finishedAt: json.finishedAt ?? null,
      createdAt: json.createdAt,
    };
  });
}

function pluginDashboard(plugin: StoredPlugin, health: any) {
  return {
    pluginId: plugin.id,
    worker: null,
    recentJobRuns: pluginDashboardJobRuns(plugin.id),
    recentWebhookDeliveries: pluginDashboardWebhookDeliveries(plugin.id),
    health,
    checkedAt: new Date().toISOString(),
  };
}

function validateConfigAgainstSchema(schema: unknown, value: unknown, path = "config"): string[] {
  const errors: string[] = [];
  if (!isObject(schema)) return errors;

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push(`${path} must be one of: ${schema.enum.join(", ")}`);
    return errors;
  }

  const type = schema.type;
  if (type === "object") {
    if (!isObject(value)) {
      errors.push(`${path} must be an object`);
      return errors;
    }
    const properties = isObject(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required.filter((item) => typeof item === "string") as string[] : [];

    for (const key of required) {
      if (!(key in value)) {
        errors.push(`${path}.${key} is required`);
      }
    }

    for (const [key, propertySchema] of Object.entries(properties)) {
      if (!(key in value)) continue;
      errors.push(...validateConfigAgainstSchema(propertySchema, (value as Record<string, unknown>)[key], `${path}.${key}`));
    }

    return errors;
  }

  if (type === "array") {
    if (!Array.isArray(value)) {
      errors.push(`${path} must be an array`);
      return errors;
    }
    if (schema.items) {
      value.forEach((item, index) => {
        errors.push(...validateConfigAgainstSchema(schema.items, item, `${path}[${index}]`));
      });
    }
    return errors;
  }

  if (type === "string" && typeof value !== "string") {
    errors.push(`${path} must be a string`);
    return errors;
  }
  if (type === "number" && typeof value !== "number") {
    errors.push(`${path} must be a number`);
    return errors;
  }
  if (type === "integer" && (!Number.isInteger(value) || typeof value !== "number")) {
    errors.push(`${path} must be an integer`);
    return errors;
  }
  if (type === "boolean" && typeof value !== "boolean") {
    errors.push(`${path} must be a boolean`);
    return errors;
  }

  return errors;
}

function pluginManifestObject(plugin: StoredPlugin): Record<string, unknown> {
  return coerceJsonObject(plugin.manifestJson);
}

function pluginConfigSchema(plugin: StoredPlugin): Record<string, unknown> | null {
  const manifest = pluginManifestObject(plugin);
  const schema = manifest.instanceConfigSchema;
  return isObject(schema) ? schema : null;
}

function pluginJobs(pluginId: string) {
  const db = getSqlite();
  if (!hasTable(db, "plugin_jobs")) return [];
  const rows = db
    .prepare("SELECT * FROM plugin_jobs WHERE plugin_id = ? ORDER BY created_at ASC")
    .all(pluginId) as any[];
  return rows.map((row) => toJson(enrichRow(row, "pluginJob")));
}

function pluginWebhooks(pluginId: string) {
  const db = getSqlite();
  if (!hasTable(db, "plugin_webhooks")) return [];
  const rows = db
    .prepare("SELECT * FROM plugin_webhooks WHERE plugin_id = ? ORDER BY created_at ASC")
    .all(pluginId) as any[];
  return rows.map((row) => toJson(enrichRow(row, "pluginWebhook")));
}

function matchPluginJob(pluginId: string, jobKey: string): Record<string, unknown> | null {
  const db = getSqlite();
  if (!hasTable(db, "plugin_jobs")) return null;
  const columns = tableColumns(db, "plugin_jobs");
  if (columns.has("job_key")) {
    const row = db
      .prepare("SELECT * FROM plugin_jobs WHERE plugin_id = ? AND job_key = ?")
      .get(pluginId, jobKey) as Record<string, unknown> | undefined;
    return row ?? null;
  }
  const row = db
    .prepare("SELECT * FROM plugin_jobs WHERE plugin_id = ? AND name = ?")
    .get(pluginId, jobKey) as Record<string, unknown> | undefined;
  return row ?? null;
}

function resolveWebhookKey(webhookRow: Record<string, unknown>): string {
  if (typeof webhookRow.endpoint_key === "string" && webhookRow.endpoint_key) return webhookRow.endpoint_key;
  if (typeof webhookRow.name === "string" && webhookRow.name) return webhookRow.name;
  if (typeof webhookRow.id === "string" && webhookRow.id) return webhookRow.id;
  return "unknown";
}

function matchPluginWebhook(pluginId: string, endpointKey: string): Record<string, unknown> | null {
  const db = getSqlite();
  if (!hasTable(db, "plugin_webhooks")) return null;
  const columns = tableColumns(db, "plugin_webhooks");
  if (columns.has("endpoint_key")) {
    const row = db
      .prepare("SELECT * FROM plugin_webhooks WHERE plugin_id = ? AND endpoint_key = ?")
      .get(pluginId, endpointKey) as Record<string, unknown> | undefined;
    return row ?? null;
  }
  const row = db
    .prepare("SELECT * FROM plugin_webhooks WHERE plugin_id = ? AND name = ?")
    .get(pluginId, endpointKey) as Record<string, unknown> | undefined;
  return row ?? null;
}

function workflowAuth(c: any) {
  const actor = c.get("actor") as { type?: string; id?: string; companyIds?: string[] } | undefined;
  if (!actor) return undefined;
  return {
    actorType: actor.type ?? "none",
    actorId: actor.id ?? null,
    companyIds: actor.companyIds ?? [],
  };
}

function configForWorkflows(explicit?: ServerConfig): ServerConfig {
  return explicit ?? resolveConfig();
}

export function pluginRoutes(config?: ServerConfig) {
  const app = new Hono<AppEnv>();

  // Plugin management is instance-level and was unauthenticated; require board access.
  app.use("*", requireBoard());

  // GET /_plugins/:pluginId/ui/* — API-scoped alias for plugin UI assets
  app.get("/_plugins/:pluginId/ui/*", async (c) => {
    const pluginId = c.req.param("pluginId") as string;
    const assetPath = c.req.param("*") ?? "";
    const resolved = await resolvePluginUiAsset(pluginId, assetPath);
    if (!resolved.ok) {
      return httpError(c, resolved.status, resolved.code, resolved.message);
    }

    return new Response(Bun.file(resolved.filePath), {
      headers: {
        "Content-Type": resolved.contentType,
        "Cache-Control": "public, max-age=60",
      },
    });
  });

  // GET /plugins — list plugins
  app.get("/plugins", (c) => {
    const db = getSqlite();
    return c.json(pluginRegistryService.listPlugins(db));
  });

  // GET /plugins/examples — bundled example plugin manifests
  app.get("/plugins/examples", async (c) => {
    const examples = await listExamplePlugins();
    return c.json(examples);
  });

  // GET /plugins/ui-contributions — normalized UI contributions from active plugins
  app.get("/plugins/ui-contributions", (c) => {
    const db = getSqlite();
    const plugins = pluginRegistryService.listPlugins(db);
    return c.json(normalizeUiContributions(plugins));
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

  // POST /plugins/install — install from local path or npm package
  app.post("/plugins/install", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();

    try {
      const target = await resolvePluginInstallDirectory(body);
      const loaded = await loadPluginFromDirectory(target.packagePath, {
        packageName: target.packageName,
      });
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

  // POST /plugins/:id/upgrade — set upgrade pending lifecycle marker
  app.post("/plugins/:id/upgrade", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }
    db.prepare("UPDATE plugins SET status = ?, updated_at = ? WHERE id = ?")
      .run("upgrade_pending", nowEpoch(), plugin.id);
    return c.json({ ok: true, status: "upgrade_pending" });
  });

  // GET /plugins/:id/health — health check
  app.get("/plugins/:id/health", async (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    try {
      const health = await pluginRegistryService.getPluginHealth(db, id);
      return c.json({
        pluginId: health.pluginId,
        status: health.status,
        healthy: health.healthy,
        checks: [
          {
            name: "worker",
            passed: health.workerAlive,
            ...(health.workerAlive ? {} : { message: "Plugin runtime is not active" }),
          },
          {
            name: "tools",
            passed: health.enabledToolCount >= 0,
          },
        ],
        lastError: health.lastError ?? undefined,
      });
    } catch (error) {
      return pluginError(c, error);
    }
  });

  // GET /plugins/:id/dashboard — runtime dashboard summary
  app.get("/plugins/:id/dashboard", async (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    try {
      const health = await pluginRegistryService.getPluginHealth(db, plugin.id);
      return c.json(
        pluginDashboard(plugin, {
          pluginId: health.pluginId,
          status: health.status,
          healthy: health.healthy,
          checks: [
            {
              name: "worker",
              passed: health.workerAlive,
              ...(health.workerAlive ? {} : { message: "Plugin runtime is not active" }),
            },
          ],
          lastError: health.lastError ?? undefined,
        }),
      );
    } catch (error) {
      return pluginError(c, error);
    }
  });

  // GET /plugins/:id/logs — recent plugin run logs
  app.get("/plugins/:id/logs", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const rows = pluginDashboardJobRuns(plugin.id).map((run) => ({
      id: run.id,
      pluginId: plugin.id,
      level: run.status === "failed" ? "error" : "info",
      message: run.error ?? `${run.status} ${run.jobKey ?? run.jobId}`,
      meta: {
        trigger: run.trigger,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        logs: run.logs,
      },
      createdAt: run.createdAt,
    }));
    return c.json(rows);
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

  // GET /plugins/:id/jobs — list plugin jobs
  app.get("/plugins/:id/jobs", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }
    return c.json(pluginJobs(plugin.id));
  });

  // GET /plugins/:id/webhooks — list plugin webhook declarations
  app.get("/plugins/:id/webhooks", (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }
    return c.json(pluginWebhooks(plugin.id));
  });

  // POST /plugins/:id/jobs/:jobKey/run — invoke plugin.job workflow manually
  app.post("/plugins/:id/jobs/:jobKey/run", async (c) => {
    const id = c.req.param("id") as string;
    const jobKey = c.req.param("jobKey") as string;
    const db = getSqlite();

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }
    const callable = ensurePluginRuntimeCallable(c, plugin);
    if (callable) return callable;

    const capErr = ensureCapability(c, plugin, "jobs.schedule");
    if (capErr) return capErr;

    const job = matchPluginJob(plugin.id, jobKey);
    if (!job) {
      return httpError(c, 404, "NOT_FOUND", "Plugin job not found");
    }

    const runId = randomUUID();
    const workflowRunId = `plugin.job:${plugin.id}:${jobKey}:${runId}`;

    try {
      await startWorkflowRun(configForWorkflows(config), {
        workflow: "plugin.job",
        runId: workflowRunId,
        auth: workflowAuth(c),
        input: {
          pluginId: plugin.id,
          pluginKey: plugin.pluginKey,
          jobKey,
          trigger: "manual",
          requestedAt: nowEpoch(),
          metadata: { invokedFrom: "api" },
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return httpError(c, 502, "GATEWAY_ERROR", message);
    }

    const created = getSqlite()
      .prepare("SELECT * FROM plugin_job_runs WHERE plugin_id = ? ORDER BY created_at DESC LIMIT 1")
      .get(plugin.id);
    return c.json(created ? toJson(enrichRow(created, "pluginJobRun")) : { runId: workflowRunId }, 202);
  });

  // POST /plugins/:id/webhooks/:endpointKey — invoke plugin.webhook workflow
  app.post("/plugins/:id/webhooks/:endpointKey", async (c) => {
    const id = c.req.param("id") as string;
    const endpointKey = c.req.param("endpointKey") as string;
    const db = getSqlite();

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }
    const callable = ensurePluginRuntimeCallable(c, plugin);
    if (callable) return callable;

    const capErr = ensureCapability(c, plugin, "webhooks.receive");
    if (capErr) return capErr;

    const webhook = matchPluginWebhook(plugin.id, endpointKey);
    if (!webhook) {
      return httpError(c, 404, "NOT_FOUND", "Plugin webhook not found");
    }

    const headers = Object.fromEntries(c.req.raw.headers.entries());
    const body = await readWebhookPayload(c.req);

    const deliveryId = randomUUID();
    const workflowRunId = `plugin.webhook:${plugin.id}:${endpointKey}:${deliveryId}`;

    try {
      await startWorkflowRun(configForWorkflows(config), {
        workflow: "plugin.webhook",
        runId: workflowRunId,
        auth: workflowAuth(c),
        input: {
          deliveryId,
          pluginId: plugin.id,
          pluginKey: plugin.pluginKey,
          endpointKey: resolveWebhookKey(webhook),
          payload: body,
          headers,
          requestedAt: nowEpoch(),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return httpError(c, 502, "GATEWAY_ERROR", message);
    }

    const created = getSqlite()
      .prepare("SELECT * FROM plugin_webhook_deliveries WHERE id = ?")
      .get(deliveryId);
    return c.json(created ? toJson(enrichRow(created, "pluginWebhookDelivery")) : { deliveryId }, 202);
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
      return c.json(null);
    }

    const configValue = columns.has("config_json") ? config.config_json : config.value;
    return c.json({
      id: config.id,
      pluginId: plugin.id,
      configJson: typeof configValue === "string"
        ? parseJson(configValue, {})
        : configValue ?? {},
      lastError: config.last_error ?? null,
      createdAt: config.created_at,
      updatedAt: config.updated_at,
    });
  });

  // POST /plugins/:id/config/test — validate config against schema without persisting
  app.post("/plugins/:id/config/test", async (c) => {
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const body = await c.req.json().catch(() => ({}));

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const schema = pluginConfigSchema(plugin);
    const configJson = coerceJsonObject((body as any).configJson ?? body);

    if (!schema) {
      return c.json({ valid: true });
    }

    const errors = validateConfigAgainstSchema(schema, configJson);
    if (errors.length > 0) {
      return c.json({ valid: false, message: errors[0] }, 400);
    }

    return c.json({ valid: true });
  });

  // POST /plugins/:id/config — save config
  app.post("/plugins/:id/config", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return httpError(c, 404, "NOT_FOUND", "Plugin not found");
    }

    const schema = pluginConfigSchema(plugin);
    const configJsonPayload = coerceJsonObject((body as any).configJson ?? body);
    if (schema) {
      const errors = validateConfigAgainstSchema(schema, configJsonPayload);
      if (errors.length > 0) {
        return httpError(c, 400, "VALIDATION", errors[0] ?? "Invalid plugin config");
      }
    }

    const now = nowEpoch();
    const configJson = JSON.stringify(configJsonPayload);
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

    const created = columns.has("config_json")
      ? db.prepare("SELECT * FROM plugin_configs WHERE plugin_id = ?").get(plugin.id)
      : db.prepare("SELECT * FROM plugin_configs WHERE plugin_id = ? AND key = ?").get(plugin.id, "default");

    return c.json({
      id: (created as any)?.id ?? null,
      pluginId: plugin.id,
      configJson: configJsonPayload,
      lastError: (created as any)?.last_error ?? null,
      createdAt: (created as any)?.created_at ?? now,
      updatedAt: now,
    });
  });

  // POST /plugins/:id/data/:key — plugin bridge host data handlers
  app.post("/plugins/:id/data/:key", async (c) => {
    const id = c.req.param("id") as string;
    const key = c.req.param("key") as string;
    const body = await c.req.json().catch(() => ({}));
    const params = isObject((body as any).params) ? (body as any).params : {};
    const companyId = typeof (body as any).companyId === "string" ? (body as any).companyId : null;
    const db = getSqlite();

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return bridgeError(c, 404, "WORKER_ERROR", "Plugin not found");
    }

    const callable = ensurePluginRuntimeCallable(c, plugin);
    if (callable) return callable;

    if (companyId) {
      const accessError = requireCompanyAccess(c, companyId);
      if (accessError) return accessError;
    }

    if (key === "companies.list") {
      const capErr = ensureCapability(c, plugin, "companies.read");
      if (capErr) return capErr;
      const rows = db.prepare("SELECT * FROM companies ORDER BY created_at DESC").all();
      return c.json({ data: rows.map((row) => toJson(enrichRow(row, "company"))) });
    }

    if (key === "issues.list") {
      const capErr = ensureCapability(c, plugin, "issues.read");
      if (capErr) return capErr;
      if (!companyId) {
        return bridgeError(c, 400, "WORKER_ERROR", "companyId is required for issues.list");
      }
      const limit = typeof params.limit === "number" ? Math.max(1, Math.min(200, Math.floor(params.limit))) : 25;
      const rows = db
        .prepare("SELECT * FROM issues WHERE company_id = ? ORDER BY created_at DESC LIMIT ?")
        .all(companyId, limit);
      return c.json({ data: rows.map((row) => toJson(enrichRow(row, "issue"))) });
    }

    if (key === "plugin.jobs") {
      const capErr = ensureCapability(c, plugin, "jobs.schedule");
      if (capErr) return capErr;
      return c.json({ data: pluginJobs(plugin.id) });
    }

    if (key === "plugin.webhooks") {
      const capErr = ensureCapability(c, plugin, "webhooks.receive");
      if (capErr) return capErr;
      return c.json({ data: pluginWebhooks(plugin.id) });
    }

    if (key === "plugin.state") {
      const capErr = ensureCapability(c, plugin, "plugin.state.read");
      if (capErr) return capErr;
      const stateKey = typeof params.stateKey === "string" ? params.stateKey : "default";
      return c.json({
        data: readPluginState(plugin.id, stateKey, {
          scopeKind: typeof params.scopeKind === "string" ? params.scopeKind : undefined,
          scopeId: typeof params.scopeId === "string" ? params.scopeId : undefined,
          namespace: typeof params.namespace === "string" ? params.namespace : undefined,
        }),
      });
    }

    return bridgeError(c, 404, "WORKER_ERROR", `Unknown plugin data key: ${key}`);
  });

  // POST /plugins/:id/actions/:key — plugin bridge host action handlers
  app.post("/plugins/:id/actions/:key", async (c) => {
    const id = c.req.param("id") as string;
    const key = c.req.param("key") as string;
    const body = await c.req.json().catch(() => ({}));
    const params = isObject((body as any).params) ? (body as any).params : {};
    const companyId = typeof (body as any).companyId === "string" ? (body as any).companyId : null;
    const db = getSqlite();

    const plugin = pluginRegistryService.getPlugin(db, id);
    if (!plugin) {
      return bridgeError(c, 404, "WORKER_ERROR", "Plugin not found");
    }

    const callable = ensurePluginRuntimeCallable(c, plugin);
    if (callable) return callable;

    if (companyId) {
      const accessError = requireCompanyAccess(c, companyId);
      if (accessError) return accessError;
    }

    if (key === "plugin.state.write") {
      const capErr = ensureCapability(c, plugin, "plugin.state.write");
      if (capErr) return capErr;
      const stateKey = typeof params.stateKey === "string" ? params.stateKey : "default";
      writePluginState(
        plugin.id,
        stateKey,
        params.value,
        {
          scopeKind: typeof params.scopeKind === "string" ? params.scopeKind : undefined,
          scopeId: typeof params.scopeId === "string" ? params.scopeId : undefined,
          namespace: typeof params.namespace === "string" ? params.namespace : undefined,
        },
      );
      return c.json({ data: { ok: true } });
    }

    if (key === "issues.create") {
      const capErr = ensureCapability(c, plugin, "issues.create");
      if (capErr) return capErr;
      if (!companyId) {
        return bridgeError(c, 400, "WORKER_ERROR", "companyId is required for issues.create");
      }

      const company = db.prepare("SELECT id, issue_prefix, issue_counter FROM companies WHERE id = ?").get(companyId) as any;
      if (!company) {
        return bridgeError(c, 404, "WORKER_ERROR", "Company not found");
      }

      const now = nowEpoch();
      db.prepare("UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ?")
        .run(now, companyId);
      const companyAfter = db.prepare("SELECT issue_prefix, issue_counter FROM companies WHERE id = ?").get(companyId) as any;
      const issueNumber = Number(companyAfter.issue_counter ?? 0);
      const identifier = `${companyAfter.issue_prefix ?? "PC"}-${issueNumber}`;

      const issueId = randomUUID();
      db.prepare(
        `INSERT INTO issues (
          id, company_id, title, description, status, priority,
          issue_number, identifier, origin_kind, request_depth, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'backlog', 'medium', ?, ?, 'manual', 0, ?, ?)`,
      ).run(
        issueId,
        companyId,
        typeof params.title === "string" && params.title.trim() ? params.title.trim() : "Plugin issue",
        typeof params.description === "string" ? params.description : null,
        issueNumber,
        identifier,
        now,
        now,
      );

      const created = db.prepare("SELECT * FROM issues WHERE id = ?").get(issueId);
      return c.json({ data: toJson(enrichRow(created, "issue")) });
    }

    if (key === "jobs.run") {
      const capErr = ensureCapability(c, plugin, "jobs.schedule");
      if (capErr) return capErr;
      const jobKey = typeof params.jobKey === "string" ? params.jobKey : "";
      if (!jobKey) {
        return bridgeError(c, 400, "WORKER_ERROR", "params.jobKey is required");
      }

      const job = matchPluginJob(plugin.id, jobKey);
      if (!job) {
        return bridgeError(c, 404, "WORKER_ERROR", "Plugin job not found");
      }

      const runId = `plugin.job:${plugin.id}:${jobKey}:${randomUUID()}`;
      try {
        await startWorkflowRun(configForWorkflows(config), {
          workflow: "plugin.job",
          runId,
          auth: workflowAuth(c),
          input: {
            pluginId: plugin.id,
            pluginKey: plugin.pluginKey,
            jobKey,
            trigger: "manual",
            requestedAt: nowEpoch(),
            metadata: { invokedFrom: "plugin.bridge" },
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return bridgeError(c, 502, "WORKER_ERROR", message);
      }

      return c.json({ data: { runId } });
    }

    return bridgeError(c, 404, "WORKER_ERROR", `Unknown plugin action key: ${key}`);
  });

  return app;
}
