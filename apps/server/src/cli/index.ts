#!/usr/bin/env bun

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { randomInt } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  createDatabaseBackup,
  exportEnvironment,
  resolveRuntimePaths,
  restoreDatabaseBackup,
} from "./runtime-ops.js";
import { setRuntimeEnvValue } from "../runtime-env.js";

const API_BASE = process.env.PAPERCLIP_API_BASE?.trim() || "http://localhost:3100";
const DEFAULT_LIMIT = 100;
const INSTANCE_HOME_DIR = ".paperclip/instances";
const DEFAULT_INSTANCE_NAME = "default";
const DEFAULT_INSTANCE_DIR = `${INSTANCE_HOME_DIR}/${DEFAULT_INSTANCE_NAME}`;
const WORKTREE_ENV_DIR = ".paperclip/worktrees";
const WORKTREE_META_START = "<!-- PAPERCLIP_RUNTIME_BRANDING_START -->";
const WORKTREE_META_END = "<!-- PAPERCLIP_RUNTIME_BRANDING_END -->";
const WORKTREE_MODES = new Set(["minimal", "full"]);

type JsonRecord = Record<string, any>;
type WorktreeSeedMode = "minimal" | "full";

class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function main() {
  const [command, ...args] = Bun.argv.slice(2);

  try {
    switch (command) {
      case "dev":
        await dev(args);
        break;
      case "doctor":
        await doctor(args);
        break;
      case "heartbeat":
        await heartbeat(args);
        break;
      case "routine-run":
      case "routine":
        await routineRun(args);
        break;
      case "backup":
      case "db:backup":
        await backup(args);
        break;
      case "restore":
      case "db:restore":
        await restore(args);
        break;
      case "onboard":
        await onboard(args);
        break;
      case "env":
        await envCommand(args);
        break;
      case "allowed-hostname":
        await allowedHostname(args);
        break;
      case "worktree":
        await worktreeCommand(args);
        break;
      case "companies":
        await companies(args);
        break;
      case "issues":
        await issues(args);
        break;
      case "agents":
        await agents(args);
        break;
      case "-h":
      case "--help":
      case undefined:
        printHelp();
        break;
      default:
        throw new CliError(`Unknown command: ${command}`);
    }
  } catch (error) {
    if (error instanceof CliError) {
      console.error(error.message);
      if (command && command !== "-h" && command !== "--help") {
        console.error("");
        printHelp();
      }
      process.exit(error.exitCode);
    }

    if (error instanceof ApiError) {
      console.error(`API error (${error.status}): ${error.message}`);
      process.exit(1);
    }

    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

async function dev(args: string[]) {
  ensureNoArgs("dev", args);

  const serverEntry = resolve(import.meta.dir, "..", "index.ts");
  const displayPath = relative(process.cwd(), serverEntry) || serverEntry;
  console.log(`Starting server: bun ${displayPath}`);

  const child = Bun.spawn([process.execPath, serverEntry], {
    cwd: process.cwd(),
    env: process.env,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await child.exited;
  process.exit(exitCode);
}

async function doctor(args: string[]) {
  const opts = parseDoctorArgs(args);
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];

  checks.push({
    name: "bun",
    ok: Boolean(Bun.version),
    detail: Bun.version ? `version ${Bun.version}` : "version unavailable",
  });

  try {
    const { Database } = await import("bun:sqlite");
    const db = new Database(":memory:");
    const row = db.query("SELECT sqlite_version() AS version").get() as { version?: string };
    db.close();
    checks.push({
      name: "sqlite",
      ok: true,
      detail: row.version ? `version ${row.version}` : "available",
    });
  } catch (error) {
    checks.push({
      name: "sqlite",
      ok: false,
      detail: errorMessage(error),
    });
  }

  const instanceDir = resolveCurrentInstanceDir();
  if (existsSync(instanceDir)) {
    checks.push({
      name: "instance_dir",
      ok: true,
      detail: instanceDir,
    });
  } else if (opts.repair) {
    mkdirSync(instanceDir, { recursive: true });
    ensureInstanceSubdirs(instanceDir);
    checks.push({
      name: "instance_dir",
      ok: true,
      detail: `${instanceDir} (created)`,
    });
  } else {
    checks.push({
      name: "instance_dir",
      ok: false,
      detail: `${instanceDir} (missing; run with --repair to create)`,
    });
  }

  const dbPath = databasePath(instanceDir);
  if (existsSync(dbPath)) {
    checks.push({
      name: "database",
      ok: true,
      detail: dbPath,
    });
  } else if (opts.repair) {
    mkdirSync(dirname(dbPath), { recursive: true });
    const { Database } = await import("bun:sqlite");
    const db = new Database(dbPath);
    db.close();
    checks.push({
      name: "database",
      ok: true,
      detail: `${dbPath} (created)`,
    });
  } else {
    checks.push({
      name: "database",
      ok: false,
      detail: `${dbPath} (missing; run with --repair to create)`,
    });
  }

  try {
    const health = await apiJson<JsonRecord>("/api/health", { timeoutMs: 2500 });
    checks.push({
      name: "api",
      ok: health.status === "ok",
      detail: `${API_BASE}/api/health status=${health.status ?? "unknown"}`,
    });
  } catch (error) {
    checks.push({
      name: "api",
      ok: false,
      detail: errorMessage(error),
    });
  }

  if (opts.json) {
    console.log(JSON.stringify({ checks }, null, 2));
  } else {
    console.log("Paperclip doctor");
    for (const check of checks) {
      console.log(`${check.ok ? "ok" : "fail"} ${check.name}: ${check.detail}`);
    }
  }

  if (checks.some((check) => !check.ok)) {
    process.exit(1);
  }
}

async function heartbeat(args: string[]) {
  const parsed = parseHeartbeatArgs(args);

  const query = parsed.companyId
    ? `?companyId=${encodeURIComponent(parsed.companyId)}`
    : "";
  const run = await apiJson<JsonRecord>(
    `/api/agents/${encodeURIComponent(parsed.agentId)}/heartbeat/invoke${query}`,
    {
      method: "POST",
      body: {
        source: parsed.source,
        triggerDetail: parsed.trigger,
        reason: parsed.reason,
      },
    },
  );

  console.log(`Heartbeat queued: ${run.id ?? run.runId ?? "unknown"}`);
  if (run.status) console.log(`Status: ${run.status}`);
  if (run.agentId) console.log(`Agent: ${run.agentId}`);
  if (run.companyId) console.log(`Company: ${run.companyId}`);
}

async function routineRun(args: string[]) {
  const parsed = parseRoutineRunArgs(args);

  let payload: JsonRecord = {};
  if (parsed.payloadJson) {
    const decoded = safeJson(parsed.payloadJson);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      throw new CliError("--payload must be a JSON object");
    }
    payload = decoded as JsonRecord;
  }

  const run = await apiJson<JsonRecord>(
    `/api/companies/${encodeURIComponent(parsed.companyId)}/routines/${encodeURIComponent(parsed.routineId)}/run`,
    {
      method: "POST",
      body: {
        source: parsed.source,
        payload,
        idempotencyKey: parsed.idempotencyKey,
      },
    },
  );

  console.log(`Routine run created: ${run.id ?? run.runId ?? "unknown"}`);
  if (run.status) console.log(`Status: ${run.status}`);
  if (run.routineId) console.log(`Routine: ${run.routineId}`);
  if (run.companyId) console.log(`Company: ${run.companyId}`);
}

async function backup(args: string[]) {
  const parsed = parseBackupArgs(args);
  const env = {
    ...process.env,
  };
  if (parsed.instanceName) {
    env.INSTANCE_DIR = join(INSTANCE_HOME_DIR, sanitizeWorktreeName(parsed.instanceName));
  }
  const paths = resolveRuntimePaths(env);
  const result = createDatabaseBackup(paths, {
    outputPath: parsed.output ?? undefined,
  });

  console.log(`Backup created: ${result.backupPath}`);
  console.log(`Files copied: ${result.copiedFiles.length}`);
  console.log(`Manifest: ${result.manifestPath}`);
}

async function restore(args: string[]) {
  const parsed = parseRestoreArgs(args);
  const env = {
    ...process.env,
  };
  if (parsed.instanceName) {
    env.INSTANCE_DIR = join(INSTANCE_HOME_DIR, sanitizeWorktreeName(parsed.instanceName));
  }
  const paths = resolveRuntimePaths(env);
  const result = restoreDatabaseBackup(parsed.sourcePath, paths, {
    force: parsed.force,
  });

  console.log(`Restore source: ${result.sourcePath}`);
  for (const filePath of result.restoredFiles) {
    console.log(`Restored: ${filePath}`);
  }
}

async function onboard(args: string[]) {
  ensureNoArgs("onboard", args);

  const rl = createInterface({ input, output });
  try {
    const companyName = (await rl.question("Company name: ")).trim();
    if (!companyName) {
      throw new CliError("Company name is required");
    }

    const companyDescription = (await rl.question("Description (optional): ")).trim();
    const createCeo = toBooleanAnswer((await rl.question("Create a CEO agent now? (Y/n): ")).trim(), true);

    const company = await apiJson<JsonRecord>("/api/companies", {
      method: "POST",
      body: {
        name: companyName,
        description: companyDescription || null,
      },
    });

    console.log(`Company created: ${company.name ?? companyName}`);
    console.log(`ID: ${company.id}`);

    if (createCeo) {
      const ceoName = (await rl.question("CEO name (default: CEO): ")).trim() || "CEO";
      const agent = await apiJson<JsonRecord>(`/api/companies/${encodeURIComponent(company.id)}/agents`, {
        method: "POST",
        body: {
          name: ceoName,
          role: "ceo",
          runtimeType: "claude_local",
          runtimeConfig: {},
        },
      });

      console.log(`CEO created: ${agent.name ?? ceoName}`);
      console.log(`Agent ID: ${agent.id}`);

      const runHeartbeat = toBooleanAnswer(
        (await rl.question("Trigger first heartbeat for this CEO now? (y/N): ")).trim(),
        false,
      );
      if (runHeartbeat) {
        await heartbeat([String(agent.id), "--company", String(company.id), "--trigger", "onboard", "--reason", "Onboard first heartbeat"]);
      }
    }
  } finally {
    rl.close();
  }
}

async function envCommand(args: string[]) {
  const [subcommand, ...rest] = args;
  switch (subcommand) {
    case "export":
      await envExport(rest);
      return;
    case "configure":
      await envConfigure(rest);
      return;
    default:
      throw new CliError("Usage: paperclip env <export|configure> [...options]");
  }
}

async function envExport(args: string[]) {
  let asJson = false;
  let raw = false;
  for (const arg of args) {
    if (arg === "--json") {
      asJson = true;
      continue;
    }
    if (arg === "--raw") {
      raw = true;
      continue;
    }
    throw new CliError(`Unknown option for env export: ${arg}`);
  }

  const paths = resolveRuntimePaths(process.env);
  const exportText = exportEnvironment(paths, {
    redactSecrets: !raw,
    includeExportPrefix: !asJson,
  });

  if (!asJson) {
    console.log(exportText.trimEnd());
    return;
  }

  const entries: Record<string, string> = {};
  for (const line of exportText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const normalized = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;
    const index = normalized.indexOf("=");
    if (index <= 0) continue;
    const key = normalized.slice(0, index).trim();
    const value = normalized.slice(index + 1).trim();
    entries[key] = unquoteEnvValue(value);
  }
  console.log(JSON.stringify(entries, null, 2));
}

async function envConfigure(args: string[]) {
  const sets: Record<string, string> = {};
  const unsets: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === "--set") {
      const pair = args[i + 1];
      if (!pair) throw new CliError("--set requires KEY=VALUE");
      const parsed = parseKeyValue(pair);
      sets[parsed.key] = parsed.value;
      i += 1;
      continue;
    }

    if (arg.startsWith("--set=")) {
      const parsed = parseKeyValue(arg.slice("--set=".length));
      sets[parsed.key] = parsed.value;
      continue;
    }

    if (arg === "--unset") {
      const key = args[i + 1];
      if (!key) throw new CliError("--unset requires KEY");
      unsets.push(normalizeEnvKey(key));
      i += 1;
      continue;
    }

    if (arg.startsWith("--unset=")) {
      unsets.push(normalizeEnvKey(arg.slice("--unset=".length)));
      continue;
    }

    if (arg.includes("=")) {
      const parsed = parseKeyValue(arg);
      sets[parsed.key] = parsed.value;
      continue;
    }

    throw new CliError(`Unknown option for env configure: ${arg}`);
  }

  if (Object.keys(sets).length === 0 && unsets.length === 0) {
    throw new CliError("Usage: paperclip env configure KEY=VALUE [KEY=VALUE ...] [--unset KEY]");
  }

  const envPath = resolveEnvPath();
  const current = readEnvFile(envPath);
  for (const key of unsets) {
    delete current[key];
  }
  for (const [key, value] of Object.entries(sets)) {
    current[key] = value;
  }
  writeEnvFile(envPath, current);

  console.log(`Environment updated: ${envPath}`);
}

async function allowedHostname(args: string[]) {
  if (args.length === 0) {
    throw new CliError("Usage: paperclip allowed-hostname <add|remove|list> [hostname]");
  }

  const [action, ...rest] = args;
  if (action === "list") {
    ensureNoArgs("allowed-hostname list", rest);
    const hostnames = readAllowedHostnames();
    if (hostnames.length === 0) {
      console.log("No allowed hostnames configured.");
      return;
    }
    for (const hostname of hostnames) {
      console.log(hostname);
    }
    return;
  }

  if (action === "add" || action === "remove") {
    const hostname = rest[0];
    if (!hostname) {
      throw new CliError(`Usage: paperclip allowed-hostname ${action} <hostname>`);
    }
    ensureNoArgs(`allowed-hostname ${action}`, rest.slice(1));

    const normalized = normalizeHostname(hostname);
    const current = new Set(readAllowedHostnames());
    const had = current.has(normalized);

    if (action === "add") {
      current.add(normalized);
      const next = [...current].sort((a, b) => a.localeCompare(b));
      writeAllowedHostnames(next);
      syncAllowlistEnv(next);
      console.log(had ? `Hostname already allowed: ${normalized}` : `Allowed hostname added: ${normalized}`);
      return;
    }

    current.delete(normalized);
    const next = [...current].sort((a, b) => a.localeCompare(b));
    writeAllowedHostnames(next);
    syncAllowlistEnv(next);
    console.log(had ? `Allowed hostname removed: ${normalized}` : `Hostname not found: ${normalized}`);
    return;
  }

  if (args.length === 1) {
    const normalized = normalizeHostname(action);
    const current = new Set(readAllowedHostnames());
    const had = current.has(normalized);
    current.add(normalized);
    const next = [...current].sort((a, b) => a.localeCompare(b));
    writeAllowedHostnames(next);
    syncAllowlistEnv(next);
    console.log(had ? `Hostname already allowed: ${normalized}` : `Allowed hostname added: ${normalized}`);
    return;
  }

  throw new CliError(`Unknown allowed-hostname command: ${action}`);
}

async function worktreeCommand(args: string[]) {
  const [subcommand, ...rest] = args;
  switch (subcommand) {
    case "init":
      await worktreeInit(rest);
      return;
    case "reseed":
      await worktreeReseed(rest);
      return;
    case "env":
      await worktreeEnv(rest);
      return;
    default:
      throw new CliError("Usage: paperclip worktree <init|reseed|env> [...options]");
  }
}

async function worktreeInit(args: string[]) {
  const parsed = parseWorktreeInitArgs(args, true);
  const targetInstanceDir = resolveInstanceDir(parsed.worktreeName);
  const sourceInstanceDir = resolveInstanceDir(parsed.sourceInstanceName);

  if (existsSync(targetInstanceDir) && !parsed.force) {
    throw new CliError(`Worktree instance already exists: ${targetInstanceDir} (use --force to overwrite)`);
  }

  if (parsed.force && existsSync(targetInstanceDir)) {
    rmSync(targetInstanceDir, { recursive: true, force: true });
  }

  mkdirSync(targetInstanceDir, { recursive: true });
  ensureInstanceSubdirs(targetInstanceDir);

  await seedWorktreeInstance({
    mode: parsed.seedMode,
    sourceInstanceDir,
    targetInstanceDir,
  });

  const textColor = pickReadableTextColor(parsed.color);
  const envEntries: Record<string, string> = {
    INSTANCE_DIR: targetInstanceDir,
    SMITHERS_DB_PATH: join(targetInstanceDir, "smithers.db"),
    PAPERCLIP_WORKTREE_ENABLED: "true",
    PAPERCLIP_WORKTREE_NAME: parsed.brandingName,
    PAPERCLIP_WORKTREE_COLOR: parsed.color,
    PAPERCLIP_WORKTREE_TEXT_COLOR: textColor,
  };
  const envPath = writeWorktreeEnv(parsed.worktreeName, envEntries);
  const brandingFiles = applyWorktreeUiBranding({
    name: parsed.brandingName,
    color: parsed.color,
    textColor,
  });

  console.log(`Worktree instance initialized: ${parsed.worktreeName}`);
  console.log(`Instance directory: ${targetInstanceDir}`);
  console.log(`Seed mode: ${parsed.seedMode}`);
  console.log(`Environment file: ${envPath}`);
  if (brandingFiles.length > 0) {
    console.log(`UI branding updated: ${brandingFiles.join(", ")}`);
  }
  console.log("");
  console.log("Load this environment in your shell:");
  console.log(`source ${envPath}`);
}

async function worktreeReseed(args: string[]) {
  const parsed = parseWorktreeInitArgs(args, false);
  const targetInstanceDir = resolveInstanceDir(parsed.worktreeName);
  if (!existsSync(targetInstanceDir)) {
    throw new CliError(`Worktree instance not found: ${targetInstanceDir}`);
  }

  const sourceInstanceDir = resolveInstanceDir(parsed.sourceInstanceName);
  await seedWorktreeInstance({
    mode: parsed.seedMode,
    sourceInstanceDir,
    targetInstanceDir,
  });

  console.log(`Worktree instance reseeded: ${parsed.worktreeName}`);
  console.log(`Mode: ${parsed.seedMode}`);
  console.log(`Source: ${sourceInstanceDir}`);
  console.log(`Target: ${targetInstanceDir}`);
}

async function worktreeEnv(args: string[]) {
  let worktreeName = "";
  let asJson = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      asJson = true;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new CliError(`Unknown option for worktree env: ${arg}`);
    }
    if (!worktreeName) {
      worktreeName = sanitizeWorktreeName(arg);
      continue;
    }
    throw new CliError(`Unknown option for worktree env: ${arg}`);
  }

  if (!worktreeName) {
    worktreeName = sanitizeWorktreeName(basename(process.cwd()));
  }

  const envPath = resolveWorktreeEnvPath(worktreeName);
  if (!existsSync(envPath)) {
    throw new CliError(`Worktree environment file not found: ${envPath}`);
  }

  const entries = readEnvFile(envPath);
  if (asJson) {
    console.log(JSON.stringify(entries, null, 2));
    return;
  }
  console.log(formatShellExports(entries));
}

async function companies(args: string[]) {
  ensureNoArgs("companies", args);

  const rows = await listCompanies();
  printTable(
    rows,
    [
      { header: "ID", value: (row) => row.id, max: 36 },
      { header: "Name", value: (row) => row.name, max: 32 },
      { header: "Status", value: (row) => row.status, max: 12 },
      { header: "Prefix", value: (row) => row.issuePrefix ?? row.issue_prefix, max: 8 },
    ],
    "No companies found.",
  );
}

async function issues(args: string[]) {
  const { companyId } = parseCompanyOption("issues", args);
  const rows = await listCompanyScoped("issues", companyId);

  printTable(
    rows,
    [
      { header: "Issue", value: (row) => row.identifier ?? row.id, max: 18 },
      { header: "Title", value: (row) => row.title, max: 44 },
      { header: "Status", value: (row) => row.status, max: 14 },
      { header: "Agent", value: (row) => row.agentAssigneeId ?? row.assigneeAgentId ?? "", max: 18 },
      { header: "Company", value: (row) => row.companyName ?? row.companyId ?? "", max: 24 },
    ],
    "No issues found.",
  );
}

async function agents(args: string[]) {
  const { companyId } = parseCompanyOption("agents", args);
  const rows = await listCompanyScoped("agents", companyId);

  printTable(
    rows,
    [
      { header: "ID", value: (row) => row.id, max: 36 },
      { header: "Name", value: (row) => row.name, max: 32 },
      { header: "Status", value: (row) => row.status, max: 12 },
      { header: "Role", value: (row) => row.role, max: 18 },
      { header: "Company", value: (row) => row.companyName ?? row.companyId ?? "", max: 24 },
    ],
    "No agents found.",
  );
}

async function listCompanyScoped(resource: "issues" | "agents", companyId?: string) {
  if (companyId) {
    return apiJson<JsonRecord[]>(`/api/companies/${encodeURIComponent(companyId)}/${resource}?limit=${DEFAULT_LIMIT}`);
  }

  const companyRows = await listCompanies();
  const nested = await Promise.all(
    companyRows.map(async (company) => {
      const rows = await apiJson<JsonRecord[]>(
        `/api/companies/${encodeURIComponent(company.id)}/${resource}?limit=${DEFAULT_LIMIT}`,
      );
      return rows.map((row) => ({
        ...row,
        companyName: company.name,
        companyId: row.companyId ?? company.id,
      }));
    }),
  );

  return nested.flat();
}

async function listCompanies() {
  return apiJson<JsonRecord[]>(`/api/companies?limit=${DEFAULT_LIMIT}`);
}

async function seedWorktreeInstance(input: {
  mode: WorktreeSeedMode;
  sourceInstanceDir: string;
  targetInstanceDir: string;
}) {
  if (!existsSync(input.sourceInstanceDir)) {
    throw new CliError(`Source instance does not exist: ${input.sourceInstanceDir}`);
  }

  const sourceDb = databasePath(input.sourceInstanceDir);
  const targetDb = databasePath(input.targetInstanceDir);
  if (!existsSync(sourceDb)) {
    throw new CliError(`Source database does not exist: ${sourceDb}`);
  }

  copyFileSync(sourceDb, targetDb);
  copyIfExists(`${sourceDb}-wal`, `${targetDb}-wal`);
  copyIfExists(`${sourceDb}-shm`, `${targetDb}-shm`);

  const sourceSmithers = join(input.sourceInstanceDir, "smithers.db");
  const targetSmithers = join(input.targetInstanceDir, "smithers.db");
  if (existsSync(sourceSmithers)) {
    copyFileSync(sourceSmithers, targetSmithers);
    copyIfExists(`${sourceSmithers}-wal`, `${targetSmithers}-wal`);
    copyIfExists(`${sourceSmithers}-shm`, `${targetSmithers}-shm`);
  }

  if (input.mode === "minimal") {
    await scrubMinimalProductDatabase(targetDb);
    if (existsSync(targetSmithers)) {
      await scrubMinimalSmithersDatabase(targetSmithers);
    }
  }
}

async function scrubMinimalProductDatabase(dbPath: string) {
  const { Database } = await import("bun:sqlite");
  const db = new Database(dbPath);
  try {
    const statements = [
      "DELETE FROM heartbeat_run_events",
      "DELETE FROM run_logs",
      "DELETE FROM heartbeat_runs",
      "DELETE FROM routine_runs",
      "DELETE FROM wakeup_requests",
      "DELETE FROM agent_task_sessions",
      "UPDATE agents SET status = 'idle' WHERE status IN ('running', 'error')",
      "UPDATE issues SET checkout_run_id = NULL, execution_run_id = NULL",
      "UPDATE issues SET status = 'todo' WHERE status = 'in_progress'",
    ];

    for (const statement of statements) {
      try {
        db.exec(statement);
      } catch {
        // Ignore absent tables/columns in older schemas.
      }
    }
  } finally {
    db.close();
  }
}

async function scrubMinimalSmithersDatabase(dbPath: string) {
  const { Database } = await import("bun:sqlite");
  const db = new Database(dbPath);
  try {
    const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    const tableSet = new Set(tables.map((row) => row.name));
    const truncates = [
      "_smithers_events",
      "_smithers_attempts",
      "_smithers_nodes",
      "_smithers_frames",
      "_smithers_tool_calls",
      "_smithers_runs",
      "_smithers_signals",
      "_smithers_human_requests",
    ];

    for (const table of truncates) {
      if (!tableSet.has(table)) continue;
      try {
        db.exec(`DELETE FROM ${table}`);
      } catch {
        // Ignore locked or schema differences.
      }
    }
  } finally {
    db.close();
  }
}

function parseDoctorArgs(args: string[]) {
  let repair = false;
  let json = false;
  for (const arg of args) {
    if (arg === "--repair" || arg === "--fix") {
      repair = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    throw new CliError(`Unknown option for doctor: ${arg}`);
  }
  return { repair, json };
}

function parseHeartbeatArgs(args: string[]) {
  const [agentId, ...rest] = args;
  if (!agentId) {
    throw new CliError("Usage: paperclip heartbeat <agentId> [--company <id>] [--source <source>] [--trigger <detail>] [--reason <text>]");
  }

  let companyId: string | undefined;
  let source: "timer" | "assignment" | "on_demand" | "automation" = "on_demand";
  let trigger = "cli";
  let reason = "CLI heartbeat";

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--company") {
      companyId = rest[++i];
      if (!companyId) throw new CliError("--company requires a value");
      continue;
    }
    if (arg.startsWith("--company=")) {
      companyId = arg.slice("--company=".length);
      if (!companyId) throw new CliError("--company requires a value");
      continue;
    }
    if (arg === "--source") {
      const value = rest[++i];
      if (!value) throw new CliError("--source requires a value");
      if (value !== "timer" && value !== "assignment" && value !== "on_demand" && value !== "automation") {
        throw new CliError("--source must be one of: timer, assignment, on_demand, automation");
      }
      source = value;
      continue;
    }
    if (arg.startsWith("--source=")) {
      const value = arg.slice("--source=".length);
      if (value !== "timer" && value !== "assignment" && value !== "on_demand" && value !== "automation") {
        throw new CliError("--source must be one of: timer, assignment, on_demand, automation");
      }
      source = value;
      continue;
    }
    if (arg === "--trigger") {
      const value = rest[++i];
      if (!value) throw new CliError("--trigger requires a value");
      trigger = value;
      continue;
    }
    if (arg.startsWith("--trigger=")) {
      trigger = arg.slice("--trigger=".length);
      continue;
    }
    if (arg === "--reason") {
      const value = rest[++i];
      if (!value) throw new CliError("--reason requires a value");
      reason = value;
      continue;
    }
    if (arg.startsWith("--reason=")) {
      reason = arg.slice("--reason=".length);
      continue;
    }
    throw new CliError(`Unknown option for heartbeat: ${arg}`);
  }

  return {
    agentId,
    companyId,
    source,
    trigger,
    reason,
  };
}

function parseRoutineRunArgs(args: string[]) {
  const [first, ...rest] = args;
  let routineId = "";
  if (first === "run") {
    routineId = rest.shift() ?? "";
  } else {
    routineId = first ?? "";
  }
  if (!routineId) {
    throw new CliError("Usage: paperclip routine-run <routineId> --company <id> [--payload <json>] [--idempotency-key <key>] [--source <manual|api>]");
  }

  let companyId = "";
  let payloadJson = "";
  let idempotencyKey = "";
  let source: "manual" | "api" = "manual";

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--company") {
      companyId = rest[++i] ?? "";
      if (!companyId) throw new CliError("--company requires a value");
      continue;
    }
    if (arg.startsWith("--company=")) {
      companyId = arg.slice("--company=".length);
      if (!companyId) throw new CliError("--company requires a value");
      continue;
    }
    if (arg === "--payload") {
      payloadJson = rest[++i] ?? "";
      if (!payloadJson) throw new CliError("--payload requires a JSON object string");
      continue;
    }
    if (arg.startsWith("--payload=")) {
      payloadJson = arg.slice("--payload=".length);
      continue;
    }
    if (arg === "--idempotency-key") {
      idempotencyKey = rest[++i] ?? "";
      if (!idempotencyKey) throw new CliError("--idempotency-key requires a value");
      continue;
    }
    if (arg.startsWith("--idempotency-key=")) {
      idempotencyKey = arg.slice("--idempotency-key=".length);
      continue;
    }
    if (arg === "--source") {
      const value = rest[++i] ?? "";
      if (value !== "manual" && value !== "api") throw new CliError("--source must be manual or api");
      source = value;
      continue;
    }
    if (arg.startsWith("--source=")) {
      const value = arg.slice("--source=".length);
      if (value !== "manual" && value !== "api") throw new CliError("--source must be manual or api");
      source = value;
      continue;
    }

    throw new CliError(`Unknown option for routine-run: ${arg}`);
  }

  if (!companyId) {
    throw new CliError("--company is required");
  }

  return {
    routineId,
    companyId,
    payloadJson,
    idempotencyKey: idempotencyKey || null,
    source,
  };
}

function parseBackupArgs(args: string[]) {
  let output: string | null = null;
  let instanceName: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--output") {
      output = args[++i] ?? "";
      if (!output) throw new CliError("--output requires a path");
      continue;
    }
    if (arg.startsWith("--output=")) {
      output = arg.slice("--output=".length);
      if (!output) throw new CliError("--output requires a path");
      continue;
    }
    if (arg === "--instance") {
      instanceName = args[++i] ?? "";
      if (!instanceName) throw new CliError("--instance requires a name");
      continue;
    }
    if (arg.startsWith("--instance=")) {
      instanceName = arg.slice("--instance=".length);
      if (!instanceName) throw new CliError("--instance requires a name");
      continue;
    }
    throw new CliError(`Unknown option for backup: ${arg}`);
  }

  return {
    output,
    instanceName,
  };
}

function parseRestoreArgs(args: string[]) {
  let sourcePath: string | null = null;
  let instanceName: string | null = null;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--instance") {
      instanceName = args[++i] ?? "";
      if (!instanceName) throw new CliError("--instance requires a name");
      continue;
    }
    if (arg.startsWith("--instance=")) {
      instanceName = arg.slice("--instance=".length);
      if (!instanceName) throw new CliError("--instance requires a name");
      continue;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new CliError(`Unknown option for restore: ${arg}`);
    }
    if (!sourcePath) {
      sourcePath = arg;
      continue;
    }
    throw new CliError(`Unknown option for restore: ${arg}`);
  }

  if (!sourcePath) {
    throw new CliError("Usage: paperclip db:restore <backupPath> [--force] [--instance <name>]");
  }

  return {
    sourcePath,
    instanceName,
    force,
  };
}

function parseWorktreeInitArgs(args: string[], allowPositionalFallback: boolean): {
  worktreeName: string;
  sourceInstanceName: string;
  seedMode: WorktreeSeedMode;
  color: string;
  brandingName: string;
  force: boolean;
} {
  let worktreeName = "";
  let sourceInstanceName = DEFAULT_INSTANCE_NAME;
  let seedMode: WorktreeSeedMode = "minimal";
  let color = "";
  let force = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--name") {
      worktreeName = sanitizeWorktreeName(args[++i] ?? "");
      continue;
    }
    if (arg.startsWith("--name=")) {
      worktreeName = sanitizeWorktreeName(arg.slice("--name=".length));
      continue;
    }
    if (arg === "--source-instance") {
      sourceInstanceName = sanitizeWorktreeName(args[++i] ?? "");
      continue;
    }
    if (arg.startsWith("--source-instance=")) {
      sourceInstanceName = sanitizeWorktreeName(arg.slice("--source-instance=".length));
      continue;
    }
    if (arg === "--seed") {
      const value = args[++i] ?? "";
      if (!WORKTREE_MODES.has(value)) throw new CliError("--seed must be minimal or full");
      seedMode = value as WorktreeSeedMode;
      continue;
    }
    if (arg.startsWith("--seed=")) {
      const value = arg.slice("--seed=".length);
      if (!WORKTREE_MODES.has(value)) throw new CliError("--seed must be minimal or full");
      seedMode = value as WorktreeSeedMode;
      continue;
    }
    if (arg === "--color") {
      color = normalizeHexColor(args[++i] ?? "") ?? "";
      if (!color) throw new CliError("--color must be a valid hex color");
      continue;
    }
    if (arg.startsWith("--color=")) {
      color = normalizeHexColor(arg.slice("--color=".length)) ?? "";
      if (!color) throw new CliError("--color must be a valid hex color");
      continue;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new CliError(`Unknown option for worktree: ${arg}`);
    }

    if (!worktreeName) {
      worktreeName = sanitizeWorktreeName(arg);
      continue;
    }

    throw new CliError(`Unknown option for worktree: ${arg}`);
  }

  if (!worktreeName && allowPositionalFallback) {
    worktreeName = sanitizeWorktreeName(basename(process.cwd()));
  }

  if (!worktreeName) {
    throw new CliError("Worktree name is required");
  }

  if (!color) {
    color = randomWorktreeColor();
  }

  return {
    worktreeName,
    sourceInstanceName,
    seedMode,
    color,
    brandingName: worktreeName,
    force,
  };
}

function normalizeEnvKey(key: string): string {
  const normalized = key.trim();
  if (!/^[A-Z_][A-Z0-9_]*$/.test(normalized)) {
    throw new CliError(`Invalid environment variable key: ${key}`);
  }
  return normalized;
}

function parseKeyValue(pair: string): { key: string; value: string } {
  const index = pair.indexOf("=");
  if (index <= 0) {
    throw new CliError(`Expected KEY=VALUE, received: ${pair}`);
  }
  const key = normalizeEnvKey(pair.slice(0, index));
  const value = pair.slice(index + 1);
  return { key, value };
}

function resolveInstanceDir(instanceName: string): string {
  return resolve(process.cwd(), INSTANCE_HOME_DIR, sanitizeWorktreeName(instanceName));
}

function resolveCurrentInstanceDir(): string {
  const raw = process.env.INSTANCE_DIR?.trim() || DEFAULT_INSTANCE_DIR;
  return resolve(process.cwd(), raw);
}

function databasePath(instanceDir = resolveCurrentInstanceDir()): string {
  return resolve(instanceDir, "paperclip.db");
}

function ensureInstanceSubdirs(instanceDir: string) {
  const subdirs = ["storage", "secrets", "workspaces", "plugins", "tmp"];
  for (const subdir of subdirs) {
    mkdirSync(join(instanceDir, subdir), { recursive: true });
  }
}

function resolveBackupOutputPath(output: string | null, dbPath: string): string {
  if (!output) {
    return join(dirname(dbPath), `paperclip-${timestamp()}.db`);
  }

  const resolved = resolve(process.cwd(), output);
  if (resolved.endsWith(".db")) {
    return resolved;
  }

  if (existsSync(resolved)) {
    return join(resolved, `paperclip-${timestamp()}.db`);
  }

  if (output.endsWith("/")) {
    return join(resolved, `paperclip-${timestamp()}.db`);
  }

  return resolved;
}

function copyIfExists(fromPath: string, toPath: string) {
  if (!existsSync(fromPath)) return;
  copyFileSync(fromPath, toPath);
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function toBooleanAnswer(value: string, defaultValue: boolean) {
  if (!value) return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (["y", "yes", "true", "1"].includes(normalized)) return true;
  if (["n", "no", "false", "0"].includes(normalized)) return false;
  return defaultValue;
}

function resolveEnvPath() {
  return resolve(process.cwd(), ".paperclip", ".env");
}

function readEnvFile(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {};
  const text = readFileSync(filePath, "utf8");
  const out: Record<string, string> = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const normalized = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const eqIndex = normalized.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = normalized.slice(0, eqIndex).trim();
    const value = normalized.slice(eqIndex + 1).trim();
    out[key] = unquoteEnvValue(value);
  }

  return out;
}

function writeEnvFile(filePath: string, values: Record<string, string>) {
  mkdirSync(dirname(filePath), { recursive: true });
  const lines = Object.keys(values)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => `${key}=${quoteEnvValue(values[key] ?? "")}`);
  writeFileSync(filePath, `${lines.join("\n")}\n`, { mode: 0o600 });
}

function quoteEnvValue(value: string): string {
  if (value === "") return '""';
  if (/^[A-Za-z0-9_./:@%+,=-]+$/.test(value)) return value;
  return JSON.stringify(value);
}

function unquoteEnvValue(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    const unwrapped = value.slice(1, -1);
    if (value.startsWith('"')) {
      try {
        return JSON.parse(value);
      } catch {
        return unwrapped;
      }
    }
    return unwrapped;
  }
  return value;
}

function readAllowedHostnames() {
  const path = allowedHostnamesPath();
  if (!existsSync(path)) return [] as string[];
  try {
    const parsed = safeJson(readFileSync(path, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((value) => normalizeHostname(String(value)))
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function writeAllowedHostnames(hostnames: string[]) {
  const path = allowedHostnamesPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(hostnames, null, 2)}\n`);
}

function syncAllowlistEnv(hostnames: string[]) {
  const envPath = resolveEnvPath();
  const env = readEnvFile(envPath);
  env.PRIVATE_HOST_ALLOWLIST = hostnames.join(",");
  writeEnvFile(envPath, env);
  setRuntimeEnvValue(
    resolveCurrentInstanceDir(),
    "PRIVATE_HOST_ALLOWLIST",
    hostnames.length > 0 ? hostnames.join(",") : null,
  );
}

function allowedHostnamesPath() {
  return resolve(process.cwd(), ".paperclip", "allowed-hostnames.json");
}

function normalizeHostname(raw: string): string {
  const input = raw.trim();
  if (!input) {
    throw new CliError("Hostname is required");
  }

  try {
    const url = input.includes("://") ? new URL(input) : new URL(`http://${input}`);
    const hostname = url.hostname.trim().toLowerCase();
    if (!hostname) throw new CliError("Hostname is required");
    return hostname;
  } catch {
    throw new CliError(`Invalid hostname: ${raw}`);
  }
}

function sanitizeWorktreeName(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");
  if (!normalized) {
    throw new CliError(`Invalid worktree name: ${value}`);
  }
  return normalized;
}

function randomWorktreeColor(): string {
  const hue = randomInt(0, 360);
  return hslToHex(hue, 68, 56);
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const s = Math.max(0, Math.min(100, saturation)) / 100;
  const l = Math.max(0, Math.min(100, lightness)) / 100;
  const c = (1 - Math.abs((2 * l) - 1)) * s;
  const h = ((hue % 360) + 360) % 360;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - (c / 2);

  let r = 0;
  let g = 0;
  let b = 0;

  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }

  return `#${hexComponent((r + m) * 255)}${hexComponent((g + m) * 255)}${hexComponent((b + m) * 255)}`;
}

function hexComponent(value: number): string {
  return Math.round(Math.max(0, Math.min(255, value)))
    .toString(16)
    .padStart(2, "0");
}

function normalizeHexColor(raw: string): string | null {
  const input = raw.trim();
  if (!input) return null;
  const hex = input.startsWith("#") ? input.slice(1) : input;
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    return `#${hex
      .split("")
      .map((char) => `${char}${char}`)
      .join("")
      .toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    return `#${hex.toLowerCase()}`;
  }
  return null;
}

function pickReadableTextColor(background: string): string {
  const normalized = normalizeHexColor(background) ?? "#000000";
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  const luminance =
    0.2126 * relativeChannel(r) +
    0.7152 * relativeChannel(g) +
    0.0722 * relativeChannel(b);
  const whiteContrast = 1.05 / (luminance + 0.05);
  const blackContrast = (luminance + 0.05) / 0.05;
  return whiteContrast >= blackContrast ? "#f8fafc" : "#111827";
}

function relativeChannel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function resolveWorktreeEnvPath(worktreeName: string) {
  return resolve(process.cwd(), WORKTREE_ENV_DIR, `${worktreeName}.env`);
}

function writeWorktreeEnv(worktreeName: string, entries: Record<string, string>) {
  const path = resolveWorktreeEnvPath(worktreeName);
  writeEnvFile(path, entries);
  return path;
}

function applyWorktreeUiBranding(input: { name: string; color: string; textColor: string }): string[] {
  const block = [
    WORKTREE_META_START,
    `    <meta name=\"paperclip-worktree-enabled\" content=\"true\" />`,
    `    <meta name=\"paperclip-worktree-name\" content=${JSON.stringify(input.name)} />`,
    `    <meta name=\"paperclip-worktree-color\" content=${JSON.stringify(input.color)} />`,
    `    <meta name=\"paperclip-worktree-text-color\" content=${JSON.stringify(input.textColor)} />`,
    `    ${WORKTREE_META_END}`,
  ].join("\n");

  const targets = [
    resolve(process.cwd(), "apps/ui/index.html"),
    resolve(process.cwd(), "apps/ui/ui/index.html"),
  ];

  const updated: string[] = [];
  for (const target of targets) {
    if (!existsSync(target)) continue;
    const original = readFileSync(target, "utf8");
    if (!original.includes(WORKTREE_META_START) || !original.includes(WORKTREE_META_END)) continue;

    const next = original.replace(
      /<!-- PAPERCLIP_RUNTIME_BRANDING_START -->[\s\S]*?<!-- PAPERCLIP_RUNTIME_BRANDING_END -->/m,
      block,
    );
    if (next !== original) {
      writeFileSync(target, next);
      updated.push(target);
    }
  }

  return updated;
}

function formatShellExports(entries: Record<string, string>): string {
  return Object.entries(entries)
    .filter(([, value]) => typeof value === "string" && value.trim().length > 0)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, value]) => `export ${key}=${shellEscape(value)}`)
    .join("\n");
}

function shellEscape(value: string): string {
  return `'${value.replaceAll("'", `'\"'\"'`)}'`;
}

async function apiJson<T>(
  path: string,
  options: {
    method?: string;
    body?: JsonRecord;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10000);

  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? "GET",
      headers: options.body ? { "Content-Type": "application/json" } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const text = await response.text();
    const data = text ? safeJson(text) : null;

    if (!response.ok) {
      throw new ApiError(response.status, apiErrorMessage(data, text));
    }

    return data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Timed out calling ${API_BASE}${path}`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function parseCompanyOption(command: string, args: string[]) {
  let companyId: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--company") {
      const value = args[i + 1];
      if (!value) {
        throw new CliError(`Usage: paperclip ${command} [--company <id>]`);
      }
      companyId = value;
      i++;
      continue;
    }

    if (arg.startsWith("--company=")) {
      companyId = arg.slice("--company=".length);
      if (!companyId) {
        throw new CliError(`Usage: paperclip ${command} [--company <id>]`);
      }
      continue;
    }

    throw new CliError(`Unknown option for ${command}: ${arg}`);
  }

  return { companyId };
}

function ensureNoArgs(command: string, args: string[]) {
  if (args.length > 0) {
    throw new CliError(`Unknown option for ${command}: ${args[0]}`);
  }
}

function safeJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function apiErrorMessage(data: unknown, fallback: string) {
  if (data && typeof data === "object" && "error" in data) {
    const error = (data as JsonRecord).error;
    if (error && typeof error === "object" && "message" in error) {
      return String((error as JsonRecord).message);
    }
  }

  if (data && typeof data === "object" && "message" in data) {
    return String((data as JsonRecord).message);
  }

  return fallback || "Request failed";
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

type Column = {
  header: string;
  value: (row: JsonRecord) => unknown;
  max?: number;
};

function printTable(rows: JsonRecord[], columns: Column[], emptyMessage: string) {
  if (rows.length === 0) {
    console.log(emptyMessage);
    return;
  }

  const formatted = rows.map((row) =>
    columns.map((column) => truncate(formatValue(column.value(row)), column.max ?? 30)),
  );
  const widths = columns.map((column, index) =>
    Math.max(
      column.header.length,
      ...formatted.map((row) => row[index].length),
    ),
  );

  console.log(columns.map((column, index) => column.header.padEnd(widths[index])).join("  "));
  console.log(widths.map((width) => "-".repeat(width)).join("  "));
  for (const row of formatted) {
    console.log(row.map((value, index) => value.padEnd(widths[index])).join("  "));
  }
}

function formatValue(value: unknown) {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function truncate(value: string, max: number) {
  if (value.length <= max) return value;
  if (max <= 3) return value.slice(0, max);
  return `${value.slice(0, max - 3)}...`;
}

function printHelp() {
  console.log(`Usage: paperclip <command>

Commands:
  dev                                        Start the server
  doctor [--repair] [--json]                 Check Bun, SQLite, instance paths, DB, and API health
  onboard                                    Interactive onboarding wizard (company + optional CEO)
  env export [--json] [--raw]                Print deployment/runtime env exports
  env configure KEY=VALUE [--unset KEY]      Write .paperclip/.env values
  db:backup [--output <path>]                Create backup package for product + Smithers DB
  db:restore <path> [--force]                Restore product + Smithers DB from backup package
  allowed-hostname <add|remove|list> ...     Manage authenticated/private hostname allowlist
  heartbeat <agentId> [--company <id>]       Trigger one agent heartbeat safely
  routine-run <routineId> --company <id>     Trigger one routine run safely
  worktree init [name] [--seed <mode>]       Create isolated worktree instance (minimal|full)
  worktree reseed <name> [--seed <mode>]     Reseed existing isolated instance
  worktree env <name> [--json]               Print exports for a worktree instance
  companies                                  List companies
  issues [--company <id>]                    List issues
  agents [--company <id>]                    List agents`);
}

await main();
