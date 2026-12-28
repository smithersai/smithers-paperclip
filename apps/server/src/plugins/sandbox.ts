import { Effect } from "effect";
/**
 * Plugin sandbox executor.
 *
 * Plugin tools execute through a Smithers <Sandbox> task. The host only passes
 * structured input and a narrow state API into the tool context.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { createSmithers, runWorkflow } from "smthrs";
import { z } from "zod";
import { getSqlite } from "../domain/db/client.js";
import type { LoadedPluginMetadata, PluginToolManifest } from "./loader.js";

type PluginSandboxInput = {
  pluginId: string;
  pluginKey: string;
  entrypointPath: string;
  packagePath: string;
  toolName: string;
  exportName: string;
  args: unknown;
  capabilities: string[];
};

type ExecutePluginToolInput = {
  plugin: LoadedPluginMetadata;
  tool: PluginToolManifest;
  args: unknown;
  smithersContext?: unknown;
};

type PluginStateScope = {
  scopeKind?: string;
  scopeId?: string;
  namespace?: string;
};

const pluginSmithersDbPath =
  process.env.PLUGIN_SMITHERS_DB_PATH ??
  `${process.env.INSTANCE_DIR ?? ".paperclip"}/plugin-smithers.db`;
mkdirSync(dirname(pluginSmithersDbPath), { recursive: true });

const {
  Workflow,
  Task,
  Sandbox,
  smithers,
  outputs,
} = createSmithers(
  {
    output: z.object({
      ok: z.boolean(),
      resultJson: z.string().nullable(),
      error: z.string().nullable(),
    }),
  },
  { dbPath: pluginSmithersDbPath },
);

export class PluginCapabilityError extends Error {
  code = "PLUGIN_CAPABILITY_DENIED";

  constructor(message: string) {
    super(message);
    this.name = "PluginCapabilityError";
  }
}

export class PluginExecutionError extends Error {
  code = "PLUGIN_EXECUTION_FAILED";

  constructor(message: string) {
    super(message);
    this.name = "PluginExecutionError";
  }
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normalizeScope(scope?: PluginStateScope) {
  return {
    scopeKind: scope?.scopeKind ?? "plugin",
    scopeId: scope?.scopeId ?? "global",
    namespace: scope?.namespace ?? "default",
  };
}

function tableColumns(table: string): Set<string> {
  const rows = getSqlite().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function hasCapability(capabilities: string[], candidates: string[]): boolean {
  const set = new Set(capabilities);
  return candidates.some((candidate) => set.has(candidate));
}

function assertAllCapabilities(capabilities: string[], required: string[], action: string) {
  const missing = required.filter((capability) => !capabilities.includes(capability));
  if (missing.length > 0) {
    throw new PluginCapabilityError(
      `Plugin is missing required capability for ${action}: ${missing.join(", ")}`,
    );
  }
}

function assertStateReadCapability(capabilities: string[]) {
  if (!hasCapability(capabilities, ["plugin.state.read", "state:read"])) {
    throw new PluginCapabilityError("Plugin is missing required state read capability");
  }
}

function assertStateWriteCapability(capabilities: string[]) {
  if (!hasCapability(capabilities, ["plugin.state.write", "state:write"])) {
    throw new PluginCapabilityError("Plugin is missing required state write capability");
  }
}

async function readPluginState(
  pluginId: string,
  capabilities: string[],
  key: string,
  scope?: PluginStateScope,
): Promise<unknown> {
  assertStateReadCapability(capabilities);
  if (!key || typeof key !== "string") {
    throw new PluginExecutionError("Plugin state key must be a non-empty string");
  }

  const db = getSqlite();
  const columns = tableColumns("plugin_state");
  const normalized = normalizeScope(scope);

  if (columns.has("state_key")) {
    const row = db
      .prepare(
        `SELECT value_json
         FROM plugin_state
         WHERE plugin_id = ? AND scope_kind = ? AND scope_id = ? AND namespace = ? AND state_key = ?`,
      )
      .get(pluginId, normalized.scopeKind, normalized.scopeId, normalized.namespace, key) as
      | { value_json: string | null }
      | undefined;
    return row ? parseJson(row.value_json) : null;
  }

  const legacyScope = `${normalized.scopeKind}:${normalized.namespace}`;
  const row = db
    .prepare(
      `SELECT value
       FROM plugin_state
       WHERE plugin_id = ? AND scope = ? AND scope_id = ? AND key = ?`,
    )
    .get(pluginId, legacyScope, normalized.scopeId, key) as { value: string | null } | undefined;
  return row ? parseJson(row.value) : null;
}

async function writePluginState(
  pluginId: string,
  capabilities: string[],
  key: string,
  value: unknown,
  scope?: PluginStateScope,
): Promise<void> {
  assertStateWriteCapability(capabilities);
  if (!key || typeof key !== "string") {
    throw new PluginExecutionError("Plugin state key must be a non-empty string");
  }

  const db = getSqlite();
  const columns = tableColumns("plugin_state");
  const normalized = normalizeScope(scope);
  const valueJson = JSON.stringify(value ?? null);
  const now = Math.floor(Date.now() / 1000);

  if (columns.has("state_key")) {
    const existing = db
      .prepare(
        `SELECT id
         FROM plugin_state
         WHERE plugin_id = ? AND scope_kind = ? AND scope_id = ? AND namespace = ? AND state_key = ?`,
      )
      .get(pluginId, normalized.scopeKind, normalized.scopeId, normalized.namespace, key) as
      | { id: string }
      | undefined;

    if (existing) {
      db.prepare("UPDATE plugin_state SET value_json = ?, updated_at = ? WHERE id = ?").run(
        valueJson,
        now,
        existing.id,
      );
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
      key,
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
    .get(pluginId, legacyScope, normalized.scopeId, key) as { id: string } | undefined;

  if (existing) {
    db.prepare("UPDATE plugin_state SET value = ?, updated_at = ? WHERE id = ?").run(
      valueJson,
      now,
      existing.id,
    );
    return;
  }

  db.prepare(
    `INSERT INTO plugin_state
     (id, plugin_id, scope, scope_id, key, value, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), pluginId, legacyScope, normalized.scopeId, key, valueJson, now, now);
}

function sandboxContext(input: PluginSandboxInput) {
  return {
    pluginId: input.pluginId,
    pluginKey: input.pluginKey,
    toolName: input.toolName,
    capabilities: [...input.capabilities],
    state: {
      read: (key: string, scope?: PluginStateScope) =>
        readPluginState(input.pluginId, input.capabilities, key, scope),
      write: (key: string, value: unknown, scope?: PluginStateScope) =>
        writePluginState(input.pluginId, input.capabilities, key, value, scope),
    },
    readState: (key: string, scope?: PluginStateScope) =>
      readPluginState(input.pluginId, input.capabilities, key, scope),
    writeState: (key: string, value: unknown, scope?: PluginStateScope) =>
      writePluginState(input.pluginId, input.capabilities, key, value, scope),
  };
}

function resolveHandler(moduleExports: Record<string, unknown>, input: PluginSandboxInput) {
  const defaultExport = moduleExports.default as unknown;
  const candidates = [
    moduleExports[input.exportName],
    moduleExports[input.toolName],
    isRecord(moduleExports.tools) ? moduleExports.tools[input.toolName] : undefined,
    isRecord(moduleExports.tools) ? moduleExports.tools[input.exportName] : undefined,
    isRecord(defaultExport) ? defaultExport[input.toolName] : undefined,
    isRecord(defaultExport) ? defaultExport[input.exportName] : undefined,
    typeof defaultExport === "function" ? defaultExport : undefined,
  ];

  for (const candidate of candidates) {
    if (typeof candidate === "function") return candidate;
    if (isRecord(candidate) && typeof candidate.execute === "function") {
      return candidate.execute;
    }
  }

  throw new PluginExecutionError(
    `Entrypoint does not export a handler for tool ${input.toolName}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

async function invokeEntrypoint(input: PluginSandboxInput): Promise<unknown> {
  const url = pathToFileURL(input.entrypointPath);
  url.searchParams.set("pluginLoad", `${Date.now()}-${Math.random()}`);

  const moduleExports = (await import(url.href)) as Record<string, unknown>;
  const handler = resolveHandler(moduleExports, input);
  return await handler(input.args, sandboxContext(input));
}

const pluginSandboxChildWorkflow = smithers((ctx: any) => {
  const input = ctx.input as PluginSandboxInput;

  return Workflow({
    name: "plugin.sandbox.child",
    children: Task({
      id: "invoke-plugin-tool",
      output: outputs.output,
      children: async () => {
        try {
          const result = await invokeEntrypoint(input);
          return {
            ok: true,
            resultJson: JSON.stringify(result ?? null),
            error: null,
          };
        } catch (error) {
          return {
            ok: false,
            resultJson: null,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },
    }),
  });
});

const pluginSandboxWorkflow = smithers((ctx: any) => {
  return Workflow({
    name: "plugin.sandbox",
    children: Sandbox({
      id: "execute-plugin-tool",
      output: outputs.output,
      input: ctx.input,
      workflow: pluginSandboxChildWorkflow as any,
      runtime: "bubblewrap",
      reviewDiffs: false,
      autoAcceptDiffs: true,
      timeoutMs: 60_000,
    }),
  });
});

function extractOutput(resultOutput: unknown): { ok: boolean; resultJson: string | null; error: string | null } {
  const row = Array.isArray(resultOutput) ? resultOutput[0] : resultOutput;
  if (!isRecord(row)) {
    throw new PluginExecutionError("Sandbox did not return a plugin output row");
  }
  return {
    ok: row.ok === true,
    resultJson: typeof row.resultJson === "string" ? row.resultJson : null,
    error: typeof row.error === "string" ? row.error : null,
  };
}

export async function executePluginTool(input: ExecutePluginToolInput): Promise<unknown> {
  assertAllCapabilities(input.plugin.capabilities, input.tool.capabilities, input.tool.name);

  const sandboxInput: PluginSandboxInput = {
    pluginId: input.plugin.id,
    pluginKey: input.plugin.pluginKey,
    entrypointPath: input.plugin.entrypointPath,
    packagePath: input.plugin.packagePath,
    toolName: input.tool.name,
    exportName: input.tool.exportName,
    args: input.args,
    capabilities: input.plugin.capabilities,
  };

  const run = await Effect.runPromise(runWorkflow(pluginSandboxWorkflow, {
    input: sandboxInput,
    runId: `plugin:${input.plugin.id}:${input.tool.name}:${randomUUID()}`,
    rootDir: input.plugin.packagePath,
    maxConcurrency: 1,
  }));

  if (run.status !== "finished") {
    throw new PluginExecutionError(`Sandbox run ended with status ${run.status}`);
  }

  const output = extractOutput(run.output);
  if (!output.ok) {
    throw new PluginExecutionError(output.error ?? "Plugin tool failed");
  }

  return parseJson(output.resultJson);
}
