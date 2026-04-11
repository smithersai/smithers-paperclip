import { describe, it, test, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Sidebar Badges Detail", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;
  let issueId1: string;
  let issueId2: string;
  let pendingApprovalId: string;
  let approvedApprovalId: string;

  it("setup: create a company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Sidebar Badge Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("setup: create agents", async () => {
    const firstRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Badge Agent One", runtimeType: "claude_local" },
    });
    expect(firstRes.status).toBe(201);
    agentId = (await firstRes.json()).id;

    const secondRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Badge Agent Two",
        runtimeType: "claude_local",
        reportsTo: agentId,
      },
    });
    expect(secondRes.status).toBe(201);
  });

  it("setup: create issues", async () => {
    const firstRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Sidebar badge issue one", priority: "high" },
    });
    expect(firstRes.status).toBe(201);
    issueId1 = (await firstRes.json()).id;

    const secondRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Sidebar badge issue two", priority: "medium" },
    });
    expect(secondRes.status).toBe(201);
    issueId2 = (await secondRes.json()).id;
  });

  it("setup: create pending and approved approvals", async () => {
    const pendingRes = await ctx.request.post(`/api/companies/${companyId}/approvals`, {
      data: {
        type: "hire_agent",
        title: "Pending sidebar approval",
        payload: { agentName: "Pending Agent" },
      },
    });
    expect(pendingRes.status).toBe(201);
    pendingApprovalId = (await pendingRes.json()).id;

    const approvedRes = await ctx.request.post(`/api/companies/${companyId}/approvals`, {
      data: {
        type: "budget_change",
        title: "Approved sidebar approval",
        payload: { amount: 1000 },
      },
    });
    expect(approvedRes.status).toBe(201);
    approvedApprovalId = (await approvedRes.json()).id;

    const approveRes = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${approvedApprovalId}/approve`,
      { data: { note: "Approved for badge count setup" } }
    );
    expect(approveRes.ok).toBeTruthy();
  });

  it("sidebar-badges returns correct counts after creating agents, issues, and approvals", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/sidebar-badges`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();

    expect(body.inbox).toBe(2);
    expect(body.approvals).toBe(1);

    if ("openIssues" in body) {
      expect(body.openIssues).toBe(2);
    }
    if ("activeRuns" in body) {
      expect(body.activeRuns).toBe(0);
    }
    if ("failedRuns" in body) {
      expect(body.failedRuns).toBe(0);
    }
    if ("joinRequests" in body) {
      expect(body.joinRequests).toBe(0);
    }
  });

  it("marking one issue done decreases open issue badges where supported", async () => {
    const todoRes = await ctx.request.patch(`/api/companies/${companyId}/issues/${issueId1}`, {
      data: { status: "todo" },
    });
    expect(todoRes.ok).toBeTruthy();

    const inProgressRes = await ctx.request.patch(`/api/companies/${companyId}/issues/${issueId1}`, {
      data: { status: "in_progress" },
    });
    expect(inProgressRes.ok).toBeTruthy();

    const reviewRes = await ctx.request.patch(`/api/companies/${companyId}/issues/${issueId1}`, {
      data: { status: "in_review" },
    });
    expect(reviewRes.ok).toBeTruthy();

    const doneRes = await ctx.request.patch(`/api/companies/${companyId}/issues/${issueId1}`, {
      data: { status: "done" },
    });
    expect(doneRes.ok).toBeTruthy();

    const res = await ctx.request.get(`/api/companies/${companyId}/sidebar-badges`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.inbox).toBe(1);
    if ("openIssues" in body) {
      expect(body.openIssues).toBe(1);
    }
  });

  it("approving the pending approval decreases approval badge count", async () => {
    const approveRes = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${pendingApprovalId}/approve`,
      { data: { note: "Approved for badge count assertion" } }
    );
    expect(approveRes.ok).toBeTruthy();

    const res = await ctx.request.get(`/api/companies/${companyId}/sidebar-badges`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.approvals).toBe(0);
  });

  it("sidebar-badges for nonexistent company returns 404", async () => {
    const res = await ctx.request.get(
      "/api/companies/00000000-0000-0000-0000-000000000000/sidebar-badges"
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("issue ids used for counts are scoped to setup data", () => {
    expect(issueId1).toBeTruthy();
    expect(issueId2).toBeTruthy();
    expect(pendingApprovalId).toBeTruthy();
    expect(approvedApprovalId).toBeTruthy();
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
