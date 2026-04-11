import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Company Import/Export Portability", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let sourceCompanyId: string;
  let importedCompanyId: string;
  let agentId: string;
  let goalId: string;
  let projectId: string;
  let issueId: string;
  let routineId: string;
  let exportPackage: any;

  it("setup: create a portable company graph", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Portable Source Co", description: "Export me" },
    });
    expect(companyRes.status).toBe(201);
    sourceCompanyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/agents`, {
      data: {
        name: "Portable Agent",
        role: "engineer",
        runtimeType: "claude_local",
        runtimeConfig: {
          apiKey: "pcp_export_should_not_leak",
          workspacePath: "/Users/william/private/source",
        },
      },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;

    const goalRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/goals`, {
      data: { title: "Portable Goal", level: "company", status: "active" },
    });
    expect(goalRes.status).toBe(201);
    goalId = (await goalRes.json()).id;

    const projectRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/projects`, {
      data: {
        name: "Portable Project",
        description: "Needs a workspace",
        leadAgentId: agentId,
      },
    });
    expect(projectRes.status).toBe(201);
    projectId = (await projectRes.json()).id;

    const workspaceRes = await ctx.request.post(
      `/api/companies/${sourceCompanyId}/projects/${projectId}/workspaces`,
      {
        data: {
          sourceType: "git_repo",
          repoUrl: "https://github.com/example/portable.git",
          refs: ["main"],
          defaultRef: "main",
          localCwd: "/Users/william/private/repo",
          isPrimary: true,
        },
      },
    );
    expect(workspaceRes.status).toBe(201);

    const issueRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/issues`, {
      data: {
        title: "Portable Issue",
        description: "Import should remap project, goal, and assignee IDs",
        projectId,
        goalId,
        agentAssigneeId: agentId,
        priority: "high",
      },
    });
    expect(issueRes.status).toBe(201);
    issueId = (await issueRes.json()).id;

    const routineRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/routines`, {
      data: {
        title: "Portable Routine",
        assigneeId: agentId,
        projectId,
        parentIssueId: issueId,
      },
    });
    expect(routineRes.status).toBe(201);
    routineId = (await routineRes.json()).id;

    const triggerRes = await ctx.request.post(
      `/api/companies/${sourceCompanyId}/routines/${routineId}/triggers`,
      {
        data: {
          type: "schedule",
          cronExpression: "0 9 * * *",
          timezone: "UTC",
          signingSecret: "routine_secret_should_not_leak",
        },
      },
    );
    expect(triggerRes.status).toBe(201);
  });

  it("export returns a redacted JSON package", async () => {
    const res = await ctx.request.post(`/api/companies/${sourceCompanyId}/export`);
    expect(res.ok).toBeTruthy();
    exportPackage = await res.json();

    expect(exportPackage.packageType).toBe("paperclip.company.portability");
    expect(exportPackage.entities.company.name).toBe("Portable Source Co");
    expect(exportPackage.counts.agents).toBe(1);
    expect(exportPackage.counts.goals).toBe(1);
    expect(exportPackage.counts.projects).toBe(1);
    expect(exportPackage.counts.projectWorkspaces).toBe(1);
    expect(exportPackage.counts.issues).toBe(1);
    expect(exportPackage.counts.routines).toBe(1);
    expect(exportPackage.counts.routineTriggers).toBe(1);

    const serialized = JSON.stringify(exportPackage);
    expect(serialized).not.toContain("pcp_export_should_not_leak");
    expect(serialized).not.toContain("routine_secret_should_not_leak");
    expect(serialized).not.toContain("/Users/william/private");
    expect(exportPackage.entities.projectWorkspaces[0].localCwd).toBeNull();
  });

  it("import preview validates counts, warnings, and collisions", async () => {
    const res = await ctx.request.post("/api/companies/import/preview", {
      data: {
        package: exportPackage,
        target: { companyId: sourceCompanyId },
        collisionStrategy: "skip",
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();

    expect(body.valid).toBe(true);
    expect(body.entityCounts.agents).toBe(1);
    expect(body.entityCounts.projects).toBe(1);
    expect(body.entityCounts.issues).toBe(1);
    expect(body.warnings.join("\n")).toContain("redacted");
    expect(body.warnings.join("\n")).toContain("unpinned GitHub ref");
    expect(body.collisions.some((collision: any) => collision.type === "agent")).toBe(true);
    expect(body.collisions.some((collision: any) => collision.type === "project")).toBe(true);
  });

  it("import creates a new company with remapped IDs", async () => {
    const res = await ctx.request.post("/api/companies/import", {
      data: {
        package: exportPackage,
        target: { newCompanyName: "Portable Imported Co" },
        collisionStrategy: "rename",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();

    expect(body.valid).toBe(true);
    expect(body.company.action).toBe("created");
    expect(body.company.id).toBeTruthy();
    expect(body.company.id).not.toBe(sourceCompanyId);
    expect(body.created.agents).toBe(1);
    expect(body.created.projects).toBe(1);
    expect(body.created.issues).toBe(1);
    importedCompanyId = body.company.id;

    const agentsRes = await ctx.request.get(`/api/companies/${importedCompanyId}/agents`);
    expect(agentsRes.ok).toBeTruthy();
    const agents = await agentsRes.json();
    expect(agents.length).toBe(1);
    expect(agents[0].name).toBe("Portable Agent");
    expect(agents[0].id).not.toBe(agentId);
    expect(agents[0].runtimeConfig.apiKey).toBe("[REDACTED]");
    expect(agents[0].runtimeConfig.workspacePath).toBe("[LOCAL_PATH_REDACTED]");
    expect(agents[0].metadata.timerHeartbeatEnabled).toBe(false);

    const projectsRes = await ctx.request.get(`/api/companies/${importedCompanyId}/projects`);
    const projects = await projectsRes.json();
    expect(projects.length).toBe(1);
    expect(projects[0].name).toBe("Portable Project");
    expect(projects[0].id).not.toBe(projectId);

    const issuesRes = await ctx.request.get(`/api/companies/${importedCompanyId}/issues`);
    const issues = await issuesRes.json();
    expect(issues.length).toBe(1);
    expect(issues[0].title).toBe("Portable Issue");
    expect(issues[0].projectId).toBe(projects[0].id);
    expect(issues[0].agentAssigneeId).toBe(agents[0].id);

    const routinesRes = await ctx.request.get(`/api/companies/${importedCompanyId}/routines`);
    const routines = await routinesRes.json();
    expect(routines.length).toBe(1);
    expect(routines[0].title).toBe("Portable Routine");
    expect(routines[0].status).toBe("paused");
  });

  it("collision strategy skip reuses existing entities", async () => {
    const res = await ctx.request.post("/api/companies/import", {
      data: {
        package: exportPackage,
        target: { companyId: importedCompanyId },
        collisionStrategy: "skip",
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.skipped.agents).toBe(1);
    expect(body.skipped.projects).toBe(1);
    expect(body.skipped.issues).toBe(1);

    const agentsRes = await ctx.request.get(`/api/companies/${importedCompanyId}/agents`);
    const agents = await agentsRes.json();
    expect(agents.length).toBe(1);
  });

  it("cleanup: delete companies", async () => {
    if (sourceCompanyId) {
      const res = await ctx.request.delete(`/api/companies/${sourceCompanyId}`);
      expect(res.ok).toBeTruthy();
    }
    if (importedCompanyId) {
      const res = await ctx.request.delete(`/api/companies/${importedCompanyId}`);
      expect(res.ok).toBeTruthy();
    }
  });
});
