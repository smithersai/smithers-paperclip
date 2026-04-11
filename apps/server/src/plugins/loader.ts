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

export type PluginManifest = {
  name: string;
  version: string;
  capabilities: string[];
  entrypoint: string;
  tools: PluginToolManifest[];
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

export function validatePluginManifest(value: unknown): PluginManifest {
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

  const capabilitySet = new Set(capabilities);
  const tools = (value.tools ?? []).map((tool, index) =>
    validateToolManifest(tool, index, capabilitySet),
  );

  return {
    name,
    version,
    capabilities,
    entrypoint,
    tools,
    displayName: optionalString(value.displayName),
    description: optionalString(value.description),
    author: optionalString(value.author),
    categories,
    apiVersion,
  };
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
  options: { pluginId?: string } = {},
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

  const metadata: LoadedPluginMetadata = {
    id: options.pluginId ?? randomUUID(),
    pluginKey: manifest.name,
    packageName: manifest.name,
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    categories: manifest.categories,
    capabilities: manifest.capabilities,
    manifest,
    packagePath,
    entrypointPath,
  };

  return {
    metadata,
    registrations: manifest.tools.map((tool) => createToolRegistration(metadata, tool)),
  };
}
