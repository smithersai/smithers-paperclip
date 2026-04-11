/**
 * Local plugin loader.
 *
 * Reads a plugin manifest from disk, validates the executable surface, and
 * wraps each declared plugin tool with Smithers defineTool().
 */

import { randomUUID } from "node:crypto";
import { stat, readFile } from "node:fs/promises";
import { resolve, relative, sep } from "node:path";
import { defineTool, getDefinedToolMetadata } from "smithers-orchestrator";
import { pluginManifestV1Schema } from "@paperclipai/shared";
import { z } from "zod";
import { executePluginTool } from "./sandbox.js";

type JsonObject = Record<string, unknown>;

export type PluginToolManifest = {
  name: string;
  description: string;
  exportName: string;
  capabilities: string[];
  inputSchema: JsonObject;
  sideEffect: boolean;
  idempotent: boolean;
};

export type PluginJobManifest = {
  jobKey: string;
  displayName: string;
  description?: string;
  schedule?: string;
};

export type PluginWebhookManifest = {
  endpointKey: string;
  displayName: string;
  description?: string;
};

export type PluginUiSlotManifest = {
  type: string;
  id: string;
  displayName: string;
  exportName: string;
  entityTypes?: string[];
  routePath?: string;
  order?: number;
};

export type PluginLauncherManifest = {
  id: string;
  displayName: string;
  description?: string;
  placementZone: string;
  exportName?: string;
  entityTypes?: string[];
  order?: number;
  action: {
    type: string;
    target: string;
    params?: Record<string, unknown>;
  };
  render?: {
    environment: string;
    bounds?: string;
  };
};

export type PluginManifest = {
  id: string;
  name: string;
  version: string;
  capabilities: string[];
  entrypoint: string;
  entrypoints: {
    worker: string;
    ui?: string;
  };
  tools: PluginToolManifest[];
  jobs: PluginJobManifest[];
  webhooks: PluginWebhookManifest[];
  ui: {
    slots: PluginUiSlotManifest[];
    launchers: PluginLauncherManifest[];
  };
  launchers: PluginLauncherManifest[];
  instanceConfigSchema?: JsonObject;
  minimumHostVersion?: string;
  displayName?: string;
  description?: string;
  author?: string;
  categories: string[];
  apiVersion: number;
};

export type LoadedPluginMetadata = {
  id: string;
  pluginKey: string;
  packageName: string;
  version: string;
  apiVersion: number;
  categories: string[];
  capabilities: string[];
  manifest: PluginManifest;
  packagePath: string;
  entrypointPath: string;
  uiEntrypointPath: string | null;
};

export type PluginToolRegistration = {
  pluginId: string;
  pluginKey: string;
  name: string;
  description: string;
  capabilities: string[];
  sideEffect: boolean;
  idempotent: boolean;
  enabled: boolean;
  lastError: string | null;
  smithersTool: unknown;
  smithersMetadata: {
    name: string;
    sideEffect: boolean;
    idempotent: boolean;
  };
};

export type LoadedPlugin = {
  metadata: LoadedPluginMetadata;
  registrations: PluginToolRegistration[];
};

export class PluginManifestValidationError extends Error {
  code = "INVALID_PLUGIN_MANIFEST";

  constructor(message: string) {
    super(message);
    this.name = "PluginManifestValidationError";
  }
}

function isObject(value: unknown): value is JsonObject {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new PluginManifestValidationError(`${field} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function stringArray(value: unknown, field: string, fallback: string[] = []): string[] {
  if (value === undefined) return fallback;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new PluginManifestValidationError(`${field} must be an array of non-empty strings`);
  }
  return value.map((item) => item.trim());
}

function numberValue(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new PluginManifestValidationError(`${field} must be a positive integer`);
  }
  return value;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function defaultExportName(toolName: string): string {
  const lastSegment = toolName.split(".").filter(Boolean).at(-1) ?? toolName;
  return lastSegment.replace(/[^a-zA-Z0-9_$]/g, "");
}

function validateToolManifest(value: unknown, index: number, pluginCapabilities: Set<string>): PluginToolManifest {
  if (!isObject(value)) {
    throw new PluginManifestValidationError(`tools[${index}] must be an object`);
  }

  const name = assertString(value.name, `tools[${index}].name`);
  const exportName = optionalString(value.exportName) ?? defaultExportName(name);
  if (!exportName) {
    throw new PluginManifestValidationError(`tools[${index}].exportName must resolve to a valid export name`);
  }

  const capabilities = stringArray(value.capabilities, `tools[${index}].capabilities`, []);
  for (const capability of capabilities) {
    if (!pluginCapabilities.has(capability)) {
      throw new PluginManifestValidationError(
        `tools[${index}] requires undeclared plugin capability: ${capability}`,
      );
    }
  }

  const inputSchema = value.inputSchema === undefined
    ? { type: "object", additionalProperties: true }
    : value.inputSchema;
  if (!isObject(inputSchema)) {
    throw new PluginManifestValidationError(`tools[${index}].inputSchema must be an object`);
  }

  const sideEffect = booleanValue(value.sideEffect, false);
  const idempotent = booleanValue(value.idempotent, !sideEffect);

  return {
    name,
    description: optionalString(value.description) ?? name,
    exportName,
    capabilities,
    inputSchema,
    sideEffect,
    idempotent,
  };
}

function validateJobManifest(value: unknown, index: number): PluginJobManifest {
  if (!isObject(value)) {
    throw new PluginManifestValidationError(`jobs[${index}] must be an object`);
  }
  return {
    jobKey: assertString(value.jobKey, `jobs[${index}].jobKey`),
    displayName: assertString(value.displayName, `jobs[${index}].displayName`),
    description: optionalString(value.description),
    schedule: optionalString(value.schedule),
  };
}

function validateWebhookManifest(value: unknown, index: number): PluginWebhookManifest {
  if (!isObject(value)) {
    throw new PluginManifestValidationError(`webhooks[${index}] must be an object`);
  }
  return {
    endpointKey: assertString(value.endpointKey, `webhooks[${index}].endpointKey`),
    displayName: assertString(value.displayName, `webhooks[${index}].displayName`),
    description: optionalString(value.description),
  };
}

function validateUiSlotManifest(value: unknown, index: number): PluginUiSlotManifest {
  if (!isObject(value)) {
    throw new PluginManifestValidationError(`ui.slots[${index}] must be an object`);
  }

  return {
    type: assertString(value.type, `ui.slots[${index}].type`),
    id: assertString(value.id, `ui.slots[${index}].id`),
    displayName: assertString(value.displayName, `ui.slots[${index}].displayName`),
    exportName: assertString(value.exportName, `ui.slots[${index}].exportName`),
    entityTypes: value.entityTypes ? stringArray(value.entityTypes, `ui.slots[${index}].entityTypes`) : undefined,
    routePath: optionalString(value.routePath),
    order: typeof value.order === "number" && Number.isFinite(value.order) ? Math.trunc(value.order) : undefined,
  };
}

function validateLauncherManifest(value: unknown, index: number, field: string): PluginLauncherManifest {
  if (!isObject(value)) {
    throw new PluginManifestValidationError(`${field}[${index}] must be an object`);
  }

  const action = isObject(value.action) ? value.action : null;
  if (!action) {
    throw new PluginManifestValidationError(`${field}[${index}].action must be an object`);
  }

  return {
    id: assertString(value.id, `${field}[${index}].id`),
    displayName: assertString(value.displayName, `${field}[${index}].displayName`),
    description: optionalString(value.description),
    placementZone: assertString(value.placementZone, `${field}[${index}].placementZone`),
    exportName: optionalString(value.exportName),
    entityTypes: value.entityTypes ? stringArray(value.entityTypes, `${field}[${index}].entityTypes`) : undefined,
    order: typeof value.order === "number" && Number.isFinite(value.order) ? Math.trunc(value.order) : undefined,
    action: {
      type: assertString(action.type, `${field}[${index}].action.type`),
      target: assertString(action.target, `${field}[${index}].action.target`),
      params: isObject(action.params) ? action.params : undefined,
    },
    render: isObject(value.render)
      ? {
          environment: assertString(value.render.environment, `${field}[${index}].render.environment`),
          bounds: optionalString(value.render.bounds),
        }
      : undefined,
  };
}

function normalizeManifestV1(value: unknown): PluginManifest | null {
  const parsed = pluginManifestV1Schema.safeParse(value);
  if (!parsed.success) {
    return null;
  }

  const manifest = parsed.data;
  const pluginCapabilities = new Set(manifest.capabilities);

  const tools: PluginToolManifest[] = (manifest.tools ?? []).map((tool) => {
    const sideEffect = typeof (tool as any).sideEffect === "boolean" ? (tool as any).sideEffect : false;
    const idempotent = typeof (tool as any).idempotent === "boolean" ? (tool as any).idempotent : !sideEffect;
    return {
      name: tool.name,
      description: tool.description,
      exportName: typeof (tool as any).exportName === "string" && (tool as any).exportName.trim() !== ""
        ? (tool as any).exportName.trim()
        : defaultExportName(tool.name),
      capabilities: pluginCapabilities.has("agent.tools.register") ? ["agent.tools.register"] : [],
      inputSchema: isObject(tool.parametersSchema)
        ? tool.parametersSchema
        : { type: "object", additionalProperties: true },
      sideEffect,
      idempotent,
    };
  });

  return {
    id: manifest.id,
    name: manifest.id,
    version: manifest.version,
    capabilities: [...manifest.capabilities],
    entrypoint: manifest.entrypoints.worker,
    entrypoints: {
      worker: manifest.entrypoints.worker,
      ui: manifest.entrypoints.ui,
    },
    tools,
    jobs: [...(manifest.jobs ?? [])].map((job) => ({
      jobKey: job.jobKey,
      displayName: job.displayName,
      description: job.description,
      schedule: job.schedule,
    })),
    webhooks: [...(manifest.webhooks ?? [])].map((webhook) => ({
      endpointKey: webhook.endpointKey,
      displayName: webhook.displayName,
      description: webhook.description,
    })),
    ui: {
      slots: [...(manifest.ui?.slots ?? [])].map((slot) => ({
        type: slot.type,
        id: slot.id,
        displayName: slot.displayName,
        exportName: slot.exportName,
        entityTypes: slot.entityTypes,
        routePath: slot.routePath,
        order: slot.order,
      })),
      launchers: [...(manifest.ui?.launchers ?? [])].map((launcher) => ({
        id: launcher.id,
        displayName: launcher.displayName,
        description: launcher.description,
        placementZone: launcher.placementZone,
        exportName: launcher.exportName,
        entityTypes: launcher.entityTypes,
        order: launcher.order,
        action: {
          type: launcher.action.type,
          target: launcher.action.target,
          params: launcher.action.params,
        },
        render: launcher.render
          ? {
              environment: launcher.render.environment,
              bounds: launcher.render.bounds,
            }
          : undefined,
      })),
    },
    launchers: [...(manifest.launchers ?? [])].map((launcher) => ({
      id: launcher.id,
      displayName: launcher.displayName,
      description: launcher.description,
      placementZone: launcher.placementZone,
      exportName: launcher.exportName,
      entityTypes: launcher.entityTypes,
      order: launcher.order,
      action: {
        type: launcher.action.type,
        target: launcher.action.target,
        params: launcher.action.params,
      },
      render: launcher.render
        ? {
            environment: launcher.render.environment,
            bounds: launcher.render.bounds,
          }
        : undefined,
    })),
    instanceConfigSchema: manifest.instanceConfigSchema,
    minimumHostVersion: manifest.minimumHostVersion ?? manifest.minimumPaperclipVersion,
    displayName: manifest.displayName,
    description: manifest.description,
    author: manifest.author,
    categories: [...manifest.categories],
    apiVersion: manifest.apiVersion,
  };
}

function normalizeLegacyManifest(value: unknown): PluginManifest {
  if (!isObject(value)) {
    throw new PluginManifestValidationError("manifest must be a JSON object");
  }

  const name = assertString(value.name, "name");
  const version = assertString(value.version, "version");
  const capabilities = stringArray(value.capabilities, "capabilities");
  const entrypoint = assertString(value.entrypoint, "entrypoint");
  const categories = stringArray(value.categories, "categories", []);
  const apiVersion = numberValue(value.apiVersion, "apiVersion", 1);

  if (value.tools !== undefined && !Array.isArray(value.tools)) {
    throw new PluginManifestValidationError("tools must be an array when provided");
  }
  if (value.jobs !== undefined && !Array.isArray(value.jobs)) {
    throw new PluginManifestValidationError("jobs must be an array when provided");
  }
  if (value.webhooks !== undefined && !Array.isArray(value.webhooks)) {
    throw new PluginManifestValidationError("webhooks must be an array when provided");
  }

  const ui = isObject(value.ui) ? value.ui : {};
  const uiSlotsRaw = Array.isArray(ui.slots) ? ui.slots : [];
  const uiLaunchersRaw = Array.isArray(ui.launchers) ? ui.launchers : [];
  const launchersRaw = Array.isArray(value.launchers) ? value.launchers : [];

  const capabilitySet = new Set(capabilities);
  const tools = (value.tools ?? []).map((tool, index) =>
    validateToolManifest(tool, index, capabilitySet),
  );

  const entrypoints = isObject(value.entrypoints)
    ? value.entrypoints
    : { worker: entrypoint, ui: optionalString(value.uiEntrypoint) };

  return {
    id: name,
    name,
    version,
    capabilities,
    entrypoint,
    entrypoints: {
      worker: assertString(entrypoints.worker, "entrypoints.worker"),
      ui: optionalString(entrypoints.ui),
    },
    tools,
    jobs: (value.jobs ?? []).map((job, index) => validateJobManifest(job, index)),
    webhooks: (value.webhooks ?? []).map((webhook, index) => validateWebhookManifest(webhook, index)),
    ui: {
      slots: uiSlotsRaw.map((slot, index) => validateUiSlotManifest(slot, index)),
      launchers: uiLaunchersRaw.map((launcher, index) => validateLauncherManifest(launcher, index, "ui.launchers")),
    },
    launchers: launchersRaw.map((launcher, index) => validateLauncherManifest(launcher, index, "launchers")),
    instanceConfigSchema: isObject(value.instanceConfigSchema) ? value.instanceConfigSchema : undefined,
    minimumHostVersion: optionalString(value.minimumHostVersion),
    displayName: optionalString(value.displayName),
    description: optionalString(value.description),
    author: optionalString(value.author),
    categories,
    apiVersion,
  };
}

export function validatePluginManifest(value: unknown): PluginManifest {
  const normalizedV1 = normalizeManifestV1(value);
  if (normalizedV1) {
    return normalizedV1;
  }
  return normalizeLegacyManifest(value);
}

function assertInsideDirectory(rootPath: string, childPath: string, field: string) {
  const rel = relative(rootPath, childPath);
  if (rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep))) return;
  throw new PluginManifestValidationError(`${field} must stay inside the plugin directory`);
}

function zodLiteralUnion(values: unknown[]): z.ZodTypeAny {
  if (values.length === 0) return z.never();
  const literals = values.map((value) => z.literal(value as never));
  if (literals.length === 1) return literals[0]!;
  return z.union(literals as unknown as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
}

function jsonSchemaToZod(schema: unknown): z.ZodTypeAny {
  if (!isObject(schema)) return z.unknown();

  if (Array.isArray(schema.enum)) {
    return zodLiteralUnion(schema.enum);
  }

  const type = schema.type;
  if (Array.isArray(type)) {
    const options = type.map((item) => jsonSchemaToZod({ ...schema, type: item }));
    if (options.length === 0) return z.unknown();
    if (options.length === 1) return options[0]!;
    return z.union(options as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
  }

  switch (type) {
    case "object": {
      const properties = isObject(schema.properties) ? schema.properties : {};
      const required = new Set(stringArray(schema.required, "inputSchema.required", []));
      const shape: Record<string, z.ZodTypeAny> = {};

      for (const [key, propertySchema] of Object.entries(properties)) {
        const property = jsonSchemaToZod(propertySchema);
        shape[key] = required.has(key) ? property : property.optional();
      }

      const objectSchema = z.object(shape);
      return schema.additionalProperties === false ? objectSchema.strict() : objectSchema.passthrough();
    }
    case "array":
      return z.array(jsonSchemaToZod(schema.items));
    case "boolean":
      return z.boolean();
    case "integer":
      return z.number().int();
    case "number":
      return z.number();
    case "string":
      return z.string();
    case "null":
      return z.null();
    default:
      return z.unknown();
  }
}

function toolInputSchema(schema: JsonObject): z.ZodObject<z.ZodRawShape> {
  const parsed = jsonSchemaToZod(schema);
  return parsed instanceof z.ZodObject
    ? parsed
    : z.object({ value: parsed.optional() }).passthrough();
}

function createToolRegistration(
  metadata: LoadedPluginMetadata,
  tool: PluginToolManifest,
): PluginToolRegistration {
  const registration: PluginToolRegistration = {
    pluginId: metadata.id,
    pluginKey: metadata.pluginKey,
    name: tool.name,
    description: tool.description,
    capabilities: tool.capabilities,
    sideEffect: tool.sideEffect,
    idempotent: tool.idempotent,
    enabled: true,
    lastError: null,
    smithersTool: null,
    smithersMetadata: {
      name: tool.name,
      sideEffect: tool.sideEffect,
      idempotent: tool.idempotent,
    },
  };

  const smithersTool = defineTool({
    name: tool.name,
    description: tool.description,
    schema: toolInputSchema(tool.inputSchema),
    sideEffect: tool.sideEffect,
    idempotent: tool.idempotent,
    async execute(args: any, ctx: any) {
      if (!registration.enabled) {
        throw new Error(`Plugin tool is disabled: ${tool.name}`);
      }

      try {
        const result = await executePluginTool({
          plugin: metadata,
          tool,
          args,
          smithersContext: ctx,
        });
        registration.lastError = null;
        return result;
      } catch (error) {
        registration.lastError = error instanceof Error ? error.message : String(error);
        throw error;
      }
    },
  });

  registration.smithersTool = smithersTool;
  registration.smithersMetadata = getDefinedToolMetadata(smithersTool) ?? registration.smithersMetadata;

  return registration;
}

export async function loadPluginFromDirectory(
  directoryPath: string,
  options: { pluginId?: string; packageName?: string } = {},
): Promise<LoadedPlugin> {
  const packagePath = resolve(directoryPath);
  const packageStat = await stat(packagePath).catch(() => null);
  if (!packageStat?.isDirectory()) {
    throw new PluginManifestValidationError("plugin path must be an existing directory");
  }

  const manifestPath = resolve(packagePath, "manifest.json");
  assertInsideDirectory(packagePath, manifestPath, "manifest.json");

  const manifestText = await readFile(manifestPath, "utf8").catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    throw new PluginManifestValidationError(`failed to read manifest.json: ${message}`);
  });

  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(manifestText);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new PluginManifestValidationError(`manifest.json is not valid JSON: ${message}`);
  }

  const manifest = validatePluginManifest(manifestJson);
  const entrypointPath = resolve(packagePath, manifest.entrypoint);
  assertInsideDirectory(packagePath, entrypointPath, "entrypoint");

  const entrypointStat = await stat(entrypointPath).catch(() => null);
  if (!entrypointStat?.isFile()) {
    throw new PluginManifestValidationError("entrypoint must be an existing file");
  }

  const uiEntrypoint = manifest.entrypoints.ui ? resolve(packagePath, manifest.entrypoints.ui) : null;
  if (uiEntrypoint) {
    assertInsideDirectory(packagePath, uiEntrypoint, "entrypoints.ui");
    const uiStat = await stat(uiEntrypoint).catch(() => null);
    if (!uiStat || (!uiStat.isFile() && !uiStat.isDirectory())) {
      throw new PluginManifestValidationError("entrypoints.ui must be an existing file or directory");
    }
  }

  const metadata: LoadedPluginMetadata = {
    id: options.pluginId ?? randomUUID(),
    pluginKey: manifest.id,
    packageName: options.packageName ?? manifest.name,
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    categories: manifest.categories,
    capabilities: manifest.capabilities,
    manifest,
    packagePath,
    entrypointPath,
    uiEntrypointPath: uiEntrypoint,
  };

  return {
    metadata,
    registrations: manifest.tools.map((tool) => createToolRegistration(metadata, tool)),
  };
}
