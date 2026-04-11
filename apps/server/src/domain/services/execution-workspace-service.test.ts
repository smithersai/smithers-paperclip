import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { closeDatabase, initDatabase, getSqlite } from "../db/client.js";
import { migrateDatabase } from "../db/migrate.js";
import { executionWorkspaceService } from "./execution-workspace-service.js";

function seedWorkspaceScenario(input: {
  instanceDir: string;
  repoPath: string;
}) {
  const db = getSqlite();
  const now = Math.floor(Date.now() / 1000);
  const companyId = randomUUID();
  const projectId = randomUUID();
  const projectWorkspaceId = randomUUID();
  const issueId = randomUUID();
  const agentId = randomUUID();

  db.prepare(
    `INSERT INTO companies (id, name, issue_prefix, issue_counter, monthly_budget, current_month_spend, created_at, updated_at)
     VALUES (?, ?, ?, 0, 0, 0, ?, ?)`,
  ).run(companyId, "Workspace Co", "WSP", now, now);

  db.prepare(
    `INSERT INTO agents (id, company_id, name, url_key, role, status, runtime_type, runtime_config, monthly_budget, current_month_spend, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'engineer', 'active', 'test_mock', '{}', 0, 0, ?, ?)`,
  ).run(agentId, companyId, "Agent", "agent", now, now);

  db.prepare(
    `INSERT INTO projects (id, company_id, url_key, name, status, execution_workspace_policy, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'in_progress', ?, ?, ?)`,
  ).run(
    projectId,
    companyId,
    "workspace-project",
    "Workspace Project",
    JSON.stringify({
      enabled: true,
      defaultMode: "isolated_workspace",
      workspaceStrategy: {
        type: "git_worktree",
        baseRef: "main",
        worktreeParentDir: join(input.instanceDir, "workspaces", "test"),
      },
      workspaceRuntime: {
        services: [
          {
            name: "preview",
            command: "pnpm dev",
            port: 4173,
            lifecycle: "shared",
            reuseKey: "preview-service",
          },
        ],
      },
    }),
    now,
    now,
  );

  db.prepare(
    `INSERT INTO project_workspaces (
      id, project_id, company_id, name, source_type, cwd, repo_url, default_ref, runtime_config, is_primary, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'local_path', ?, ?, 'main', ?, 1, ?, ?)`,
  ).run(
    projectWorkspaceId,
    projectId,
    companyId,
    "Primary workspace",
    input.repoPath,
    null,
    JSON.stringify({
      workspaceRuntime: {
        services: [
          {
            name: "preview",
            command: "pnpm dev",
            port: 4173,
            lifecycle: "shared",
            reuseKey: "preview-service",
          },
        ],
      },
    }),
    now,
    now,
  );

  db.prepare(
    `INSERT INTO issues (
      id, company_id, project_id, project_workspace_id, title, description, status, priority,
      agent_assignee_id, issue_number, identifier, execution_workspace_preference, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'todo', 'medium', ?, 1, 'WSP-1', 'isolated_workspace', ?, ?)`,
  ).run(
    issueId,
    companyId,
    projectId,
    projectWorkspaceId,
    "Run in isolated workspace",
    "Use worktree setup",
    agentId,
    now,
    now,
  );

  return {
    companyId,
    projectId,
    projectWorkspaceId,
    issueId,
    agentId,
  };
}

function createGitRepo(root: string) {
  execFileSync("git", ["init", "-b", "main", root], { stdio: "pipe" });
  execFileSync("git", ["-C", root, "config", "user.email", "workspace-test@example.com"], {
    stdio: "pipe",
  });
  execFileSync("git", ["-C", root, "config", "user.name", "Workspace Test"], { stdio: "pipe" });
  writeFileSync(join(root, "README.md"), "# Workspace\n");
  execFileSync("git", ["-C", root, "add", "README.md"], { stdio: "pipe" });
  execFileSync("git", ["-C", root, "commit", "-m", "init"], { stdio: "pipe" });
}

describe("executionWorkspaceService", () => {
  const cleanupDirs: string[] = [];

  afterEach(() => {
    closeDatabase();
    for (const dir of cleanupDirs.splice(0, cleanupDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses workspace policy strings and objects", () => {
    const stringPolicy = executionWorkspaceService.parseProjectWorkspacePolicy("isolated_workspace");
    expect(stringPolicy.enabled).toBe(true);
    expect(stringPolicy.defaultMode).toBe("isolated_workspace");
    expect(stringPolicy.workspaceStrategy.type).toBe("git_worktree");

    const objectPolicy = executionWorkspaceService.parseProjectWorkspacePolicy({
      enabled: true,
      defaultMode: "operator_branch",
      allowIssueOverride: false,
      workspaceStrategy: { type: "git_worktree", baseRef: "develop" },
      workspaceRuntime: { services: [{ name: "web" }] },
    });
    expect(objectPolicy.enabled).toBe(true);
    expect(objectPolicy.defaultMode).toBe("operator_branch");
    expect(objectPolicy.allowIssueOverride).toBe(false);
    expect(objectPolicy.workspaceStrategy.baseRef).toBe("develop");
    expect(objectPolicy.workspaceRuntime).toEqual({ services: [{ name: "web" }] });
  });

  it("realizes a git worktree execution workspace and records operations", async () => {
    const instanceDir = mkdtempSync(join(tmpdir(), "paperclip-workspace-svc-"));
    cleanupDirs.push(instanceDir);
    process.env.INSTANCE_DIR = instanceDir;

    const repoPath = join(instanceDir, "repo");
    createGitRepo(repoPath);

    initDatabase({ path: ":memory:" });
    await migrateDatabase(getSqlite());
    const seeded = seedWorkspaceScenario({ instanceDir, repoPath });

    const workspace = executionWorkspaceService.realizeForIssue({
      companyId: seeded.companyId,
      issueId: seeded.issueId,
      runId: "workspace-realize-test-run",
      agentId: seeded.agentId,
    });
    expect(workspace).toBeTruthy();
    expect(workspace?.mode).toBe("isolated_workspace");
    expect(workspace?.strategy_type).toBe("git_worktree");
    expect(workspace?.cwd).toBeTruthy();
    expect(workspace?.cwd).not.toBe(repoPath);

    const gitProbe = execFileSync("git", ["-C", String(workspace?.cwd), "rev-parse", "--is-inside-work-tree"], {
      encoding: "utf8",
    }).trim();
    expect(gitProbe).toBe("true");

    const operations = executionWorkspaceService.listWorkspaceOperations(String(workspace?.id));
    const phases = operations.map((operation) => operation.phase);
    expect(phases).toContain("worktree_prepare");
  });

  it("starts, reuses, and stops runtime services for an execution workspace", async () => {
    const instanceDir = mkdtempSync(join(tmpdir(), "paperclip-workspace-runtime-"));
    cleanupDirs.push(instanceDir);
    process.env.INSTANCE_DIR = instanceDir;

    const repoPath = join(instanceDir, "repo");
    createGitRepo(repoPath);

    initDatabase({ path: ":memory:" });
    await migrateDatabase(getSqlite());
    const seeded = seedWorkspaceScenario({ instanceDir, repoPath });

    const workspace = executionWorkspaceService.realizeForIssue({
      companyId: seeded.companyId,
      issueId: seeded.issueId,
      runId: "workspace-runtime-test-run",
      agentId: seeded.agentId,
    });
    expect(workspace).toBeTruthy();

    const startResult = executionWorkspaceService.controlExecutionWorkspaceRuntimeServices(
      String(workspace?.id),
      "start",
    );
    expect(startResult.operation.status).toBe("succeeded");
    expect(startResult.workspace?.runtimeServices.length).toBeGreaterThanOrEqual(1);
    expect(startResult.workspace?.runtimeServices[0]?.status).toBe("running");
    expect(startResult.workspace?.runtimeServices[0]?.url).toContain("4173");

    const restartResult = executionWorkspaceService.controlExecutionWorkspaceRuntimeServices(
      String(workspace?.id),
      "restart",
    );
    expect(restartResult.operation.status).toBe("succeeded");
    expect(restartResult.workspace?.runtimeServices.length).toBeGreaterThanOrEqual(1);

    const stopResult = executionWorkspaceService.controlExecutionWorkspaceRuntimeServices(
      String(workspace?.id),
      "stop",
    );
    expect(stopResult.operation.status).toBe("succeeded");
    expect(
      stopResult.workspace?.runtimeServices.every((service) => service.status === "stopped"),
    ).toBe(true);
  });

  it("blocks close readiness when worktree is dirty or runtime services are running", async () => {
    const instanceDir = mkdtempSync(join(tmpdir(), "paperclip-workspace-close-"));
    cleanupDirs.push(instanceDir);
    process.env.INSTANCE_DIR = instanceDir;

    const repoPath = join(instanceDir, "repo");
    createGitRepo(repoPath);

    initDatabase({ path: ":memory:" });
    await migrateDatabase(getSqlite());
    const seeded = seedWorkspaceScenario({ instanceDir, repoPath });

    const workspace = executionWorkspaceService.realizeForIssue({
      companyId: seeded.companyId,
      issueId: seeded.issueId,
      runId: "workspace-close-readiness-run",
      agentId: seeded.agentId,
    });
    expect(workspace).toBeTruthy();

    executionWorkspaceService.controlExecutionWorkspaceRuntimeServices(String(workspace?.id), "start");
    writeFileSync(join(String(workspace?.cwd), "README.md"), "# dirty\n");

    const readiness = executionWorkspaceService.getCloseReadiness(String(workspace?.id));
    expect(readiness.state).toBe("blocked");
    expect(readiness.blockingReasons.some((reason) => /runtime service/i.test(reason))).toBe(true);
    expect(readiness.blockingReasons.some((reason) => /tracked file changes/i.test(reason))).toBe(true);
  });
});

