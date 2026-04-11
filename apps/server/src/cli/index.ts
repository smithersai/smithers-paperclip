#!/usr/bin/env bun

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const API_BASE = "http://localhost:3100";
const DEFAULT_LIMIT = 100;

type JsonRecord = Record<string, any>;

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
      case "backup":
        await backup(args);
        break;
      case "onboard":
        await onboard(args);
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
  ensureNoArgs("doctor", args);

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

  try {
    const health = await apiJson<JsonRecord>("/api/health", { timeoutMs: 2500 });
    checks.push({
      name: "api",
      ok: health.status === "ok",
      detail: `${API_BASE}/api/health status=${health.status ?? "unknown"} bootstrap=${health.bootstrapStatus ?? "unknown"}`,
    });
  } catch (error) {
    checks.push({
      name: "api",
      ok: false,
      detail: errorMessage(error),
    });
  }

  console.log("Paperclip doctor");
  for (const check of checks) {
    console.log(`${check.ok ? "ok" : "fail"} ${check.name}: ${check.detail}`);
  }

  if (checks.some((check) => !check.ok)) {
    process.exit(1);
  }
}

async function heartbeat(args: string[]) {
  const [agentId, ...rest] = args;
  if (!agentId) {
    throw new CliError("Usage: paperclip heartbeat <agentId>");
  }
  ensureNoArgs("heartbeat", rest);

  const run = await apiJson<JsonRecord>(`/api/agents/${encodeURIComponent(agentId)}/heartbeat/invoke`, {
    method: "POST",
    body: {
      source: "on_demand",
      triggerDetail: "cli",
      reason: "CLI heartbeat",
    },
  });

  console.log(`Heartbeat queued: ${run.id ?? run.runId ?? "unknown"}`);
  if (run.status) console.log(`Status: ${run.status}`);
  if (run.agentId) console.log(`Agent: ${run.agentId}`);
  if (run.companyId) console.log(`Company: ${run.companyId}`);
}

async function backup(args: string[]) {
  ensureNoArgs("backup", args);

  const dbPath = databasePath();
  if (!existsSync(dbPath)) {
    throw new CliError(`Database not found: ${dbPath}`);
  }

  const backupPath = join(dirname(dbPath), `paperclip-${timestamp()}.db`);
  mkdirSync(dirname(backupPath), { recursive: true });
  copyFileSync(dbPath, backupPath);

  console.log(`Backup created: ${backupPath}`);
}

async function onboard(args: string[]) {
  ensureNoArgs("onboard", args);

  const rl = createInterface({ input, output });
  try {
    const name = (await rl.question("Company name: ")).trim();
    if (!name) {
      throw new CliError("Company name is required");
    }

    const company = await apiJson<JsonRecord>("/api/companies", {
      method: "POST",
      body: { name },
    });

    console.log(`Company created: ${company.name ?? name}`);
    console.log(`ID: ${company.id}`);
  } finally {
    rl.close();
  }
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

function databasePath() {
  return resolve(process.cwd(), process.env.INSTANCE_DIR ?? ".paperclip", "paperclip.db");
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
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
  dev                         Start the server
  doctor                      Check Bun, SQLite, and API health
  heartbeat <agentId>         Trigger an agent heartbeat
  backup                      Copy the SQLite database to a timestamped backup
  onboard                     Create a company interactively
  companies                   List companies
  issues [--company <id>]     List issues
  agents [--company <id>]     List agents`);
}

await main();
