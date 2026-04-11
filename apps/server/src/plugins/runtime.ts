import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { getSqlite } from "../domain/db/client.js";
import type { LoadedPlugin, PluginToolManifest } from "./loader.js";
import { loadPluginFromDirectory } from "./loader.js";
import { executePluginTool } from "./sandbox.js";
import { pluginRegistryService } from "./registry.js";

export type PluginJobTrigger = "schedule" | "manual" | "retry";

export type PluginJobExecutionInput = {
  pluginId: string;
  jobKey: string;
  trigger: PluginJobTrigger;
  metadata?: Record<string, unknown>;
  runId?: string;
};

export type PluginWebhookExecutionInput = {
  deliveryId?: string;
  pluginId: string;
  endpointKey: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
  metadata?: Record<string, unknown>;
};

export type PluginExecutionResult = {
  status: "succeeded" | "failed";
  durationMs: number;
  error: string | null;
  logs: string[];
  result?: unknown;
  runId?: string;
  deliveryId?: string;
};

type Db = ReturnType<typeof getSqlite>;

function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

function safeJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function tableColumns(db: Db, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function hasTable(db: Db, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name: string } | undefined;
  return Boolean(row?.name);
}

function manifestFromPlugin(plugin: ReturnType<typeof pluginRegistryService.getPlugin>): Record<string, unknown> {
  return plugin?.manifestJson && typeof plugin.manifestJson === "object"
    ? plugin.manifestJson
    : {};
}

function manifestJobs(manifest: Record<string, unknown>): Array<Record<string, unknown>> {
  return Array.isArray(manifest.jobs)
    ? manifest.jobs.filter((job) => isObject(job)) as Array<Record<string, unknown>>
    : [];
}

function manifestWebhooks(manifest: Record<string, unknown>): Array<Record<string, unknown>> {
  return Array.isArray(manifest.webhooks)
    ? manifest.webhooks.filter((webhook) => isObject(webhook)) as Array<Record<string, unknown>>
    : [];
}

function assertPluginCallable(plugin: NonNullable<ReturnType<typeof pluginRegistryService.getPlugin>>) {
  if (plugin.status !== "installed" && plugin.status !== "ready") {
    throw new Error(`Plugin ${plugin.pluginKey} is ${plugin.status}`);
  }
}

function assertCapability(plugin: NonNullable<ReturnType<typeof pluginRegistryService.getPlugin>>, capability: string) {
  if (!plugin.capabilities.includes(capability)) {
    throw new Error(`Plugin ${plugin.pluginKey} lacks capability ${capability}`);
  }
}

function findJobDeclaration(manifest: Record<string, unknown>, jobKey: string): Record<string, unknown> | null {
  for (const job of manifestJobs(manifest)) {
    if (typeof job.jobKey === "string" && job.jobKey === jobKey) {
      return job;
    }
  }
  return null;
}

function findWebhookDeclaration(manifest: Record<string, unknown>, endpointKey: string): Record<string, unknown> | null {
  for (const webhook of manifestWebhooks(manifest)) {
    if (typeof webhook.endpointKey === "string" && webhook.endpointKey === endpointKey) {
      return webhook;
    }
  }
  return null;
}

function ensurePluginJobRow(db: Db, pluginId: string, jobKey: string, schedule?: string | null): string {
  if (!hasTable(db, "plugin_jobs")) {
    throw new Error("plugin_jobs table is not available");
  }

  const columns = tableColumns(db, "plugin_jobs");
  const row = columns.has("job_key")
    ? db
        .prepare("SELECT id FROM plugin_jobs WHERE plugin_id = ? AND job_key = ?")
        .get(pluginId, jobKey) as { id: string } | undefined
    : db
        .prepare("SELECT id FROM plugin_jobs WHERE plugin_id = ? AND name = ?")
        .get(pluginId, jobKey) as { id: string } | undefined;
  if (row?.id) return row.id;

  const now = nowEpoch();
  const id = randomUUID();
  const insert: Record<string, unknown> = {
    id,
    plugin_id: pluginId,
    status: "active",
    updated_at: now,
  };
  if (columns.has("job_key")) insert.job_key = jobKey;
  if (columns.has("name")) insert.name = jobKey;
  if (columns.has("schedule")) insert.schedule = schedule ?? "* * * * *";
  if (columns.has("created_at")) insert.created_at = now;
  if (columns.has("next_run_at")) insert.next_run_at = now;

  const fields = Object.keys(insert).filter((field) => columns.has(field));
  const placeholders = fields.map(() => "?").join(", ");
  const statement = db.prepare(`INSERT INTO plugin_jobs (${fields.map((field) => `"${field}"`).join(", ")}) VALUES (${placeholders})`);
  (statement.run as (...args: any[]) => unknown)(...fields.map((field) => insert[field]));
  return id;
}

function ensurePluginWebhookRow(db: Db, pluginId: string, endpointKey: string): string {
  if (!hasTable(db, "plugin_webhooks")) {
    throw new Error("plugin_webhooks table is not available");
  }

  const columns = tableColumns(db, "plugin_webhooks");
  const row = columns.has("endpoint_key")
    ? db
        .prepare("SELECT id FROM plugin_webhooks WHERE plugin_id = ? AND endpoint_key = ?")
        .get(pluginId, endpointKey) as { id: string } | undefined
    : db
        .prepare("SELECT id FROM plugin_webhooks WHERE plugin_id = ? AND name = ?")
        .get(pluginId, endpointKey) as { id: string } | undefined;
  if (row?.id) return row.id;

  const id = randomUUID();
  const now = nowEpoch();
  const insert: Record<string, unknown> = {
    id,
    plugin_id: pluginId,
    status: "active",
    updated_at: now,
  };
  if (columns.has("endpoint_key")) insert.endpoint_key = endpointKey;
  if (columns.has("name")) insert.name = endpointKey;
  if (columns.has("created_at")) insert.created_at = now;

  const fields = Object.keys(insert).filter((field) => columns.has(field));
  const statement = db.prepare(
    `INSERT INTO plugin_webhooks (${fields.map((field) => `"${field}"`).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`,
  );
  (statement.run as (...args: any[]) => unknown)(...fields.map((field) => insert[field]));
  return id;
}

function insertPluginJobRun(db: Db, input: {
  runId: string;
  jobId: string;
  pluginId: string;
  trigger: PluginJobTrigger;
  startedAt: number;
  status?: string;
}) {
  if (!hasTable(db, "plugin_job_runs")) {
    throw new Error("plugin_job_runs table is not available");
  }

  const columns = tableColumns(db, "plugin_job_runs");
  const row: Record<string, unknown> = {
    id: input.runId,
    job_id: input.jobId,
    plugin_id: input.pluginId,
    status: input.status ?? "running",
    started_at: input.startedAt,
    created_at: input.startedAt,
  };
  if (columns.has("trigger")) row.trigger = input.trigger;
  if (columns.has("duration_ms")) row.duration_ms = null;
  if (columns.has("duration")) row.duration = null;
  if (columns.has("logs")) row.logs = JSON.stringify([]);
  if (columns.has("result")) row.result = JSON.stringify(null);

  const fields = Object.keys(row).filter((field) => columns.has(field));
  const statement = db.prepare(
    `INSERT OR REPLACE INTO plugin_job_runs (${fields.map((field) => `"${field}"`).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`,
  );
  (statement.run as (...args: any[]) => unknown)(...fields.map((field) => row[field]));
}

function updatePluginJobRun(db: Db, runId: string, patch: {
  status: string;
  durationMs: number;
  error: string | null;
  logs: string[];
  result?: unknown;
  finishedAt: number;
}) {
  const columns = tableColumns(db, "plugin_job_runs");
  const values: Record<string, unknown> = {
    status: patch.status,
    error: patch.error,
    finished_at: patch.finishedAt,
  };
  if (columns.has("duration_ms")) values.duration_ms = patch.durationMs;
  if (columns.has("duration")) values.duration = patch.durationMs;
  if (columns.has("logs")) values.logs = JSON.stringify(patch.logs);
  if (columns.has("result")) values.result = JSON.stringify(patch.result ?? null);

  const fields = Object.keys(values).filter((field) => columns.has(field));
  if (fields.length === 0) return;
  const statement = db.prepare(
    `UPDATE plugin_job_runs SET ${fields.map((field) => `"${field}" = ?`).join(", ")} WHERE id = ?`,
  );
  (statement.run as (...args: any[]) => unknown)(...fields.map((field) => values[field]), runId);
}

function touchPluginJob(db: Db, jobId: string, finishedAt: number) {
  const columns = tableColumns(db, "plugin_jobs");
  const values: Record<string, unknown> = {
    updated_at: finishedAt,
  };
  if (columns.has("last_run_at")) values.last_run_at = finishedAt;
  if (columns.has("next_run_at")) values.next_run_at = finishedAt + 60;
  const fields = Object.keys(values).filter((field) => columns.has(field));
  if (fields.length === 0) return;
  const statement = db.prepare(
    `UPDATE plugin_jobs SET ${fields.map((field) => `"${field}" = ?`).join(", ")} WHERE id = ?`,
  );
  (statement.run as (...args: any[]) => unknown)(...fields.map((field) => values[field]), jobId);
}

function insertWebhookDelivery(db: Db, input: {
  deliveryId: string;
  pluginId: string;
  webhookRowId: string;
  endpointKey: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
  startedAt: number;
}) {
  if (!hasTable(db, "plugin_webhook_deliveries")) {
    throw new Error("plugin_webhook_deliveries table is not available");
  }

  const columns = tableColumns(db, "plugin_webhook_deliveries");
  const row: Record<string, unknown> = {
    id: input.deliveryId,
    plugin_id: input.pluginId,
    status: "pending",
    created_at: input.startedAt,
  };

  if (columns.has("webhook_key")) row.webhook_key = input.endpointKey;
  if (columns.has("webhook_id")) row.webhook_id = input.webhookRowId;
  if (columns.has("payload")) row.payload = JSON.stringify(input.payload);
  if (columns.has("headers")) row.headers = JSON.stringify(input.headers);
  if (columns.has("started_at")) row.started_at = input.startedAt;
  if (columns.has("duration_ms")) row.duration_ms = null;
  if (columns.has("duration")) row.duration = null;

  const fields = Object.keys(row).filter((field) => columns.has(field));
  const statement = db.prepare(
    `INSERT OR REPLACE INTO plugin_webhook_deliveries (${fields.map((field) => `"${field}"`).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`,
  );
  (statement.run as (...args: any[]) => unknown)(...fields.map((field) => row[field]));
}

function updateWebhookDelivery(db: Db, deliveryId: string, patch: {
  status: "success" | "failed";
  durationMs: number;
  error: string | null;
  finishedAt: number;
}) {
  const columns = tableColumns(db, "plugin_webhook_deliveries");
  const values: Record<string, unknown> = {
    status: patch.status,
    error: patch.error,
  };
  if (columns.has("duration_ms")) values.duration_ms = patch.durationMs;
  if (columns.has("duration")) values.duration = patch.durationMs;
  if (columns.has("finished_at")) values.finished_at = patch.finishedAt;

  const fields = Object.keys(values).filter((field) => columns.has(field));
  if (fields.length === 0) return;
  const statement = db.prepare(
    `UPDATE plugin_webhook_deliveries SET ${fields.map((field) => `"${field}" = ?`).join(", ")} WHERE id = ?`,
  );
  (statement.run as (...args: any[]) => unknown)(...fields.map((field) => values[field]), deliveryId);
}

function pickToolForJob(loaded: LoadedPlugin, jobKey: string): PluginToolManifest | null {
  return loaded.metadata.manifest.tools.find((tool) =>
    tool.name === jobKey || tool.name === `plugin.job.${jobKey}`,
  ) ?? null;
}

function pickToolForWebhook(loaded: LoadedPlugin, endpointKey: string): PluginToolManifest | null {
  return loaded.metadata.manifest.tools.find((tool) =>
    tool.name === endpointKey || tool.name === `plugin.webhook.${endpointKey}`,
  ) ?? null;
}

function slugForExport(key: string): string {
  return key.replace(/[^a-zA-Z0-9_]/g, "_");
}

function resolveEntrypointHandler(moduleExports: Record<string, unknown>, candidates: string[]) {
  const defaultExport = isObject(moduleExports.default) ? moduleExports.default : {};
  const jobs = isObject(moduleExports.jobs) ? moduleExports.jobs : {};
  const defaultJobs = isObject((defaultExport as any).jobs) ? (defaultExport as any).jobs : {};
  const webhooks = isObject(moduleExports.webhooks) ? moduleExports.webhooks : {};
  const defaultWebhooks = isObject((defaultExport as any).webhooks) ? (defaultExport as any).webhooks : {};

  const allCandidates: unknown[] = [];
  for (const candidate of candidates) {
    allCandidates.push(moduleExports[candidate]);
    allCandidates.push(defaultExport[candidate]);
    allCandidates.push(jobs[candidate]);
    allCandidates.push(defaultJobs[candidate]);
    allCandidates.push(webhooks[candidate]);
    allCandidates.push(defaultWebhooks[candidate]);
  }
  allCandidates.push(moduleExports.handleJob);
  allCandidates.push(defaultExport.handleJob);
  allCandidates.push(moduleExports.handleWebhook);
  allCandidates.push(defaultExport.handleWebhook);

  for (const candidate of allCandidates) {
    if (typeof candidate === "function") {
      return candidate as (payload: unknown, context: unknown) => Promise<unknown> | unknown;
    }
    if (isObject(candidate) && typeof candidate.execute === "function") {
      return candidate.execute as (payload: unknown, context: unknown) => Promise<unknown> | unknown;
    }
  }

  return null;
}

async function importPluginEntrypoint(entrypointPath: string): Promise<Record<string, unknown>> {
  const url = pathToFileURL(entrypointPath);
  url.searchParams.set("pluginRuntimeLoad", `${Date.now()}-${Math.random()}`);
  return await import(url.href) as Record<string, unknown>;
}

async function executeJobHandler(
  loaded: LoadedPlugin,
  input: PluginJobExecutionInput,
  logs: string[],
): Promise<unknown> {
  const tool = pickToolForJob(loaded, input.jobKey);
  if (tool) {
    logs.push(`Executing job ${input.jobKey} via plugin tool ${tool.name}`);
    return await executePluginTool({
      plugin: loaded.metadata,
      tool,
      args: {
        jobKey: input.jobKey,
        trigger: input.trigger,
        metadata: input.metadata ?? {},
      },
    });
  }

  logs.push(`Executing job ${input.jobKey} via plugin entrypoint handler`);
  const moduleExports = await importPluginEntrypoint(loaded.metadata.entrypointPath);
  const candidates = [
    `job_${slugForExport(input.jobKey)}`,
    input.jobKey,
    "job",
  ];
  const handler = resolveEntrypointHandler(moduleExports, candidates);
  if (!handler) {
    throw new Error(`No job handler exported for ${input.jobKey}`);
  }

  return await handler(
    {
      jobKey: input.jobKey,
      trigger: input.trigger,
      metadata: input.metadata ?? {},
    },
    {
      pluginId: loaded.metadata.id,
      pluginKey: loaded.metadata.pluginKey,
      capabilities: [...loaded.metadata.capabilities],
    },
  );
}

async function executeWebhookHandler(
  loaded: LoadedPlugin,
  input: PluginWebhookExecutionInput,
  logs: string[],
): Promise<unknown> {
  const tool = pickToolForWebhook(loaded, input.endpointKey);
  if (tool) {
    logs.push(`Executing webhook ${input.endpointKey} via plugin tool ${tool.name}`);
    return await executePluginTool({
      plugin: loaded.metadata,
      tool,
      args: {
        endpointKey: input.endpointKey,
        payload: input.payload,
        headers: input.headers,
        metadata: input.metadata ?? {},
      },
    });
  }

  logs.push(`Executing webhook ${input.endpointKey} via plugin entrypoint handler`);
  const moduleExports = await importPluginEntrypoint(loaded.metadata.entrypointPath);
  const candidates = [
    `webhook_${slugForExport(input.endpointKey)}`,
    input.endpointKey,
    "webhook",
  ];
  const handler = resolveEntrypointHandler(moduleExports, candidates);
  if (!handler) {
    throw new Error(`No webhook handler exported for ${input.endpointKey}`);
  }

  return await handler(
    {
      endpointKey: input.endpointKey,
      payload: input.payload,
      headers: input.headers,
      deliveryId: input.deliveryId,
      metadata: input.metadata ?? {},
    },
    {
      pluginId: loaded.metadata.id,
      pluginKey: loaded.metadata.pluginKey,
      capabilities: [...loaded.metadata.capabilities],
    },
  );
}

export async function runPluginJob(input: PluginJobExecutionInput): Promise<PluginExecutionResult> {
  const db = getSqlite();
  const plugin = pluginRegistryService.getPlugin(db, input.pluginId);
  if (!plugin) {
    throw new Error("Plugin not found");
  }
  assertPluginCallable(plugin);
  assertCapability(plugin, "jobs.schedule");

  const manifest = manifestFromPlugin(plugin);
  const jobDeclaration = findJobDeclaration(manifest, input.jobKey);
  if (!jobDeclaration) {
    throw new Error(`Plugin job ${input.jobKey} is not declared`);
  }

  if (!plugin.packagePath) {
    throw new Error("Plugin package path is missing");
  }

  const runId = input.runId ?? randomUUID();
  const startedAt = nowEpoch();
  const startedMs = Date.now();
  const logs: string[] = [];
  const jobSchedule = typeof jobDeclaration.schedule === "string" ? jobDeclaration.schedule : null;
  const jobId = ensurePluginJobRow(db, plugin.id, input.jobKey, jobSchedule);
  insertPluginJobRun(db, {
    runId,
    jobId,
    pluginId: plugin.id,
    trigger: input.trigger,
    startedAt,
    status: "running",
  });

  try {
    const loaded = await loadPluginFromDirectory(plugin.packagePath, {
      pluginId: plugin.id,
      packageName: plugin.packageName,
    });
    const result = await executeJobHandler(loaded, input, logs);
    const durationMs = Date.now() - startedMs;
    const finishedAt = nowEpoch();

    updatePluginJobRun(db, runId, {
      status: "succeeded",
      durationMs,
      error: null,
      logs,
      result,
      finishedAt,
    });
    touchPluginJob(db, jobId, finishedAt);

    return {
      status: "succeeded",
      durationMs,
      error: null,
      logs,
      result,
      runId,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const durationMs = Date.now() - startedMs;
    const finishedAt = nowEpoch();
    logs.push(`Job failed: ${message}`);

    updatePluginJobRun(db, runId, {
      status: "failed",
      durationMs,
      error: message,
      logs,
      result: null,
      finishedAt,
    });
    touchPluginJob(db, jobId, finishedAt);

    return {
      status: "failed",
      durationMs,
      error: message,
      logs,
      runId,
    };
  }
}

export async function runPluginWebhook(input: PluginWebhookExecutionInput): Promise<PluginExecutionResult> {
  const db = getSqlite();
  const plugin = pluginRegistryService.getPlugin(db, input.pluginId);
  if (!plugin) {
    throw new Error("Plugin not found");
  }
  assertPluginCallable(plugin);
  assertCapability(plugin, "webhooks.receive");

  const manifest = manifestFromPlugin(plugin);
  const webhookDeclaration = findWebhookDeclaration(manifest, input.endpointKey);
  if (!webhookDeclaration) {
    throw new Error(`Plugin webhook ${input.endpointKey} is not declared`);
  }

  if (!plugin.packagePath) {
    throw new Error("Plugin package path is missing");
  }

  const deliveryId = input.deliveryId ?? randomUUID();
  const startedAt = nowEpoch();
  const startedMs = Date.now();
  const logs: string[] = [];
  const webhookRowId = ensurePluginWebhookRow(db, plugin.id, input.endpointKey);

  insertWebhookDelivery(db, {
    deliveryId,
    pluginId: plugin.id,
    webhookRowId,
    endpointKey: input.endpointKey,
    payload: input.payload,
    headers: input.headers,
    startedAt,
  });

  try {
    const loaded = await loadPluginFromDirectory(plugin.packagePath, {
      pluginId: plugin.id,
      packageName: plugin.packageName,
    });
    const result = await executeWebhookHandler(loaded, input, logs);
    const durationMs = Date.now() - startedMs;
    const finishedAt = nowEpoch();

    updateWebhookDelivery(db, deliveryId, {
      status: "success",
      durationMs,
      error: null,
      finishedAt,
    });

    return {
      status: "succeeded",
      durationMs,
      error: null,
      logs,
      result,
      deliveryId,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const durationMs = Date.now() - startedMs;
    const finishedAt = nowEpoch();
    logs.push(`Webhook failed: ${message}`);

    updateWebhookDelivery(db, deliveryId, {
      status: "failed",
      durationMs,
      error: message,
      finishedAt,
    });

    return {
      status: "failed",
      durationMs,
      error: message,
      logs,
      deliveryId,
    };
  }
}

export function listDuePluginJobs(limit = 20): Array<{ pluginId: string; jobKey: string }> {
  const db = getSqlite();
  if (!hasTable(db, "plugin_jobs")) return [];

  const columns = tableColumns(db, "plugin_jobs");
  const now = nowEpoch();

  const where = ["status = 'active'"];
  if (columns.has("next_run_at")) {
    where.push("(next_run_at IS NULL OR next_run_at <= ?)");
  }

  const selectJobKey = columns.has("job_key") ? "job_key" : "name";
  const statement = db.prepare(
    `SELECT plugin_id, ${selectJobKey} AS job_key
     FROM plugin_jobs
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE(next_run_at, created_at) ASC
     LIMIT ?`,
  );

  const rows = columns.has("next_run_at")
    ? statement.all(now, limit)
    : statement.all(limit);

  return (rows as Array<Record<string, unknown>>)
    .map((row) => ({
      pluginId: String(row.plugin_id ?? ""),
      jobKey: String(row.job_key ?? ""),
    }))
    .filter((row) => row.pluginId.length > 0 && row.jobKey.length > 0);
}
