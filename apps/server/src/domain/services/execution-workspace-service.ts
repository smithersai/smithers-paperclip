import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveConfig } from "../../config.js";
import { getSqlite } from "../db/client.js";
import { nowEpoch, parseJson } from "./helpers.js";

type Row = Record<string, any>;

const ACTIVE_RUNTIME_SERVICE_STATUSES = new Set(["starting", "running"]);
const TERMINAL_ISSUE_STATUSES = new Set(["done", "cancelled"]);

const DEFAULT_POLICY = {
  enabled: false,
  defaultMode: "shared_workspace",
  allowIssueOverride: true,
  defaultProjectWorkspaceId: null as string | null,
  workspaceStrategy: {
    type: "project_primary",
    baseRef: null as string | null,
    branchTemplate: null as string | null,
    worktreeParentDir: null as string | null,
    provisionCommand: null as string | null,
    teardownCommand: null as string | null,
  },
  workspaceRuntime: null as Record<string, unknown> | null,
  branchPolicy: null as Record<string, unknown> | null,
  pullRequestPolicy: null as Record<string, unknown> | null,
  runtimePolicy: null as Record<string, unknown> | null,
  cleanupPolicy: null as Record<string, unknown> | null,
};

type ExecutionWorkspaceRuntimeAction = "start" | "stop" | "restart";
type WorkspaceOperationPhase = "worktree_prepare" | "workspace_provision" | "workspace_teardown" | "worktree_cleanup";

type RuntimeServiceSpec = {
  name: string;
  command: string | null;
  cwd: string | null;
  port: number | null;
  url: string | null;
  lifecycle: "shared" | "ephemeral";
  reuseKey: string | null;
  provider: "local_process" | "adapter_managed";
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asJsonObject(value: unknown): Record<string, unknown> | null {
  if (!value) return null;
  if (isRecord(value)) return value;
  if (typeof value === "string") {
    const parsed = parseJson(value);
    return isRecord(parsed) ? parsed : null;
  }
  return null;
}

function dbColumns(table: string): Set<string> {
  const rows = getSqlite().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function hasColumn(table: string, column: string): boolean {
  return dbColumns(table).has(column);
}

function insertAvailable(table: string, values: Record<string, unknown>) {
  const columns = dbColumns(table);
  const keys = Object.keys(values).filter((key) => columns.has(key));
  if (keys.length === 0) return;
  const placeholders = keys.map(() => "?").join(", ");
  getSqlite()
    .prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${placeholders})`)
    .run(...(keys.map((key) => values[key]) as any[]));
}

function updateAvailable(table: string, where: Record<string, unknown>, values: Record<string, unknown>) {
  const columns = dbColumns(table);
  const setKeys = Object.keys(values).filter((key) => columns.has(key) && values[key] !== undefined);
  const whereKeys = Object.keys(where).filter((key) => columns.has(key) && where[key] !== undefined);
  if (setKeys.length === 0 || whereKeys.length === 0) return;
  const setClause = setKeys.map((key) => `${key} = ?`).join(", ");
  const whereClause = whereKeys.map((key) => `${key} = ?`).join(" AND ");
  getSqlite()
    .prepare(`UPDATE ${table} SET ${setClause} WHERE ${whereClause}`)
    .run(
      ...(([
        ...setKeys.map((key) => values[key]),
        ...whereKeys.map((key) => where[key]),
      ]) as any[]),
    );
}

function normalizeWorkspaceOperation(row: Row): Row {
  const phase =
    cleanString(row.phase) ??
    (row.operation === "workspace_teardown" ? "workspace_teardown" : "workspace_provision");
  return {
    ...row,
    execution_workspace_id: row.execution_workspace_id ?? row.workspace_id ?? null,
    phase,
    command: cleanString(row.command),
    cwd: cleanString(row.cwd),
    status: cleanString(row.status) ?? "running",
    exit_code: row.exit_code ?? null,
    log_store: cleanString(row.log_store) ?? "inline",
    log_ref: cleanString(row.log_ref),
    log_bytes: row.log_bytes ?? null,
    log_sha256: cleanString(row.log_sha256),
    log_compressed: row.log_compressed ? 1 : 0,
    stdout_excerpt: cleanString(row.stdout_excerpt),
    stderr_excerpt: cleanString(row.stderr_excerpt),
    metadata: JSON.stringify(asJsonObject(row.metadata) ?? {}),
    started_at: row.started_at ?? row.created_at ?? nowEpoch(),
    finished_at: row.finished_at ?? null,
    created_at: row.created_at ?? nowEpoch(),
    updated_at: row.updated_at ?? row.created_at ?? nowEpoch(),
  };
}

function normalizeRuntimeService(row: Row): Row {
  return {
    ...row,
    service_name: row.service_name ?? row.name ?? "runtime-service",
    scope_type:
      row.scope_type ??
      (row.execution_workspace_id
        ? "execution_workspace"
        : row.project_workspace_id
          ? "project_workspace"
          : "run"),
    status: cleanString(row.status) ?? "stopped",
    lifecycle: cleanString(row.lifecycle) ?? "ephemeral",
    provider: cleanString(row.provider) ?? "local_process",
    stop_policy: JSON.stringify(asJsonObject(row.stop_policy) ?? {}),
    cwd: cleanString(row.cwd),
    command: cleanString(row.command),
    url: cleanString(row.url),
    port: row.port ?? null,
    reuse_key: cleanString(row.reuse_key),
    provider_ref: cleanString(row.provider_ref),
    owner_agent_id: cleanString(row.owner_agent_id ?? row.agent_id),
    started_by_run_id: cleanString(row.started_by_run_id ?? row.run_id),
    last_used_at: row.last_used_at ?? row.started_at ?? nowEpoch(),
    health_status: cleanString(row.health_status) ?? "unknown",
    started_at: row.started_at ?? nowEpoch(),
    stopped_at: row.stopped_at ?? null,
    updated_at: row.updated_at ?? row.created_at ?? nowEpoch(),
    created_at: row.created_at ?? nowEpoch(),
  };
}

function normalizeExecutionWorkspace(row: Row): Row {
  return {
    ...row,
    project_id: row.project_id ?? null,
    source_issue_id: row.source_issue_id ?? row.issue_id ?? null,
    mode: cleanString(row.mode) ?? "isolated_workspace",
    strategy_type: cleanString(row.strategy_type) ?? "project_primary",
    name: cleanString(row.name) ?? "Execution workspace",
    cwd: cleanString(row.cwd ?? row.local_path),
    repo_url: cleanString(row.repo_url),
    base_ref: cleanString(row.base_ref),
    branch_name: cleanString(row.branch_name ?? row.branch),
    provider_type: cleanString(row.provider_type ?? row.provider) ?? "local_fs",
    provider_ref: cleanString(row.provider_ref),
    derived_from_execution_workspace_id: cleanString(row.derived_from_execution_workspace_id),
    last_used_at: row.last_used_at ?? row.updated_at ?? row.created_at ?? nowEpoch(),
    opened_at: row.opened_at ?? row.created_at ?? nowEpoch(),
    closed_at: row.closed_at ?? null,
    cleanup_eligible_at: row.cleanup_eligible_at ?? null,
    cleanup_reason: cleanString(row.cleanup_reason),
    config: JSON.stringify(asJsonObject(row.config) ?? {}),
    metadata: JSON.stringify(asJsonObject(row.metadata) ?? {}),
  };
}

function runGit(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function parseAheadBehind(raw: string | null): { ahead: number | null; behind: number | null } {
  if (!raw) return { ahead: null, behind: null };
  const [left, right] = raw.split(/\s+/);
  const behind = Number.parseInt(left ?? "", 10);
  const ahead = Number.parseInt(right ?? "", 10);
  return {
    ahead: Number.isFinite(ahead) ? ahead : null,
    behind: Number.isFinite(behind) ? behind : null,
  };
}

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/-{2,}/g, "-").slice(0, 80);
}

function managedWorkspaceRoot(): string {
  return resolve(resolveConfig().instanceDir, "workspaces");
}

function isManagedPath(pathValue: string | null | undefined): boolean {
  if (!pathValue) return false;
  const managedRoot = `${managedWorkspaceRoot()}${process.platform === "win32" ? "\\" : "/"}`;
  return resolve(pathValue).startsWith(managedRoot);
}

function selectExecutionWorkspaceById(id: string): Row | null {
  const row = getSqlite()
    .prepare("SELECT * FROM execution_workspaces WHERE id = ?")
    .get(id) as Row | undefined;
  return row ? normalizeExecutionWorkspace(row) : null;
}

function selectRuntimeServicesByExecutionWorkspace(id: string): Row[] {
  const column = hasColumn("runtime_services", "execution_workspace_id")
    ? "execution_workspace_id"
    : hasColumn("runtime_services", "workspace_id")
      ? "workspace_id"
      : null;
  if (!column) return [];
  const rows = getSqlite()
    .prepare(`SELECT * FROM runtime_services WHERE ${column} = ? ORDER BY created_at DESC`)
    .all(id) as Row[];
  return rows.map(normalizeRuntimeService);
}

function selectRuntimeServicesByProjectWorkspace(id: string): Row[] {
  const column = hasColumn("runtime_services", "project_workspace_id") ? "project_workspace_id" : null;
  if (!column) return [];
  const rows = getSqlite()
    .prepare(`SELECT * FROM runtime_services WHERE ${column} = ? ORDER BY created_at DESC`)
    .all(id) as Row[];
  return rows.map(normalizeRuntimeService);
}

function selectWorkspaceOperations(executionWorkspaceId: string): Row[] {
  const column = hasColumn("workspace_operations", "execution_workspace_id")
    ? "execution_workspace_id"
    : hasColumn("workspace_operations", "workspace_id")
      ? "workspace_id"
      : null;
  if (!column) return [];
  const rows = getSqlite()
    .prepare(`SELECT * FROM workspace_operations WHERE ${column} = ? ORDER BY created_at DESC`)
    .all(executionWorkspaceId) as Row[];
  return rows.map(normalizeWorkspaceOperation);
}

function buildRuntimeServiceSpecs(
  workspaceRuntime: Record<string, unknown> | null,
  fallbackCwd: string | null,
): RuntimeServiceSpec[] {
  if (!workspaceRuntime) return [];

  const servicesValue =
    (Array.isArray(workspaceRuntime.services) ? workspaceRuntime.services : null) ??
    (Array.isArray(workspaceRuntime.runtimeServices) ? workspaceRuntime.runtimeServices : null);

  if (!servicesValue) return [];

  const specs: RuntimeServiceSpec[] = [];
  for (let index = 0; index < servicesValue.length; index += 1) {
    const item = servicesValue[index];
    if (!isRecord(item)) continue;
    const name = cleanString(item.name) ?? `service-${index + 1}`;
    const reuseScope = cleanString(item.reuseScope);
    const reuseKey = cleanString(item.reuseKey ?? item.reuse_key) ??
      (reuseScope === "project_workspace" ? name : null);
    const lifecycleRaw = cleanString(item.lifecycle);
    const lifecycle = lifecycleRaw === "shared" ? "shared" : "ephemeral";
    const providerRaw = cleanString(item.provider);
    const provider = providerRaw === "adapter_managed" ? "adapter_managed" : "local_process";
    let port: number | null = null;
    if (typeof item.port === "number" && Number.isFinite(item.port)) {
      port = Math.max(1, Math.min(Math.floor(item.port), 65535));
    } else if (isRecord(item.port) && typeof item.port.value === "number") {
      const value = item.port.value;
      port = Number.isFinite(value) ? Math.max(1, Math.min(Math.floor(value), 65535)) : null;
    }
    const urlFromExpose =
      isRecord(item.expose) && cleanString(item.expose.urlTemplate)
        ? cleanString(item.expose.urlTemplate)
        : null;

    specs.push({
      name,
      command: cleanString(item.command),
      cwd: cleanString(item.cwd) ?? fallbackCwd,
      port,
      url: cleanString(item.url) ?? urlFromExpose ?? (port ? `http://127.0.0.1:${port}` : null),
      lifecycle,
      reuseKey,
      provider,
    });
  }

  return specs;
}

function ensureManagedCheckout(projectWorkspace: Row): string | null {
  const existingCwd =
    cleanString(projectWorkspace.cwd) ??
    cleanString(projectWorkspace.local_cwd) ??
    cleanString(projectWorkspace.local_path);
  if (existingCwd) return existingCwd;

  const repoUrl = cleanString(projectWorkspace.repo_url);
  if (!repoUrl) return null;

  const checkoutRoot = resolve(managedWorkspaceRoot(), "managed-checkouts", String(projectWorkspace.id));
  mkdirSync(checkoutRoot, { recursive: true });
  if (!existsSync(join(checkoutRoot, ".git"))) {
    execFileSync("git", ["clone", repoUrl, checkoutRoot], { stdio: "pipe" });
  }
  const defaultRef =
    cleanString(projectWorkspace.default_ref) ??
    cleanString(projectWorkspace.repo_ref) ??
    "main";
  runGit(checkoutRoot, ["fetch", "--all"]);
  runGit(checkoutRoot, ["checkout", defaultRef]);
  return checkoutRoot;
}

function applyTemplate(template: string, params: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_full, key: string) => params[key] ?? "");
}

function executionWorkspacePath(issue: Row, projectWorkspace: Row | null, worktreeParentDir: string | null): string {
  const identifier = sanitizeSegment(cleanString(issue.identifier) ?? String(issue.id));
  const preferredParent = cleanString(worktreeParentDir);
  if (preferredParent) {
    const parent = preferredParent.startsWith("/")
      ? preferredParent
      : resolve(managedWorkspaceRoot(), preferredParent);
    mkdirSync(parent, { recursive: true });
    return resolve(parent, identifier);
  }
  const parent = resolve(managedWorkspaceRoot(), "isolated");
  mkdirSync(parent, { recursive: true });
  if (projectWorkspace?.project_id) {
    return resolve(parent, sanitizeSegment(String(projectWorkspace.project_id)), identifier);
  }
  return resolve(parent, identifier);
}

function inspectGitReadiness(workspace: Row): Row | null {
  const workspacePath = cleanString(workspace.cwd ?? workspace.local_path);
  if (!workspacePath || !existsSync(workspacePath)) return null;

  const isGit = runGit(workspacePath, ["rev-parse", "--is-inside-work-tree"]);
  if (isGit !== "true") return null;

  const repoRoot = runGit(workspacePath, ["rev-parse", "--show-toplevel"]);
  const branchName = runGit(workspacePath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const statusRaw = runGit(workspacePath, ["status", "--porcelain"]) ?? "";
  const statusLines = statusRaw.split("\n").filter((line) => line.length > 0);
  const untrackedEntryCount = statusLines.filter((line) => line.startsWith("?? ")).length;
  const dirtyEntryCount = statusLines.length - untrackedEntryCount;
  const baseRef = cleanString(workspace.base_ref);

  const aheadBehind = baseRef
    ? parseAheadBehind(runGit(workspacePath, ["rev-list", "--left-right", "--count", `${baseRef}...HEAD`]))
    : { ahead: null, behind: null };

  let isMergedIntoBase: boolean | null = null;
  if (baseRef) {
    const probe = spawnSync("git", ["-C", workspacePath, "merge-base", "--is-ancestor", "HEAD", baseRef], {
      stdio: "ignore",
    });
    if (probe.status === 0) isMergedIntoBase = true;
    if (probe.status === 1) isMergedIntoBase = false;
  }

  return {
    repoRoot,
    workspacePath,
    branchName,
    baseRef,
    hasDirtyTrackedFiles: dirtyEntryCount > 0,
    hasUntrackedFiles: untrackedEntryCount > 0,
    dirtyEntryCount,
    untrackedEntryCount,
    aheadCount: aheadBehind.ahead,
    behindCount: aheadBehind.behind,
    isMergedIntoBase,
    createdByRuntime: isManagedPath(workspacePath),
  };
}

function recordWorkspaceOperation(input: {
  companyId: string;
  executionWorkspaceId: string | null;
  phase: WorkspaceOperationPhase;
  status: "running" | "succeeded" | "failed" | "skipped";
  command?: string | null;
  cwd?: string | null;
  exitCode?: number | null;
  stdoutExcerpt?: string | null;
  stderrExcerpt?: string | null;
  metadata?: Record<string, unknown> | null;
}): Row {
  const now = nowEpoch();
  const operationId = randomUUID();
  const normalized = normalizeWorkspaceOperation({
    id: operationId,
    company_id: input.companyId,
    execution_workspace_id: input.executionWorkspaceId,
    workspace_id: input.executionWorkspaceId ?? operationId,
    heartbeat_run_id: null,
    phase: input.phase,
    operation: input.phase,
    command: input.command ?? null,
    cwd: input.cwd ?? null,
    status: input.status,
    exit_code: input.exitCode ?? null,
    log_store: "inline",
    log_ref: operationId,
    log_bytes: 0,
    log_sha256: null,
    log_compressed: 0,
    stdout_excerpt: input.stdoutExcerpt ?? null,
    stderr_excerpt: input.stderrExcerpt ?? null,
    metadata: input.metadata ?? {},
    logs: JSON.stringify([
      {
        phase: input.phase,
        status: input.status,
        stdout: input.stdoutExcerpt ?? null,
        stderr: input.stderrExcerpt ?? null,
      },
    ]),
    started_at: now,
    finished_at: now,
    created_at: now,
    updated_at: now,
  });
  insertAvailable("workspace_operations", normalized);
  return normalized;
}

function runWorkspaceCommand(input: {
  command: string;
  cwd: string | null;
  companyId: string;
  executionWorkspaceId: string | null;
  phase: WorkspaceOperationPhase;
}): Row {
  const result = spawnSync("bash", ["-lc", input.command], {
    cwd: input.cwd ?? undefined,
    encoding: "utf8",
  });
  const status = result.status === 0 ? "succeeded" : "failed";
  return recordWorkspaceOperation({
    companyId: input.companyId,
    executionWorkspaceId: input.executionWorkspaceId,
    phase: input.phase,
    status,
    command: input.command,
    cwd: input.cwd,
    exitCode: result.status ?? null,
    stdoutExcerpt: cleanString(result.stdout)?.slice(0, 4000) ?? null,
    stderrExcerpt: cleanString(result.stderr)?.slice(0, 4000) ?? null,
    metadata: null,
  });
}

function startRuntimeServicesForExecutionWorkspace(workspace: Row, action: ExecutionWorkspaceRuntimeAction): string[] {
  const now = nowEpoch();
  const config = asJsonObject(workspace.config);
  const projectWorkspaceRow = getSqlite()
    .prepare("SELECT runtime_config FROM project_workspaces WHERE id = ?")
    .get(workspace.project_workspace_id) as { runtime_config?: string | null } | undefined;
  const projectRuntime = asJsonObject(projectWorkspaceRow?.runtime_config);
  const workspaceRuntime =
    asJsonObject(config?.workspaceRuntime) ??
    asJsonObject(projectRuntime?.workspaceRuntime) ??
    projectRuntime ??
    null;

  const specs = buildRuntimeServiceSpecs(workspaceRuntime, cleanString(workspace.cwd));
  if (action !== "start") {
    const column = hasColumn("runtime_services", "execution_workspace_id")
      ? "execution_workspace_id"
      : hasColumn("runtime_services", "workspace_id")
        ? "workspace_id"
        : null;
    if (column) {
      const updateBits = ["status = 'stopped'"];
      const params: any[] = [];
      if (hasColumn("runtime_services", "stopped_at")) {
        updateBits.push("stopped_at = ?");
        params.push(now);
      }
      if (hasColumn("runtime_services", "updated_at")) {
        updateBits.push("updated_at = ?");
        params.push(now);
      }
      params.push(workspace.id);
      getSqlite()
        .prepare(`UPDATE runtime_services SET ${updateBits.join(", ")} WHERE ${column} = ?`)
        .run(...params);
    }
  }
  if (action === "stop") return [];

  const startedIds: string[] = [];
  for (const spec of specs) {
    let adoptedId: string | null = null;
    if (spec.lifecycle === "shared" && spec.reuseKey) {
      const row = getSqlite()
        .prepare(
          `SELECT * FROM runtime_services
           WHERE company_id = ? AND COALESCE(reuse_key, '') = ? AND status IN ('starting','running')
           ORDER BY COALESCE(last_used_at, started_at, created_at) DESC
           LIMIT 1`,
        )
        .get(workspace.company_id, spec.reuseKey) as Row | undefined;
      if (row) {
        adoptedId = String(row.id);
        updateAvailable(
          "runtime_services",
          { id: adoptedId },
          {
            last_used_at: now,
            updated_at: now,
            execution_workspace_id: workspace.id,
          },
        );
      }
    }
    if (adoptedId) {
      startedIds.push(adoptedId);
      continue;
    }

    const id = randomUUID();
    const values = normalizeRuntimeService({
      id,
      company_id: workspace.company_id,
      project_id: workspace.project_id ?? null,
      project_workspace_id: workspace.project_workspace_id ?? null,
      execution_workspace_id: workspace.id,
      issue_id: workspace.source_issue_id ?? workspace.issue_id ?? null,
      scope_type: "execution_workspace",
      scope_id: workspace.id,
      service_name: spec.name,
      name: spec.name,
      status: "running",
      lifecycle: spec.lifecycle,
      reuse_key: spec.reuseKey,
      command: spec.command,
      cwd: spec.cwd,
      port: spec.port,
      url: spec.url,
      provider: spec.provider,
      provider_ref: null,
      owner_agent_id: workspace.agent_id ?? null,
      started_by_run_id: workspace.run_id ?? null,
      last_used_at: now,
      started_at: now,
      stopped_at: null,
      stop_policy: {},
      health_status: "unknown",
      created_at: now,
      updated_at: now,
    });
    insertAvailable("runtime_services", values);
    startedIds.push(id);
  }
  return startedIds;
}

function startRuntimeServicesForProjectWorkspace(projectWorkspace: Row, action: ExecutionWorkspaceRuntimeAction): string[] {
  const now = nowEpoch();
  const runtimeConfig = asJsonObject(projectWorkspace.runtime_config);
  const workspaceRuntime = asJsonObject(runtimeConfig?.workspaceRuntime) ?? runtimeConfig ?? null;
  const specs = buildRuntimeServiceSpecs(workspaceRuntime, cleanString(projectWorkspace.cwd ?? projectWorkspace.local_cwd));

  if (action !== "start") {
    const column = hasColumn("runtime_services", "project_workspace_id") ? "project_workspace_id" : null;
    if (column) {
      const updateBits = ["status = 'stopped'"];
      const params: any[] = [];
      if (hasColumn("runtime_services", "stopped_at")) {
        updateBits.push("stopped_at = ?");
        params.push(now);
      }
      if (hasColumn("runtime_services", "updated_at")) {
        updateBits.push("updated_at = ?");
        params.push(now);
      }
      params.push(projectWorkspace.id);
      getSqlite()
        .prepare(`UPDATE runtime_services SET ${updateBits.join(", ")} WHERE ${column} = ?`)
        .run(...params);
    }
  }
  if (action === "stop") return [];

  const startedIds: string[] = [];
  for (const spec of specs) {
    let adoptedId: string | null = null;
    if (spec.lifecycle === "shared" && spec.reuseKey) {
      const row = getSqlite()
        .prepare(
          `SELECT * FROM runtime_services
           WHERE company_id = ? AND COALESCE(reuse_key, '') = ? AND status IN ('starting','running')
           ORDER BY COALESCE(last_used_at, started_at, created_at) DESC
           LIMIT 1`,
        )
        .get(projectWorkspace.company_id, spec.reuseKey) as Row | undefined;
      if (row) {
        adoptedId = String(row.id);
        updateAvailable(
          "runtime_services",
          { id: adoptedId },
          {
            last_used_at: now,
            updated_at: now,
            project_workspace_id: projectWorkspace.id,
          },
        );
      }
    }
    if (adoptedId) {
      startedIds.push(adoptedId);
      continue;
    }

    const id = randomUUID();
    const values = normalizeRuntimeService({
      id,
      company_id: projectWorkspace.company_id,
      project_id: projectWorkspace.project_id,
      project_workspace_id: projectWorkspace.id,
      execution_workspace_id: null,
      issue_id: null,
      scope_type: "project_workspace",
      scope_id: projectWorkspace.id,
      service_name: spec.name,
      name: spec.name,
      status: "running",
      lifecycle: spec.lifecycle,
      reuse_key: spec.reuseKey,
      command: spec.command,
      cwd: spec.cwd,
      port: spec.port,
      url: spec.url,
      provider: spec.provider,
      provider_ref: null,
      owner_agent_id: null,
      started_by_run_id: null,
      last_used_at: now,
      started_at: now,
      stopped_at: null,
      stop_policy: {},
      health_status: "unknown",
      created_at: now,
      updated_at: now,
    });
    insertAvailable("runtime_services", values);
    startedIds.push(id);
  }
  return startedIds;
}

function ensureGitWorktree(input: {
  sourceRepoPath: string;
  targetPath: string;
  branchName: string;
  baseRef: string;
}): { path: string; branchName: string; baseRef: string } {
  mkdirSync(resolve(input.targetPath, ".."), { recursive: true });
  if (!existsSync(input.targetPath)) {
    execFileSync(
      "git",
      ["-C", input.sourceRepoPath, "worktree", "add", "-B", input.branchName, input.targetPath, input.baseRef],
      { stdio: "pipe" },
    );
  }
  return {
    path: input.targetPath,
    branchName: input.branchName,
    baseRef: input.baseRef,
  };
}

export const executionWorkspaceService = {
  parseProjectWorkspacePolicy(raw: unknown) {
    if (raw == null) return { ...DEFAULT_POLICY };
    if (typeof raw === "string") {
      const parsed = asJsonObject(raw);
      if (parsed) {
        return this.parseProjectWorkspacePolicy(parsed);
      }
      if (raw === "isolated_workspace" || raw === "shared_workspace" || raw === "operator_branch") {
        return {
          ...DEFAULT_POLICY,
          enabled: true,
          defaultMode: raw,
          workspaceStrategy: {
            ...DEFAULT_POLICY.workspaceStrategy,
            type: raw === "isolated_workspace" ? "git_worktree" : "project_primary",
          },
        };
      }
      return { ...DEFAULT_POLICY };
    }
    if (!isRecord(raw)) return { ...DEFAULT_POLICY };

    const nested = isRecord(raw.executionWorkspacePolicy) ? raw.executionWorkspacePolicy : raw;
    const mode = cleanString(nested.defaultMode);
    const strategy = isRecord(nested.workspaceStrategy) ? nested.workspaceStrategy : null;
    return {
      enabled: typeof nested.enabled === "boolean" ? nested.enabled : true,
      defaultMode:
        mode === "isolated_workspace" ||
        mode === "operator_branch" ||
        mode === "shared_workspace" ||
        mode === "adapter_default"
          ? mode
          : "shared_workspace",
      allowIssueOverride:
        typeof nested.allowIssueOverride === "boolean" ? nested.allowIssueOverride : true,
      defaultProjectWorkspaceId: cleanString(nested.defaultProjectWorkspaceId),
      workspaceStrategy: {
        type:
          cleanString(strategy?.type) === "git_worktree" ||
          cleanString(strategy?.type) === "adapter_managed" ||
          cleanString(strategy?.type) === "cloud_sandbox" ||
          cleanString(strategy?.type) === "project_primary"
            ? (cleanString(strategy?.type) as
                | "project_primary"
                | "git_worktree"
                | "adapter_managed"
                | "cloud_sandbox")
            : "project_primary",
        baseRef: cleanString(strategy?.baseRef),
        branchTemplate: cleanString(strategy?.branchTemplate),
        worktreeParentDir: cleanString(strategy?.worktreeParentDir),
        provisionCommand: cleanString(strategy?.provisionCommand),
        teardownCommand: cleanString(strategy?.teardownCommand),
      },
      workspaceRuntime: asJsonObject(nested.workspaceRuntime),
      branchPolicy: asJsonObject(nested.branchPolicy),
      pullRequestPolicy: asJsonObject(nested.pullRequestPolicy),
      runtimePolicy: asJsonObject(nested.runtimePolicy),
      cleanupPolicy: asJsonObject(nested.cleanupPolicy),
    };
  },

  list(companyId: string, filters: {
    projectId?: string | null;
    projectWorkspaceId?: string | null;
    issueId?: string | null;
    status?: string | null;
    reuseEligible?: boolean;
    limit?: number;
    offset?: number;
  }) {
    const limit = Math.max(1, Math.min(Number(filters.limit ?? 100), 200));
    const offset = Math.max(0, Number(filters.offset ?? 0));
    const clauses: string[] = ["company_id = ?"];
    const params: any[] = [companyId];

    if (filters.projectId && hasColumn("execution_workspaces", "project_id")) {
      clauses.push("project_id = ?");
      params.push(filters.projectId);
    }
    if (filters.projectWorkspaceId && hasColumn("execution_workspaces", "project_workspace_id")) {
      clauses.push("project_workspace_id = ?");
      params.push(filters.projectWorkspaceId);
    }
    if (filters.issueId) {
      if (hasColumn("execution_workspaces", "source_issue_id")) {
        clauses.push("source_issue_id = ?");
        params.push(filters.issueId);
      } else if (hasColumn("execution_workspaces", "issue_id")) {
        clauses.push("issue_id = ?");
        params.push(filters.issueId);
      }
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }
    if (filters.reuseEligible) {
      clauses.push("status IN ('active','idle')");
    }

    const rows = getSqlite()
      .prepare(
        `SELECT * FROM execution_workspaces
         WHERE ${clauses.join(" AND ")}
         ORDER BY COALESCE(last_used_at, opened_at, created_at) DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Row[];
    return rows.map(normalizeExecutionWorkspace);
  },

  get(id: string) {
    return selectExecutionWorkspaceById(id);
  },

  getDetail(id: string) {
    const workspace = selectExecutionWorkspaceById(id);
    if (!workspace) return null;
    const issues = getSqlite()
      .prepare(
        "SELECT id, identifier, title, status FROM issues WHERE execution_workspace_id = ? ORDER BY created_at DESC",
      )
      .all(id) as Row[];
    const operations = selectWorkspaceOperations(id);
    const runtimeServices = selectRuntimeServicesByExecutionWorkspace(id);

    return {
      ...workspace,
      issues,
      operations,
      runtimeServices,
      services: runtimeServices,
    };
  },

  realizeForIssue(input: {
    companyId: string;
    issueId: string;
    runId?: string | null;
    agentId?: string | null;
  }) {
    const issue = getSqlite()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(input.issueId, input.companyId) as Row | undefined;
    if (!issue) {
      throw new Error("Issue not found");
    }

    const existingId = cleanString(issue.execution_workspace_id);
    if (existingId) {
      const existing = selectExecutionWorkspaceById(existingId);
      if (existing && existing.status !== "archived" && existing.status !== "cleanup_failed") {
        updateAvailable(
          "execution_workspaces",
          { id: existing.id },
          { last_used_at: nowEpoch(), updated_at: nowEpoch() },
        );
        return existing;
      }
    }

    const project = issue.project_id
      ? (getSqlite().prepare("SELECT * FROM projects WHERE id = ? AND company_id = ?").get(
          issue.project_id,
          input.companyId,
        ) as Row | undefined)
      : undefined;
    const projectWorkspace =
      (issue.project_workspace_id
        ? getSqlite().prepare("SELECT * FROM project_workspaces WHERE id = ?").get(issue.project_workspace_id)
        : null) as Row | null;
    const policy = this.parseProjectWorkspacePolicy(
      project?.execution_workspace_policy ?? project?.workspace_policy ?? null,
    );

    const preference = cleanString(issue.execution_workspace_preference);
    const selectedMode =
      preference && preference !== "inherit"
        ? preference
        : policy.enabled
          ? policy.defaultMode
          : "shared_workspace";

    if (selectedMode === "shared_workspace" || selectedMode === "adapter_default" || selectedMode === "agent_default") {
      return null;
    }

    if (
      selectedMode === "reuse_existing" &&
      hasColumn("execution_workspaces", "project_workspace_id")
    ) {
      const row = getSqlite()
        .prepare(
          `SELECT * FROM execution_workspaces
           WHERE company_id = ? AND project_workspace_id = ? AND status IN ('active','idle')
           ORDER BY COALESCE(last_used_at, created_at) DESC
           LIMIT 1`,
        )
        .get(input.companyId, issue.project_workspace_id) as Row | undefined;
      if (row) {
        updateAvailable("issues", { id: issue.id }, {
          execution_workspace_id: row.id,
          updated_at: nowEpoch(),
        });
        return normalizeExecutionWorkspace(row);
      }
    }

    const strategy = policy.workspaceStrategy.type;
    const now = nowEpoch();
    const id = randomUUID();
    const name = `${cleanString(issue.identifier) ?? issue.id} workspace`;
    const mode = selectedMode === "operator_branch" ? "operator_branch" : "isolated_workspace";
    const branchTemplate = cleanString(policy.workspaceStrategy.branchTemplate) ?? "paperclip/{{issue}}";
    const branchName = sanitizeSegment(
      applyTemplate(branchTemplate, { issue: cleanString(issue.identifier) ?? String(issue.id) }),
    );
    const baseRef =
      cleanString(policy.workspaceStrategy.baseRef) ??
      cleanString(projectWorkspace?.default_ref) ??
      "main";

    let cwd: string | null =
      cleanString(projectWorkspace?.cwd) ??
      cleanString(projectWorkspace?.local_cwd) ??
      cleanString(projectWorkspace?.local_path);

    if (strategy === "git_worktree") {
      const sourceRepoPath = cwd ?? ensureManagedCheckout(projectWorkspace ?? {});
      if (sourceRepoPath) {
        const targetPath = executionWorkspacePath(
          issue,
          projectWorkspace,
          cleanString(policy.workspaceStrategy.worktreeParentDir),
        );
        const prepared = ensureGitWorktree({
          sourceRepoPath,
          targetPath,
          branchName,
          baseRef,
        });
        cwd = prepared.path;
        recordWorkspaceOperation({
          companyId: input.companyId,
          executionWorkspaceId: id,
          phase: "worktree_prepare",
          status: "succeeded",
          command: `git -C ${sourceRepoPath} worktree add -B ${branchName} ${targetPath} ${baseRef}`,
          cwd: sourceRepoPath,
          metadata: { issueId: issue.id },
        });
      }
    } else if (!cwd && projectWorkspace) {
      cwd = ensureManagedCheckout(projectWorkspace);
    }

    const workspaceConfig = {
      provisionCommand:
        cleanString(policy.workspaceStrategy.provisionCommand) ??
        cleanString(projectWorkspace?.setup_command) ??
        null,
      teardownCommand:
        cleanString(policy.workspaceStrategy.teardownCommand) ??
        null,
      cleanupCommand: cleanString(projectWorkspace?.cleanup_command),
      workspaceRuntime: policy.workspaceRuntime,
      desiredState: "running",
    };
    const metadata = {
      issueId: issue.id,
      projectWorkspaceId: issue.project_workspace_id ?? null,
      createdByWorkflow: "workspace.realize",
      strategy,
      mode,
    };

    const row = normalizeExecutionWorkspace({
      id,
      company_id: input.companyId,
      project_id: issue.project_id ?? null,
      project_workspace_id: issue.project_workspace_id ?? null,
      source_issue_id: issue.id,
      issue_id: issue.id,
      agent_id: input.agentId ?? issue.agent_assignee_id ?? null,
      run_id: input.runId ?? null,
      mode,
      strategy_type: strategy,
      name,
      status: "active",
      cwd,
      local_path: cwd,
      repo_url: cleanString(projectWorkspace?.repo_url),
      base_ref: baseRef,
      branch_name: branchName,
      branch: branchName,
      provider_type: strategy === "git_worktree" ? "git_worktree" : "local_fs",
      provider: strategy === "git_worktree" ? "git_worktree" : "local_fs",
      provider_ref: null,
      derived_from_execution_workspace_id: null,
      last_used_at: now,
      opened_at: now,
      closed_at: null,
      cleanup_eligible_at: null,
      cleanup_reason: null,
      config: workspaceConfig,
      metadata,
      created_at: now,
      updated_at: now,
    });

    insertAvailable("execution_workspaces", row);
    updateAvailable(
      "issues",
      { id: issue.id },
      {
        execution_workspace_id: id,
        execution_workspace_preference:
          issue.execution_workspace_preference ?? (mode === "isolated_workspace" ? "isolated_workspace" : mode),
        updated_at: now,
      },
    );

    if (workspaceConfig.provisionCommand) {
      runWorkspaceCommand({
        command: workspaceConfig.provisionCommand,
        cwd,
        companyId: input.companyId,
        executionWorkspaceId: id,
        phase: "workspace_provision",
      });
    }

    return selectExecutionWorkspaceById(id);
  },

  update(id: string, patch: Record<string, unknown>) {
    const existing = selectExecutionWorkspaceById(id);
    if (!existing) return null;

    const now = nowEpoch();
    const next: Record<string, unknown> = {
      updated_at: now,
      last_used_at: now,
    };

    if (Object.prototype.hasOwnProperty.call(patch, "name")) {
      next.name = cleanString(patch.name);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "cwd")) {
      next.cwd = cleanString(patch.cwd);
      next.local_path = cleanString(patch.cwd);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "localPath")) {
      next.local_path = cleanString(patch.localPath);
      if (!Object.prototype.hasOwnProperty.call(patch, "cwd")) {
        next.cwd = cleanString(patch.localPath);
      }
    }
    if (Object.prototype.hasOwnProperty.call(patch, "repoUrl")) {
      next.repo_url = cleanString(patch.repoUrl);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "baseRef")) {
      next.base_ref = cleanString(patch.baseRef);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "branchName") || Object.prototype.hasOwnProperty.call(patch, "branch")) {
      const branch = cleanString(patch.branchName ?? patch.branch);
      next.branch_name = branch;
      next.branch = branch;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "providerRef")) {
      next.provider_ref = cleanString(patch.providerRef);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "providerType") || Object.prototype.hasOwnProperty.call(patch, "provider")) {
      const provider = cleanString(patch.providerType ?? patch.provider);
      next.provider_type = provider;
      next.provider = provider;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "status")) {
      next.status = cleanString(patch.status);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "cleanupEligibleAt")) {
      next.cleanup_eligible_at = patch.cleanupEligibleAt
        ? Math.floor(new Date(String(patch.cleanupEligibleAt)).getTime() / 1000)
        : patch.cleanupEligibleAt === null
          ? null
          : undefined;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "cleanupReason")) {
      next.cleanup_reason = cleanString(patch.cleanupReason);
    }

    if (Object.prototype.hasOwnProperty.call(patch, "config")) {
      const configPatch = asJsonObject(patch.config) ?? {};
      const existingConfig = asJsonObject(existing.config) ?? {};
      next.config = {
        ...existingConfig,
        ...configPatch,
      };
    }

    if (Object.prototype.hasOwnProperty.call(patch, "metadata")) {
      const metadataPatch = asJsonObject(patch.metadata) ?? {};
      const existingMeta = asJsonObject(existing.metadata) ?? {};
      next.metadata = {
        ...existingMeta,
        ...metadataPatch,
      };
    }

    if (
      cleanString(next.status) === "archived" &&
      existing.status !== "archived"
    ) {
      const closeResult = this.close(id, { force: false });
      return closeResult.workspace;
    }

    updateAvailable("execution_workspaces", { id }, next);
    return selectExecutionWorkspaceById(id);
  },

  getCloseReadiness(id: string) {
    const workspace = selectExecutionWorkspaceById(id);
    if (!workspace) throw new Error("Execution workspace not found");

    const runtimeServices = selectRuntimeServicesByExecutionWorkspace(id);
    const linkedIssues = getSqlite()
      .prepare("SELECT id, identifier, title, status FROM issues WHERE execution_workspace_id = ? ORDER BY created_at DESC")
      .all(id) as Row[];
    const git = inspectGitReadiness(workspace);
    const activeIssues = linkedIssues.filter((issue) => !TERMINAL_ISSUE_STATUSES.has(String(issue.status)));
    const activeRuntimeServices = runtimeServices.filter((service) =>
      ACTIVE_RUNTIME_SERVICE_STATUSES.has(String(service.status)),
    );

    const blockingReasons: string[] = [];
    const warnings: string[] = [];

    if (activeIssues.length > 0) {
      blockingReasons.push(
        `${activeIssues.length} linked issue${activeIssues.length === 1 ? "" : "s"} still open.`,
      );
    }
    if (activeRuntimeServices.length > 0) {
      blockingReasons.push(
        `${activeRuntimeServices.length} runtime service${activeRuntimeServices.length === 1 ? "" : "s"} still running.`,
      );
    }

    if (git?.hasDirtyTrackedFiles) {
      blockingReasons.push("Workspace has tracked file changes.");
    }
    if (git?.hasUntrackedFiles) {
      blockingReasons.push("Workspace has untracked files.");
    }
    if ((git?.aheadCount ?? 0) > 0) {
      blockingReasons.push("Workspace branch has commits ahead of its base ref.");
    }
    if ((git?.behindCount ?? 0) > 0) {
      warnings.push("Workspace branch is behind its base ref.");
    }
    if (git?.isMergedIntoBase === false) {
      warnings.push("Workspace branch is not merged into its base ref.");
    }

    const config = asJsonObject(workspace.config);
    const plannedActions: Array<{ kind: string; label: string; description: string; command: string | null }> = [
      {
        kind: "archive_record",
        label: "Archive workspace record",
        description: "Mark this execution workspace as archived and hide it from active views.",
        command: null,
      },
    ];

    if (activeRuntimeServices.length > 0) {
      plannedActions.push({
        kind: "stop_runtime_services",
        label: "Stop runtime services",
        description: "Stop running services attached to this execution workspace.",
        command: null,
      });
    }
    if (cleanString(config?.cleanupCommand)) {
      plannedActions.push({
        kind: "cleanup_command",
        label: "Run cleanup command",
        description: "Run workspace cleanup command before archival.",
        command: cleanString(config?.cleanupCommand),
      });
    }
    if (cleanString(config?.teardownCommand)) {
      plannedActions.push({
        kind: "teardown_command",
        label: "Run teardown command",
        description: "Run workspace teardown command for isolated workspace resources.",
        command: cleanString(config?.teardownCommand),
      });
    }

    if (git?.workspacePath && git.repoRoot && git.workspacePath !== git.repoRoot) {
      plannedActions.push({
        kind: "git_worktree_remove",
        label: "Remove git worktree",
        description: "Remove isolated git worktree checkout from disk.",
        command: `git -C ${git.repoRoot} worktree remove ${git.workspacePath}`,
      });
    }

    if (isManagedPath(git?.workspacePath) && git?.workspacePath) {
      plannedActions.push({
        kind: "remove_local_directory",
        label: "Remove local workspace directory",
        description: "Delete managed local workspace files after cleanup.",
        command: `rm -rf ${git.workspacePath}`,
      });
    }

    const project = workspace.project_id
      ? (getSqlite().prepare("SELECT primary_workspace_id FROM projects WHERE id = ?").get(workspace.project_id) as
          | Row
          | undefined)
      : undefined;
    const isProjectPrimaryWorkspace =
      cleanString(workspace.project_workspace_id) != null &&
      cleanString(project?.primary_workspace_id) === cleanString(workspace.project_workspace_id);

    const state =
      blockingReasons.length > 0
        ? "blocked"
        : warnings.length > 0
          ? "ready_with_warnings"
          : "ready";

    return {
      workspaceId: id,
      state,
      blockingReasons,
      warnings,
      linkedIssues: linkedIssues.map((issue) => ({
        id: String(issue.id),
        identifier: cleanString(issue.identifier),
        title: cleanString(issue.title) ?? "Untitled issue",
        status: cleanString(issue.status) ?? "unknown",
        isTerminal: TERMINAL_ISSUE_STATUSES.has(String(issue.status)),
      })),
      plannedActions,
      isDestructiveCloseAllowed: blockingReasons.length === 0,
      isSharedWorkspace: workspace.mode === "shared_workspace",
      isProjectPrimaryWorkspace,
      git,
      runtimeServices,

      // Legacy shape kept for compatibility tests and older UI helpers.
      ready: state !== "blocked",
      blockers: blockingReasons,
      actions: plannedActions,
    };
  },

  close(id: string, options: { force?: boolean } = {}) {
    const workspace = selectExecutionWorkspaceById(id);
    if (!workspace) throw new Error("Execution workspace not found");

    const readiness = this.getCloseReadiness(id);
    if (readiness.state === "blocked" && !options.force) {
      const error = new Error(`Workspace close is blocked: ${readiness.blockingReasons.join(" ")}`);
      (error as any).code = "WORKSPACE_CLOSE_BLOCKED";
      (error as any).details = readiness;
      throw error;
    }

    const now = nowEpoch();
    let cleanupFailed = false;
    const config = asJsonObject(workspace.config);

    const runtimeAction = this.controlExecutionWorkspaceRuntimeServices(id, "stop");
    void runtimeAction;

    const cleanupCommand = cleanString(config?.cleanupCommand);
    if (cleanupCommand) {
      const op = runWorkspaceCommand({
        command: cleanupCommand,
        cwd: cleanString(workspace.cwd),
        companyId: workspace.company_id,
        executionWorkspaceId: workspace.id,
        phase: "workspace_teardown",
      });
      if (op.status === "failed") cleanupFailed = true;
    }

    const teardownCommand = cleanString(config?.teardownCommand);
    if (teardownCommand) {
      const op = runWorkspaceCommand({
        command: teardownCommand,
        cwd: cleanString(workspace.cwd),
        companyId: workspace.company_id,
        executionWorkspaceId: workspace.id,
        phase: "workspace_teardown",
      });
      if (op.status === "failed") cleanupFailed = true;
    }

    const git = readiness.git;
    if ((readiness.isDestructiveCloseAllowed || options.force) && git?.repoRoot && git.workspacePath && git.workspacePath !== git.repoRoot) {
      try {
        execFileSync("git", ["-C", git.repoRoot, "worktree", "remove", "--force", git.workspacePath], {
          stdio: "pipe",
        });
        recordWorkspaceOperation({
          companyId: workspace.company_id,
          executionWorkspaceId: workspace.id,
          phase: "worktree_cleanup",
          status: "succeeded",
          command: `git -C ${git.repoRoot} worktree remove --force ${git.workspacePath}`,
          cwd: git.repoRoot,
          metadata: null,
        });
      } catch (error) {
        cleanupFailed = true;
        recordWorkspaceOperation({
          companyId: workspace.company_id,
          executionWorkspaceId: workspace.id,
          phase: "worktree_cleanup",
          status: "failed",
          command: `git -C ${git.repoRoot} worktree remove --force ${git.workspacePath}`,
          cwd: git.repoRoot,
          stderrExcerpt: error instanceof Error ? error.message : String(error),
          metadata: null,
        });
      }
    }

    if ((readiness.isDestructiveCloseAllowed || options.force) && isManagedPath(git?.workspacePath) && git?.workspacePath) {
      try {
        rmSync(git.workspacePath, { recursive: true, force: true });
      } catch {
        cleanupFailed = true;
      }
    }

    updateAvailable(
      "execution_workspaces",
      { id: workspace.id },
      {
        status: cleanupFailed ? "cleanup_failed" : "archived",
        closed_at: now,
        cleanup_reason: cleanupFailed ? "cleanup_failed" : null,
        updated_at: now,
      },
    );

    const updated = selectExecutionWorkspaceById(workspace.id);
    return {
      workspace: updated,
      readiness: this.getCloseReadiness(workspace.id),
    };
  },

  controlExecutionWorkspaceRuntimeServices(id: string, action: ExecutionWorkspaceRuntimeAction) {
    const workspace = selectExecutionWorkspaceById(id);
    if (!workspace) throw new Error("Execution workspace not found");
    const startedIds = startRuntimeServicesForExecutionWorkspace(workspace, action);
    const phase: WorkspaceOperationPhase = action === "stop" ? "workspace_teardown" : "workspace_provision";
    const operation = recordWorkspaceOperation({
      companyId: workspace.company_id,
      executionWorkspaceId: workspace.id,
      phase,
      status: "succeeded",
      command: null,
      cwd: cleanString(workspace.cwd),
      metadata: {
        action,
        runtimeServiceIds: startedIds,
      },
    });
    return {
      workspace: this.getDetail(id),
      operation,
    };
  },

  controlProjectWorkspaceRuntimeServices(projectWorkspaceId: string, action: ExecutionWorkspaceRuntimeAction) {
    const workspace = getSqlite()
      .prepare("SELECT * FROM project_workspaces WHERE id = ?")
      .get(projectWorkspaceId) as Row | undefined;
    if (!workspace) throw new Error("Project workspace not found");

    const startedIds = startRuntimeServicesForProjectWorkspace(workspace, action);
    const operation = recordWorkspaceOperation({
      companyId: String(workspace.company_id),
      executionWorkspaceId: null,
      phase: action === "stop" ? "workspace_teardown" : "workspace_provision",
      status: "succeeded",
      command: null,
      cwd: cleanString(workspace.cwd ?? workspace.local_cwd),
      metadata: {
        action,
        projectWorkspaceId,
        runtimeServiceIds: startedIds,
      },
    });
    const runtimeServices = selectRuntimeServicesByProjectWorkspace(projectWorkspaceId);
    return {
      workspace: {
        ...workspace,
        runtimeServices,
      },
      operation,
    };
  },

  listWorkspaceOperations(id: string) {
    return selectWorkspaceOperations(id);
  },
};
