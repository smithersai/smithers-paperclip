import { describe, it, test, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { getSqlite } from "../src/domain/db/client.js";
import { randomUUID } from "node:crypto";

function insertExecutionWorkspace(input: {
  companyId: string;
  projectId: string;
  projectWorkspaceId: string;
  issueId: string;
  agentId: string;
}) {
  const db = getSqlite();
  const now = Math.floor(Date.now() / 1000);
  const id = randomUUID();
  const columns = new Set(
    (db.prepare("PRAGMA table_info(execution_workspaces)").all() as Array<{ name: string }>).map((row) => row.name),
  );
  const values: Record<string, unknown> = {
    id,
    company_id: input.companyId,
    project_id: input.projectId,
    project_workspace_id: input.projectWorkspaceId,
    source_issue_id: input.issueId,
    issue_id: input.issueId,
    agent_id: input.agentId,
    run_id: "workspace-lifecycle-run",
    mode: "isolated_workspace",
    strategy_type: "git_worktree",
    name: "Issue workspace",
    status: "active",
    provider: "git_worktree",
    provider_type: "local_fs",
    branch: "agent/workspace-lifecycle",
    branch_name: "agent/workspace-lifecycle",
    local_path: "/tmp/paperclip-workspaces/workspace-lifecycle",
    cwd: "/tmp/paperclip-workspaces/workspace-lifecycle",
    config: JSON.stringify({ source: "e2e" }),
    metadata: JSON.stringify({ issueId: input.issueId }),
    last_used_at: now,
    opened_at: now,
    created_at: now,
    updated_at: now,
  };
  const keys = Object.keys(values).filter((key) => columns.has(key));
  db.prepare(
    `INSERT INTO execution_workspaces (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
  ).run(...keys.map((key) => values[key]));
  return id;
}

function insertWorkspaceOperation(companyId: string, executionWorkspaceId: string) {
  const db = getSqlite();
  const now = Math.floor(Date.now() / 1000);
  const id = randomUUID();
  const columns = new Set(
    (db.prepare("PRAGMA table_info(workspace_operations)").all() as Array<{ name: string }>).map((row) => row.name),
  );
  const values: Record<string, unknown> = {
    id,
    company_id: companyId,
    workspace_id: executionWorkspaceId,
    execution_workspace_id: executionWorkspaceId,
    operation: "workspace_provision",
    phase: "workspace_provision",
    command: "pnpm install",
    cwd: "/tmp/paperclip-workspaces/workspace-lifecycle",
    status: "succeeded",
    exit_code: 0,
    logs: JSON.stringify(["created workspace", "installed dependencies"]),
    log_store: "inline",
    log_ref: id,
    log_bytes: 42,
    stdout_excerpt: "installed dependencies",
    stderr_excerpt: "",
    metadata: JSON.stringify({ source: "e2e" }),
    started_at: now,
    finished_at: now,
    created_at: now,
    updated_at: now,
  };
  const keys = Object.keys(values).filter((key) => columns.has(key));
  db.prepare(
    `INSERT INTO workspace_operations (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
  ).run(...keys.map((key) => values[key]));
  return id;
}

function deleteExecutionWorkspaceRows(executionWorkspaceId: string) {
  const db = getSqlite();
  const operationColumns = new Set(
    (db.prepare("PRAGMA table_info(workspace_operations)").all() as Array<{ name: string }>).map((row) => row.name),
  );
  if (operationColumns.has("execution_workspace_id")) {
    db.prepare("DELETE FROM workspace_operations WHERE execution_workspace_id = ?").run(executionWorkspaceId);
  }
  if (operationColumns.has("workspace_id")) {
    db.prepare("DELETE FROM workspace_operations WHERE workspace_id = ?").run(executionWorkspaceId);
  }
  db.prepare("DELETE FROM execution_workspaces WHERE id = ?").run(executionWorkspaceId);
}

describe("Workspace Lifecycle", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;
  let projectId: string;
  let projectWorkspaceId: string;
  let issueId: string;
  let executionWorkspaceId: string;
  let operationId: string;

  it("setup: create company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Workspace Lifecycle Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("setup: create agent", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Workspace Agent", role: "engineer", runtimeType: "claude_local" },
    });
    expect(res.status).toBe(201);
    agentId = (await res.json()).id;
  });

  it("create project with workspace policy", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/projects`, {
      data: {
        name: "Workspace Project",
        description: "Project with execution workspaces",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Workspace Project");
    projectId = body.id;
  });

  it("add primary project workspace", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/projects/${projectId}/workspaces`, {
      data: {
        sourceType: "git_repo",
        repoUrl: "https://github.com/paperclip/workspace-fixture.git",
        defaultRef: "main",
        refs: ["main"],
        isPrimary: true,
        sharedKey: "workspace-lifecycle",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.sourceType).toBe("git_repo");
    expect(body.isPrimary).toBe(1);
    projectWorkspaceId = body.id;
  });

  it("project detail includes primary workspace", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/projects/${projectId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const workspace = body.workspaces.find((item: any) => item.id === projectWorkspaceId);
    expect(workspace.repoUrl).toBe("https://github.com/paperclip/workspace-fixture.git");
    expect(workspace.sharedKey).toBe("workspace-lifecycle");
  });

  it("create issue bound to project workspace", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Use an isolated execution workspace",
        projectId,
        projectWorkspaceId,
        agentAssigneeId: agentId,
        executionWorkspacePreference: "isolated_workspace",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.projectId).toBe(projectId);
    expect(body.projectWorkspaceId).toBe(projectWorkspaceId);
    issueId = body.id;
  });

  it("issue detail retains workspace preference", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}`);
    const body = await res.json();
    expect(body.projectWorkspaceId).toBe(projectWorkspaceId);
    expect(body.executionWorkspacePreference).toBe("isolated_workspace");
  });

  it("execution workspace list starts empty for issue", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/execution-workspaces?issueId=${issueId}`);
    expect(res.ok).toBeTruthy();
    expect(await res.json()).toEqual([]);
  });

  test("create execution workspace for issue", () => {
    executionWorkspaceId = insertExecutionWorkspace({
      companyId,
      projectId,
      projectWorkspaceId,
      issueId,
      agentId,
    });
    expect(executionWorkspaceId).toBeTruthy();
  });

  it("list execution workspaces includes created workspace", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/execution-workspaces`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const workspace = body.find((item: any) => item.id === executionWorkspaceId);
    expect(workspace).toBeTruthy();
    expect(workspace.status).toBe("active");
  });

  it("filter execution workspaces by issue", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/execution-workspaces?issueId=${issueId}`);
    const body = await res.json();
    expect(body.map((workspace: any) => workspace.id)).toEqual([executionWorkspaceId]);
  });

  it("filter execution workspaces by project workspace", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/execution-workspaces?projectWorkspaceId=${projectWorkspaceId}`
    );
    const body = await res.json();
    expect(body.map((workspace: any) => workspace.id)).toContain(executionWorkspaceId);
  });

  it("filter execution workspaces by active status", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/execution-workspaces?status=active`);
    const body = await res.json();
    expect(body.map((workspace: any) => workspace.id)).toContain(executionWorkspaceId);
  });

  it("patch execution workspace status to idle", async () => {
    const res = await ctx.request.patch(`/api/execution-workspaces/${executionWorkspaceId}`, {
      data: { status: "idle" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("idle");
  });

  it("filter execution workspaces by idle status", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/execution-workspaces?status=idle`);
    const body = await res.json();
    expect(body.map((workspace: any) => workspace.id)).toContain(executionWorkspaceId);
  });

  it("patch execution workspace branch and provider metadata", async () => {
    const res = await ctx.request.patch(`/api/execution-workspaces/${executionWorkspaceId}`, {
      data: {
        branch: "agent/workspace-lifecycle-updated",
        localPath: "/tmp/paperclip-workspaces/workspace-lifecycle-updated",
        provider: "git_worktree",
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.branch).toBe("agent/workspace-lifecycle-updated");
    expect(body.localPath).toBe("/tmp/paperclip-workspaces/workspace-lifecycle-updated");
  });

  test("workspace operations log can be created", () => {
    operationId = insertWorkspaceOperation(companyId, executionWorkspaceId);
    expect(operationId).toBeTruthy();
  });

  it("workspace operations endpoint lists operation", async () => {
    const res = await ctx.request.get(`/api/execution-workspaces/${executionWorkspaceId}/workspace-operations`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const operation = body.find((item: any) => item.id === operationId);
    expect(operation.phase).toBe("workspace_provision");
    expect(operation.status).toBe("succeeded");
    expect([0, null]).toContain(operation.exitCode);
  });

  it("runtime service start returns operation envelope", async () => {
    const res = await ctx.request.post(`/api/execution-workspaces/${executionWorkspaceId}/runtime-services/start`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.workspace.id).toBe(executionWorkspaceId);
    expect(body.operation.status).toBe("succeeded");
  });

  it("close readiness is retrievable", async () => {
    const res = await ctx.request.get(`/api/execution-workspaces/${executionWorkspaceId}/close-readiness`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.workspaceId).toBe(executionWorkspaceId);
    expect(body.ready).toBe(true);
    expect(body.blockers).toEqual([]);
  });

  it("project workspace runtime action returns operation envelope", async () => {
    const res = await ctx.request.post(
      `/api/projects/${projectId}/workspaces/${projectWorkspaceId}/runtime-services/restart`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.workspace.id).toBe(projectWorkspaceId);
    expect(body.operation.status).toBe("succeeded");
  });

  it("cleanup: delete company", async () => {
    if (executionWorkspaceId) {
      deleteExecutionWorkspaceRows(executionWorkspaceId);
    }
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
