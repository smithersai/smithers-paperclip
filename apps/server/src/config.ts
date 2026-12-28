/**
 * Config loader.
 *
 * Reads deployment mode, exposure, host/port, storage, secrets, and telemetry
 * from environment variables with local-first defaults.
 */

import { z } from "zod";
import { DEFAULT_INSTANCE_DIR } from "./instance.js";
import { readRuntimeEnv } from "./runtime-env.js";

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off"]);

const serverConfigSchema = z.object({
  deploymentMode: z.enum(["local_trusted", "authenticated"]),
  exposure: z.enum(["private", "public"]),
  databaseMode: z.enum(["sqlite-compat"]),
  port: z.number().int().min(1).max(65535),
  host: z.string().trim().min(1),
  instanceDir: z.string().trim().min(1),
  storageProvider: z.enum(["local", "s3"]),
  secretProvider: z.enum(["local", "external"]),
  telemetry: z.boolean(),
});

export type ServerConfig = z.infer<typeof serverConfigSchema>;

function parseBooleanEnv(varName: string, value: string | undefined, defaultValue = false): boolean {
  if (value === undefined) return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (TRUE_VALUES.has(normalized)) return true;
  if (FALSE_VALUES.has(normalized)) return false;
  throw new Error(`${varName} must be a boolean value (${Array.from(TRUE_VALUES).concat(Array.from(FALSE_VALUES)).join(", ")})`);
}

function parsePort(value: string | undefined): number {
  if (!value) return 3100;
  const trimmed = value.trim();
  const port = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
  return port;
}

function parseDatabaseMode(value: string | undefined): "sqlite-compat" {
  if (value === undefined || value.trim().length === 0) return "sqlite-compat";
  const normalized = value.trim().toLowerCase();
  if (normalized === "sqlite-compat" || normalized === "sqlite") return "sqlite-compat";
  throw new Error("DATABASE_MODE must be 'sqlite-compat'");
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawInstanceDir = env.INSTANCE_DIR ?? DEFAULT_INSTANCE_DIR;
  const runtimeEnv = readRuntimeEnv(rawInstanceDir);
  const value = (key: string): string | undefined => env[key] ?? runtimeEnv[key];

  return serverConfigSchema.parse({
    deploymentMode: value("DEPLOYMENT_MODE") ?? "local_trusted",
    exposure: value("EXPOSURE") ?? "private",
    databaseMode: parseDatabaseMode(value("DATABASE_MODE")),
    port: parsePort(value("PORT")),
    host: value("HOST") ?? "0.0.0.0",
    instanceDir: value("INSTANCE_DIR") ?? DEFAULT_INSTANCE_DIR,
    storageProvider: value("STORAGE_PROVIDER") ?? "local",
    secretProvider: value("SECRET_PROVIDER") ?? "local",
    telemetry: parseBooleanEnv("TELEMETRY", value("TELEMETRY"), false),
  });
}
