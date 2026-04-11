import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { DEFAULT_INSTANCE_DIR } from "./instance.js";

export const RUNTIME_ENV_FILENAME = "runtime.env";

const SENSITIVE_ENV_KEY_PATTERN = /(password|secret|token|api[_-]?key|private[_-]?key|database_url|auth)/i;
const NON_SENSITIVE_SECRET_KEYS = new Set([
  "SECRET_PROVIDER",
]);

export type RuntimeEnvMap = Record<string, string>;

function normalizeInstanceDir(
  instanceDir: string | undefined,
  cwd = process.cwd(),
): string {
  const value = (instanceDir ?? DEFAULT_INSTANCE_DIR).trim();
  if (!value) return resolve(cwd, DEFAULT_INSTANCE_DIR);
  return isAbsolute(value) ? value : resolve(cwd, value);
}

export function runtimeEnvFilePath(
  instanceDir: string | undefined,
  options: { cwd?: string } = {},
): string {
  return join(normalizeInstanceDir(instanceDir, options.cwd), RUNTIME_ENV_FILENAME);
}

function parseEnvLine(line: string): [string, string] | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const separator = trimmed.indexOf("=");
  if (separator <= 0) return null;

  const key = trimmed.slice(0, separator).trim();
  if (!key) return null;
  let value = trimmed.slice(separator + 1).trim();

  if (
    (value.startsWith('"') && value.endsWith('"'))
    || (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }

  return [key, value];
}

export function parseRuntimeEnv(contents: string): RuntimeEnvMap {
  const out: RuntimeEnvMap = {};
  for (const line of contents.split(/\r?\n/)) {
    const entry = parseEnvLine(line);
    if (!entry) continue;
    out[entry[0]] = entry[1];
  }
  return out;
}

export function readRuntimeEnv(
  instanceDir: string | undefined,
  options: { cwd?: string } = {},
): RuntimeEnvMap {
  const filePath = runtimeEnvFilePath(instanceDir, options);
  if (!existsSync(filePath)) return {};
  return parseRuntimeEnv(readFileSync(filePath, "utf8"));
}

export function serializeRuntimeEnv(values: RuntimeEnvMap): string {
  const keys = Object.keys(values)
    .filter((key) => key.trim().length > 0)
    .sort((a, b) => a.localeCompare(b));
  const lines = keys.map((key) => `${key}=${values[key] ?? ""}`);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

export function writeRuntimeEnv(
  instanceDir: string | undefined,
  values: RuntimeEnvMap,
  options: { cwd?: string } = {},
): string {
  const filePath = runtimeEnvFilePath(instanceDir, options);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, serializeRuntimeEnv(values), "utf8");
  return filePath;
}

export function getRuntimeEnvValue(
  key: string,
  options: {
    instanceDir?: string;
    env?: NodeJS.ProcessEnv;
    cwd?: string;
  } = {},
): string | undefined {
  const env = options.env ?? process.env;
  const direct = env[key];
  if (typeof direct === "string" && direct.trim().length > 0) {
    return direct;
  }
  const runtimeEnv = readRuntimeEnv(options.instanceDir ?? env.INSTANCE_DIR, { cwd: options.cwd });
  const fromFile = runtimeEnv[key];
  return typeof fromFile === "string" && fromFile.trim().length > 0 ? fromFile : undefined;
}

export function setRuntimeEnvValue(
  instanceDir: string | undefined,
  key: string,
  value: string | null,
  options: { cwd?: string } = {},
) {
  const current = readRuntimeEnv(instanceDir, options);
  if (value === null || value.trim().length === 0) {
    delete current[key];
  } else {
    current[key] = value.trim();
  }
  return writeRuntimeEnv(instanceDir, current, options);
}

export function redactEnvValue(key: string, value: string): string {
  if (NON_SENSITIVE_SECRET_KEYS.has(key.toUpperCase())) {
    return value;
  }
  if (SENSITIVE_ENV_KEY_PATTERN.test(key)) {
    return "[REDACTED]";
  }
  return value;
}

export function redactEnvMap(values: RuntimeEnvMap): RuntimeEnvMap {
  const out: RuntimeEnvMap = {};
  for (const [key, value] of Object.entries(values)) {
    out[key] = redactEnvValue(key, value);
  }
  return out;
}
