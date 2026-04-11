import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Goals and Projects", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let goalId: string;
  let projectId: string;
  let workspaceId: string;
  let issueId: string;

  it("setup: create company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Goals Projects Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("create a company-level goal", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/goals`, {
      data: {
        title: "Ship MVP by Q3",
        description: "Deliver the minimum viable product",
        level: "company",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("Ship MVP by Q3");
    expect(body.level).toBe("company");
    expect(body.status).toBe("planned");
    goalId = body.id;
  });

  it("get goal by id", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/goals/${goalId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(goalId);
    expect(body.description).toBe("Deliver the minimum viable product");
  });

  it("create a project linked to the goal", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/projects`, {
      data: {
        name: "Platform Backend",
        description: "Core platform infrastructure",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Platform Backend");
    expect(body.status).toBe("backlog");
    expect(body.urlKey).toMatch(/^platform-backend/);
    projectId = body.id;
  });

  it("add a workspace to the project", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/projects/${projectId}/workspaces`,
      {
        data: {
          sourceType: "local_path",
          localCwd: "/home/dev/platform",
          isPrimary: true,
        },
      }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.sourceType).toBe("local_path");
    expect(body.localCwd).toBe("/home/dev/platform");
    workspaceId = body.id;
  });

  it("project detail includes workspaces", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/projects/${projectId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.workspaces).toBeTruthy();
    expect(body.workspaces.length).toBe(1);
    expect(body.workspaces[0].id).toBe(workspaceId);
  });

  it("create an issue in the project with goal", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Build user service",
        projectId: projectId,
        goalId: goalId,
        priority: "high",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.projectId).toBe(projectId);
    expect(body.goalId).toBe(goalId);
    issueId = body.id;
  });

  it("issue inherits project and goal context", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.projectId).toBe(projectId);
    expect(body.goalId).toBe(goalId);
  });

  it("filter issues by project", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues?project=${projectId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    expect(body.every((i: any) => i.projectId === projectId)).toBeTruthy();
  });

  it("update goal status to active", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/goals/${goalId}`,
      {
        data: { status: "active" },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
  });

  it("list goals - verify one exists", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/goals`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((g: any) => g.id === goalId);
    expect(found).toBeTruthy();
    expect(found.status).toBe("active");
  });

  it("update project status", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/projects/${projectId}`,
      {
        data: { status: "active" },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
  });

  it("delete workspace", async () => {
    await ensureProjectWorkspace();

    const res = await ctx.request.delete(
      `/api/companies/${companyId}/projects/${projectId}/workspaces/${workspaceId}`
    );
    expect(res.status).toBe(204);
  });

  it("delete project", async () => {
    const res = await ctx.request.delete(
      `/api/companies/${companyId}/projects/${projectId}`
    );
    expect(res.status).toBe(204);
  });

  it("deleted project returns 404", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/projects/${projectId}`
    );
    expect(res.status).toBe(404);
  });

  it("delete goal", async () => {
    const res = await ctx.request.delete(
      `/api/companies/${companyId}/goals/${goalId}`
    );
    expect(res.status).toBe(204);
  });

  it("create goal without title returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/goals`, {
      data: { description: "no title" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("create project without name returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/projects`, {
      data: { description: "no name" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });

  async function ensureProjectWorkspace() {
    if (companyId && projectId && workspaceId) return;

    if (!companyId) {
      const companyRes = await ctx.request.post("/api/companies", {
        data: { name: "Goals Projects Co" },
      });
      expect(companyRes.status).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!projectId) {
      const projectRes = await ctx.request.post(`/api/companies/${companyId}/projects`, {
        data: {
          name: "Platform Backend",
          description: "Core platform infrastructure",
        },
      });
      expect(projectRes.status).toBe(201);
      projectId = (await projectRes.json()).id;
    }

    const workspaceRes = await ctx.request.post(
      `/api/companies/${companyId}/projects/${projectId}/workspaces`,
      {
        data: {
          sourceType: "local_path",
          localCwd: "/home/dev/platform",
          isPrimary: true,
        },
      }
    );
    expect(workspaceRes.status).toBe(201);
    workspaceId = (await workspaceRes.json()).id;
  }
});
