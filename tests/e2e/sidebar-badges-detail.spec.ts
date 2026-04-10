import { test, expect } from "@playwright/test";

test.describe.serial("Sidebar Badges Detail", () => {
  let companyId: string;
  let agentId: string;
  let issueId1: string;
  let issueId2: string;
  let pendingApprovalId: string;
  let approvedApprovalId: string;

  test("setup: create a company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Sidebar Badge Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).id;
  });

  test("setup: create agents", async ({ request }) => {
    const firstRes = await request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Badge Agent One", runtimeType: "claude_local" },
    });
    expect(firstRes.status()).toBe(201);
    agentId = (await firstRes.json()).id;

    const secondRes = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Badge Agent Two",
        runtimeType: "claude_local",
        reportsTo: agentId,
      },
    });
    expect(secondRes.status()).toBe(201);
  });

  test("setup: create issues", async ({ request }) => {
    const firstRes = await request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Sidebar badge issue one", priority: "high" },
    });
    expect(firstRes.status()).toBe(201);
    issueId1 = (await firstRes.json()).id;

    const secondRes = await request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Sidebar badge issue two", priority: "medium" },
    });
    expect(secondRes.status()).toBe(201);
    issueId2 = (await secondRes.json()).id;
  });

  test("setup: create pending and approved approvals", async ({ request }) => {
    const pendingRes = await request.post(`/api/companies/${companyId}/approvals`, {
      data: {
        type: "hire_agent",
        title: "Pending sidebar approval",
        payload: { agentName: "Pending Agent" },
      },
    });
    expect(pendingRes.status()).toBe(201);
    pendingApprovalId = (await pendingRes.json()).id;

    const approvedRes = await request.post(`/api/companies/${companyId}/approvals`, {
      data: {
        type: "budget_change",
        title: "Approved sidebar approval",
        payload: { amount: 1000 },
      },
    });
    expect(approvedRes.status()).toBe(201);
    approvedApprovalId = (await approvedRes.json()).id;

    const approveRes = await request.post(
      `/api/companies/${companyId}/approvals/${approvedApprovalId}/approve`,
      { data: { note: "Approved for badge count setup" } }
    );
    expect(approveRes.ok()).toBeTruthy();
  });

  test("sidebar-badges returns correct counts after creating agents, issues, and approvals", async ({
    request,
  }) => {
    const res = await request.get(`/api/companies/${companyId}/sidebar-badges`);
    expect(res.ok()).toBeTruthy();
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

  test("marking one issue done decreases open issue badges where supported", async ({ request }) => {
    const todoRes = await request.patch(`/api/companies/${companyId}/issues/${issueId1}`, {
      data: { status: "todo" },
    });
    expect(todoRes.ok()).toBeTruthy();

    const inProgressRes = await request.patch(`/api/companies/${companyId}/issues/${issueId1}`, {
      data: { status: "in_progress" },
    });
    expect(inProgressRes.ok()).toBeTruthy();

    const reviewRes = await request.patch(`/api/companies/${companyId}/issues/${issueId1}`, {
      data: { status: "in_review" },
    });
    expect(reviewRes.ok()).toBeTruthy();

    const doneRes = await request.patch(`/api/companies/${companyId}/issues/${issueId1}`, {
      data: { status: "done" },
    });
    expect(doneRes.ok()).toBeTruthy();

    const res = await request.get(`/api/companies/${companyId}/sidebar-badges`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.inbox).toBe(1);
    if ("openIssues" in body) {
      expect(body.openIssues).toBe(1);
    }
  });

  test("approving the pending approval decreases approval badge count", async ({ request }) => {
    const approveRes = await request.post(
      `/api/companies/${companyId}/approvals/${pendingApprovalId}/approve`,
      { data: { note: "Approved for badge count assertion" } }
    );
    expect(approveRes.ok()).toBeTruthy();

    const res = await request.get(`/api/companies/${companyId}/sidebar-badges`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.approvals).toBe(0);
  });

  test("sidebar-badges for nonexistent company returns 404", async ({ request }) => {
    const res = await request.get(
      "/api/companies/00000000-0000-0000-0000-000000000000/sidebar-badges"
    );
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("issue ids used for counts are scoped to setup data", () => {
    expect(issueId1).toBeTruthy();
    expect(issueId2).toBeTruthy();
    expect(pendingApprovalId).toBeTruthy();
    expect(approvedApprovalId).toBeTruthy();
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
