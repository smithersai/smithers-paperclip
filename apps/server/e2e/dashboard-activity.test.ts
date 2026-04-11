import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Dashboard and Activity", () => {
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
  let goalId: string;
  let issueId1: string;
  let issueId2: string;

  it("setup: create company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Dashboard Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("setup: create agent", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Dash Agent", runtimeType: "claude_local" },
    });
    expect(res.status).toBe(201);
    agentId = (await res.json()).id;
  });

  it("setup: create project", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/projects`, {
      data: { name: "Dashboard Project" },
    });
    expect(res.status).toBe(201);
    projectId = (await res.json()).id;
  });

  it("setup: create goal", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/goals`, {
      data: { title: "Deliver Q3 OKR" },
    });
    expect(res.status).toBe(201);
    goalId = (await res.json()).id;
  });

  it("setup: create first issue", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Issue Alpha",
        projectId: projectId,
        priority: "high",
      },
    });
    expect(res.status).toBe(201);
    issueId1 = (await res.json()).id;
  });

  it("setup: create second issue", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Issue Beta",
        priority: "medium",
      },
    });
    expect(res.status).toBe(201);
    issueId2 = (await res.json()).id;
  });

  it("setup: transition issue 1 to todo", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      { data: { status: "todo" } }
    );
    expect(res.ok).toBeTruthy();
  });

  it("dashboard shows correct counts", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/dashboard`
    );
    expect(res.ok).toBeTruthy();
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

  it("dashboard includes recent activity", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/dashboard`
    );
    const body = await res.json();
    // We have created issues and updated them, so there should be activity events
    expect(body.recentActivity).toBeTruthy();
    expect(body.recentActivity.length).toBeGreaterThan(0);
  });

  it("activity endpoint returns events", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/activity`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const events = Array.isArray(body) ? body : body.data ?? body.events ?? [];
    expect(events.length).toBeGreaterThan(0);
  });

  it("activity events are ordered most recent first", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/activity`);
    const body = await res.json();
    const events = body;
    for (let i = 0; i < events.length - 1; i++) {
      const current = new Date(events[i].createdAt).getTime();
      const next = new Date(events[i + 1].createdAt).getTime();
      expect(current).toBeGreaterThanOrEqual(next);
    }
  });

  it("activity includes issue creation events", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/activity?entityType=issue&action=created`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    // We created 2 issues
    expect(body.length).toBeGreaterThanOrEqual(2);
    body.forEach((e: any) => {
      expect(e.entityType).toBe("issue");
      expect(e.action).toBe("created");
    });
  });

  it("activity includes issue update events", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/activity?entityType=issue&action=updated`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    // We updated issue 1 to todo
    expect(body.length).toBeGreaterThanOrEqual(1);
    body.forEach((e: any) => {
      expect(e.entityType).toBe("issue");
      expect(e.action).toBe("updated");
    });
  });

  it("activity pagination works", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/activity?limit=1&offset=0`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const events = Array.isArray(body) ? body : body.data ?? [];
    expect(events.length).toBe(1);
  });

  it("dashboard for nonexistent company returns 404", async () => {
    const res = await ctx.request.get(
      "/api/companies/00000000-0000-0000-0000-000000000000/dashboard"
    );
    expect(res.status).toBe(404);
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
