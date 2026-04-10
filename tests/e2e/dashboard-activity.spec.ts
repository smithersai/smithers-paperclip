import { test, expect } from "@playwright/test";

test.describe.serial("Dashboard and Activity", () => {
  let companyId: string;
  let agentId: string;
  let projectId: string;
  let goalId: string;
  let issueId1: string;
  let issueId2: string;

  test("setup: create company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Dashboard Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).data.id;
  });

  test("setup: create agent", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Dash Agent", runtimeType: "claude_local" },
    });
    expect(res.status()).toBe(201);
    agentId = (await res.json()).data.id;
  });

  test("setup: create project", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/projects`, {
      data: { name: "Dashboard Project" },
    });
    expect(res.status()).toBe(201);
    projectId = (await res.json()).data.id;
  });

  test("setup: create goal", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/goals`, {
      data: { title: "Deliver Q3 OKR" },
    });
    expect(res.status()).toBe(201);
    goalId = (await res.json()).data.id;
  });

  test("setup: create first issue", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Issue Alpha",
        projectId: projectId,
        priority: "high",
      },
    });
    expect(res.status()).toBe(201);
    issueId1 = (await res.json()).data.id;
  });

  test("setup: create second issue", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Issue Beta",
        priority: "medium",
      },
    });
    expect(res.status()).toBe(201);
    issueId2 = (await res.json()).data.id;
  });

  test("setup: transition issue 1 to todo", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      { data: { status: "todo" } }
    );
    expect(res.ok()).toBeTruthy();
  });

  test("dashboard shows correct counts", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/dashboard`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();

    // Agent counts
    expect(body.agents.total).toBe(1);
    expect(body.agents.active).toBe(1);
    expect(body.agents.paused).toBe(0);
    expect(body.agents.terminated).toBe(0);

    // Issue counts
    expect(body.issues.total).toBe(2);
    expect(body.issues.backlog).toBe(1); // Issue Beta
    expect(body.issues.todo).toBe(1); // Issue Alpha

    // Project count
    expect(body.projectCount).toBe(1);

    // Pending approvals
    expect(body.pendingApprovals).toBe(0);

    // Active runs
    expect(body.activeRuns).toBe(0);

    // Spend
    expect(body.spend).toBeTruthy();
    expect(body.spend.currentMonth).toBe(0);
  });

  test("dashboard includes recent activity", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/dashboard`
    );
    const body = await res.json();
    // We have created issues and updated them, so there should be activity events
    expect(body.recentActivity).toBeTruthy();
    expect(body.recentActivity.length).toBeGreaterThan(0);
  });

  test("activity endpoint returns events", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/activity`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThan(0);
    expect(body.pagination).toBeTruthy();
    expect(body.pagination.total).toBeGreaterThan(0);
  });

  test("activity events are ordered most recent first", async ({
    request,
  }) => {
    const res = await request.get(`/api/companies/${companyId}/activity`);
    const body = await res.json();
    const events = body.data;
    for (let i = 0; i < events.length - 1; i++) {
      const current = new Date(events[i].createdAt).getTime();
      const next = new Date(events[i + 1].createdAt).getTime();
      expect(current).toBeGreaterThanOrEqual(next);
    }
  });

  test("activity includes issue creation events", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/activity?entityType=issue&action=created`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    // We created 2 issues
    expect(body.length).toBeGreaterThanOrEqual(2);
    body.forEach((e: any) => {
      expect(e.entityType).toBe("issue");
      expect(e.action).toBe("created");
    });
  });

  test("activity includes issue update events", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/activity?entityType=issue&action=updated`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    // We updated issue 1 to todo
    expect(body.length).toBeGreaterThanOrEqual(1);
    body.forEach((e: any) => {
      expect(e.entityType).toBe("issue");
      expect(e.action).toBe("updated");
    });
  });

  test("activity pagination works", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/activity?limit=1&offset=0`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBe(1);
    expect(body.pagination.limit).toBe(1);
    expect(body.pagination.offset).toBe(0);
    expect(body.pagination.total).toBeGreaterThan(1);
  });

  test("dashboard for nonexistent company returns 404", async ({
    request,
  }) => {
    const res = await request.get(
      "/api/companies/00000000-0000-0000-0000-000000000000/dashboard"
    );
    expect(res.status()).toBe(404);
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
