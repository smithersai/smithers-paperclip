import { test, expect } from "@playwright/test";

test.describe.serial("Goals and Projects", () => {
  let companyId: string;
  let goalId: string;
  let projectId: string;
  let workspaceId: string;
  let issueId: string;

  test("setup: create company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Goals Projects Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).id;
  });

  test("create a company-level goal", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/goals`, {
      data: {
        title: "Ship MVP by Q3",
        description: "Deliver the minimum viable product",
        level: "company",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("Ship MVP by Q3");
    expect(body.level).toBe("company");
    expect(body.status).toBe("planned");
    goalId = body.id;
  });

  test("get goal by id", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/goals/${goalId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(goalId);
    expect(body.description).toBe("Deliver the minimum viable product");
  });

  test("create a project linked to the goal", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/projects`, {
      data: {
        name: "Platform Backend",
        description: "Core platform infrastructure",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Platform Backend");
    expect(body.status).toBe("backlog");
    expect(body.urlKey).toMatch(/^platform-backend/);
    projectId = body.id;
  });

  test("add a workspace to the project", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/projects/${projectId}/workspaces`,
      {
        data: {
          sourceType: "local_path",
          localCwd: "/home/dev/platform",
          isPrimary: true,
        },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.sourceType).toBe("local_path");
    expect(body.localCwd).toBe("/home/dev/platform");
    workspaceId = body.id;
  });

  test("project detail includes workspaces", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/projects/${projectId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.workspaces).toBeTruthy();
    expect(body.workspaces.length).toBe(1);
    expect(body.workspaces[0].id).toBe(workspaceId);
  });

  test("create an issue in the project with goal", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Build user service",
        projectId: projectId,
        goalId: goalId,
        priority: "high",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.projectId).toBe(projectId);
    expect(body.goalId).toBe(goalId);
    issueId = body.id;
  });

  test("issue inherits project and goal context", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.projectId).toBe(projectId);
    expect(body.goalId).toBe(goalId);
  });

  test("filter issues by project", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues?project=${projectId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    expect(body.every((i: any) => i.projectId === projectId)).toBeTruthy();
  });

  test("update goal status to active", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/goals/${goalId}`,
      {
        data: { status: "active" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
  });

  test("list goals - verify one exists", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/goals`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((g: any) => g.id === goalId);
    expect(found).toBeTruthy();
    expect(found.status).toBe("active");
  });

  test("update project status", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/projects/${projectId}`,
      {
        data: { status: "active" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
  });

  test("delete workspace", async ({ request }) => {
    await ensureProjectWorkspace(request);

    const res = await request.delete(
      `/api/companies/${companyId}/projects/${projectId}/workspaces/${workspaceId}`
    );
    expect(res.status()).toBe(204);
  });

  test("delete project", async ({ request }) => {
    const res = await request.delete(
      `/api/companies/${companyId}/projects/${projectId}`
    );
    expect(res.status()).toBe(204);
  });

  test("deleted project returns 404", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/projects/${projectId}`
    );
    expect(res.status()).toBe(404);
  });

  test("delete goal", async ({ request }) => {
    const res = await request.delete(
      `/api/companies/${companyId}/goals/${goalId}`
    );
    expect(res.status()).toBe(204);
  });

  test("create goal without title returns 400", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/goals`, {
      data: { description: "no title" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("create project without name returns 400", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/projects`, {
      data: { description: "no name" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });

  async function ensureProjectWorkspace(request: any) {
    if (companyId && projectId && workspaceId) return;

    if (!companyId) {
      const companyRes = await request.post("/api/companies", {
        data: { name: "Goals Projects Co" },
      });
      expect(companyRes.status()).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!projectId) {
      const projectRes = await request.post(`/api/companies/${companyId}/projects`, {
        data: {
          name: "Platform Backend",
          description: "Core platform infrastructure",
        },
      });
      expect(projectRes.status()).toBe(201);
      projectId = (await projectRes.json()).id;
    }

    const workspaceRes = await request.post(
      `/api/companies/${companyId}/projects/${projectId}/workspaces`,
      {
        data: {
          sourceType: "local_path",
          localCwd: "/home/dev/platform",
          isPrimary: true,
        },
      }
    );
    expect(workspaceRes.status()).toBe(201);
    workspaceId = (await workspaceRes.json()).id;
  }
});
