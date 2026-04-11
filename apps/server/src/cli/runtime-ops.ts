import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { resolveConfig } from "../config.js";
import { resolveInstancePath } from "../instance.js";
import {
  getRuntimeEnvValue,
  readRuntimeEnv,
  redactEnvMap,
  runtimeEnvFilePath,
  setRuntimeEnvValue,
} from "../runtime-env.js";

const BACKUP_FILE_SUFFIXES = ["", "-shm", "-wal"] as const;

export type RuntimePaths = {
  config: ReturnType<typeof resolveConfig>;
  instancePath: string;
  productDbPath: string;
  smithersDbPath: string;
  runtimeEnvPath: string;
};

export type BackupResult = {
  backupPath: string;
  copiedFiles: string[];
  manifestPath: string;
};

export type RestoreResult = {
  sourcePath: string;
  restoredFiles: string[];
};

export function resolveRuntimePaths(
  env: NodeJS.ProcessEnv = process.env,
  options: { cwd?: string } = {},
): RuntimePaths {
  const cwd = options.cwd ?? process.cwd();
  const config = resolveConfig(env);
  const instancePath = resolveInstancePath(config, { cwd });
  const defaultSmithers = join(instancePath, "smithers.db");
  const smithersValue = getRuntimeEnvValue("SMITHERS_DB_PATH", {
    env,
    instanceDir: config.instanceDir,
    cwd,
  });
  const smithersDbPath = smithersValue
    ? resolvePathFromCwd(smithersValue, cwd)
    : defaultSmithers;
  return {
    config,
    instancePath,
    productDbPath: join(instancePath, "paperclip.db"),
    smithersDbPath,
    runtimeEnvPath: runtimeEnvFilePath(config.instanceDir, { cwd }),
  };
}

export function createDatabaseBackup(
  paths: RuntimePaths,
  options: {
    outputPath?: string;
    overwrite?: boolean;
  } = {},
): BackupResult {
  if (!existsSync(paths.productDbPath)) {
    throw new Error(`Database not found: ${paths.productDbPath}`);
  }

  const backupPath = options.outputPath
    ? resolvePathFromCwd(options.outputPath, process.cwd())
    : join(paths.instancePath, "backups", `paperclip-backup-${timestamp()}`);
  if (existsSync(backupPath) && !options.overwrite) {
    throw new Error(`Backup path already exists: ${backupPath}`);
  }
  rmSync(backupPath, { recursive: true, force: true });
  mkdirSync(backupPath, { recursive: true });

  const copiedFiles: string[] = [];
  for (const sourcePath of backupSourceFiles(paths)) {
    const destination = join(backupPath, basename(sourcePath));
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(sourcePath, destination);
    copiedFiles.push(destination);
  }

  const manifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    instanceDir: paths.config.instanceDir,
    files: copiedFiles.map((file) => basename(file)),
    environment: redactEnvMap(environmentForExport(paths, { includeOptional: true })),
  };
  const manifestPath = join(backupPath, "manifest.json");
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  return {
    backupPath,
    copiedFiles,
    manifestPath,
  };
}

export function restoreDatabaseBackup(
  sourcePath: string,
  paths: RuntimePaths,
  options: {
    force?: boolean;
  } = {},
): RestoreResult {
  const resolvedSource = resolvePathFromCwd(sourcePath, process.cwd());
  if (!existsSync(resolvedSource)) {
    throw new Error(`Backup source does not exist: ${resolvedSource}`);
  }

  const stats = statSync(resolvedSource);
  if (stats.isFile()) {
    return restoreFromFile(resolvedSource, paths, options);
  }
  if (!stats.isDirectory()) {
    throw new Error(`Backup source must be a file or directory: ${resolvedSource}`);
  }

  return restoreFromDirectory(resolvedSource, paths, options);
}

export function listAllowedHostnames(paths: RuntimePaths): string[] {
  const raw = getRuntimeEnvValue("PRIVATE_HOST_ALLOWLIST", {
    instanceDir: paths.config.instanceDir,
  });
  if (!raw) return [];
  return normalizeHostList(raw.split(","));
}

export function addAllowedHostname(paths: RuntimePaths, hostname: string): string[] {
  const list = new Set(listAllowedHostnames(paths));
  const normalized = normalizeHostname(hostname);
  if (!normalized) {
    throw new Error(`Invalid hostname: ${hostname}`);
  }
  list.add(normalized);
  const next = [...list].sort((a, b) => a.localeCompare(b));
  setRuntimeEnvValue(paths.config.instanceDir, "PRIVATE_HOST_ALLOWLIST", next.join(","));
  return next;
}

export function removeAllowedHostname(paths: RuntimePaths, hostname: string): string[] {
  const normalized = normalizeHostname(hostname);
  if (!normalized) {
    throw new Error(`Invalid hostname: ${hostname}`);
  }
  const next = listAllowedHostnames(paths).filter((host) => host !== normalized);
  setRuntimeEnvValue(
    paths.config.instanceDir,
    "PRIVATE_HOST_ALLOWLIST",
    next.length > 0 ? next.join(",") : null,
  );
  return next;
}

export function exportEnvironment(
  paths: RuntimePaths,
  options: {
    redactSecrets?: boolean;
    includeExportPrefix?: boolean;
  } = {},
): string {
  const values = environmentForExport(paths, { includeOptional: true });
  const printable = options.redactSecrets === false ? values : redactEnvMap(values);
  const prefix = options.includeExportPrefix ? "export " : "";

  const lines = Object.keys(printable)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => `${prefix}${key}=${quoteEnvValue(printable[key])}`);
  return `${lines.join("\n")}\n`;
}

function backupSourceFiles(paths: RuntimePaths): string[] {
  const files = [
    ...databaseFamily(paths.productDbPath),
    ...databaseFamily(paths.smithersDbPath),
  ];
  if (existsSync(paths.runtimeEnvPath)) {
    files.push(paths.runtimeEnvPath);
  }
  return files.filter((file, index) => existsSync(file) && files.indexOf(file) === index);
}

function databaseFamily(basePath: string): string[] {
  return BACKUP_FILE_SUFFIXES.map((suffix) => `${basePath}${suffix}`);
}

function restoreFromFile(
  sourcePath: string,
  paths: RuntimePaths,
  options: { force?: boolean },
): RestoreResult {
  if (!sourcePath.endsWith(".db")) {
    throw new Error("Single-file restore requires a .db file");
  }
  if (existsSync(paths.productDbPath) && !options.force) {
    throw new Error(`Target database already exists: ${paths.productDbPath}. Use --force to overwrite.`);
  }
  mkdirSync(dirname(paths.productDbPath), { recursive: true });
  copyFileSync(sourcePath, paths.productDbPath);
  return {
    sourcePath,
    restoredFiles: [paths.productDbPath],
  };
}

function restoreFromDirectory(
  sourcePath: string,
  paths: RuntimePaths,
  options: { force?: boolean },
): RestoreResult {
  const productBase = join(sourcePath, "paperclip.db");
  if (!existsSync(productBase)) {
    throw new Error(`Backup directory is missing paperclip.db: ${sourcePath}`);
  }

  if (!options.force) {
    const existing = [paths.productDbPath, paths.smithersDbPath].find((file) => existsSync(file));
    if (existing) {
      throw new Error(`Refusing to overwrite existing database without --force: ${existing}`);
    }
  }

  const restoredFiles: string[] = [];
  for (const suffix of BACKUP_FILE_SUFFIXES) {
    const from = join(sourcePath, `paperclip.db${suffix}`);
    const to = `${paths.productDbPath}${suffix}`;
    restoreOptionalFile(from, to, restoredFiles);
  }
  for (const suffix of BACKUP_FILE_SUFFIXES) {
    const from = join(sourcePath, `smithers.db${suffix}`);
    const to = `${paths.smithersDbPath}${suffix}`;
    restoreOptionalFile(from, to, restoredFiles);
  }

  const runtimeEnvBackup = join(sourcePath, "runtime.env");
  if (existsSync(runtimeEnvBackup)) {
    restoreOptionalFile(runtimeEnvBackup, paths.runtimeEnvPath, restoredFiles);
  }

  return {
    sourcePath,
    restoredFiles,
  };
}

function restoreOptionalFile(source: string, destination: string, restoredFiles: string[]) {
  if (!existsSync(source)) return;
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
  restoredFiles.push(destination);
}

function environmentForExport(
  paths: RuntimePaths,
  options: {
    includeOptional: boolean;
  },
): Record<string, string> {
  const runtimeEnv = readRuntimeEnv(paths.config.instanceDir);
  const values: Record<string, string> = {
    INSTANCE_DIR: paths.config.instanceDir,
    DEPLOYMENT_MODE: paths.config.deploymentMode,
    EXPOSURE: paths.config.exposure,
    HOST: paths.config.host,
    PORT: String(paths.config.port),
    STORAGE_PROVIDER: paths.config.storageProvider,
    SECRET_PROVIDER: paths.config.secretProvider,
    TELEMETRY: String(paths.config.telemetry),
    PRIVATE_HOST_ALLOWLIST: getRuntimeEnvValue("PRIVATE_HOST_ALLOWLIST", {
      instanceDir: paths.config.instanceDir,
    }) ?? "",
    TRUSTED_ORIGIN_ALLOWLIST: getRuntimeEnvValue("TRUSTED_ORIGIN_ALLOWLIST", {
      instanceDir: paths.config.instanceDir,
    }) ?? "",
    MIGRATIONS_AUTO_APPLY: getRuntimeEnvValue("MIGRATIONS_AUTO_APPLY", {
      instanceDir: paths.config.instanceDir,
    }) ?? "true",
    SMITHERS_DB_PATH: getRuntimeEnvValue("SMITHERS_DB_PATH", {
      instanceDir: paths.config.instanceDir,
    }) ?? paths.smithersDbPath,
  };

  if (options.includeOptional) {
    const optionalKeys = [
      "EXTERNAL_SECRET_KEY",
      "S3_BUCKET",
      "S3_REGION",
      "S3_ENDPOINT",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
      "SMITHERS_GATEWAY_PORT",
      "SMITHERS_GATEWAY_TOKEN",
    ];
    for (const key of optionalKeys) {
      const value = getRuntimeEnvValue(key, { instanceDir: paths.config.instanceDir });
      if (value) values[key] = value;
    }
  }

  for (const [key, value] of Object.entries(runtimeEnv)) {
    if (!(key in values)) {
      values[key] = value;
    }
  }

  return values;
}

function normalizeHostList(values: string[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    const normalized = normalizeHostname(value);
    if (normalized) out.add(normalized);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

function normalizeHostname(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.includes("://")) {
    try {
      const url = new URL(trimmed);
      return normalizeHostname(url.hostname);
    } catch {
      return null;
    }
  }
  const withoutPort = trimmed.startsWith("[")
    ? (() => {
      const closing = trimmed.indexOf("]");
      return closing === -1 ? trimmed : trimmed.slice(0, closing + 1);
    })()
    : trimmed.replace(/:\d+$/, "");
  const normalized = withoutPort.toLowerCase().replace(/\.$/, "");
  return normalized.length > 0 ? normalized : null;
}

function resolvePathFromCwd(pathValue: string, cwd: string): string {
  return resolve(cwd, pathValue);
}

function quoteEnvValue(value: string): string {
  if (value === "") return '""';
  if (value === "[REDACTED]") return value;
  if (/^[A-Za-z0-9_./:-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}
