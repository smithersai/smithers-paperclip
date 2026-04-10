import { test, expect } from "@playwright/test";

test.describe.serial("Approvals", () => {
  let companyId: string;
  let approvalId: string;

  test("setup: create company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Approvals Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).data.id;
  });

  test("create a hire_agent approval", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/approvals`, {
      data: {
        type: "hire_agent",
        title: "Hire a new designer agent",
        description: "We need a designer to create the UI mockups",
        payload: { agentName: "Designer Agent", role: "designer" },
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.type).toBe("hire_agent");
    expect(body.title).toBe("Hire a new designer agent");
    expect(body.status).toBe("pending");
    expect(body.description).toBe(
      "We need a designer to create the UI mockups"
    );
    approvalId = body.id;
  });

  test("verify status is pending", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("pending");
  });

  test("list approvals shows 1 pending", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/approvals`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((a: any) => a.id === approvalId);
    expect(found).toBeTruthy();
    expect(found.status).toBe("pending");
  });

  test("filter approvals by status", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/approvals?status=pending`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    body.forEach((a: any) => expect(a.status).toBe("pending"));
  });

  test("add a comment to the approval", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/comments`,
      {
        data: { body: "Looks good, but can we clarify the budget?" },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.body).toBe("Looks good, but can we clarify the budget?");
    expect(body.approvalId).toBe(approvalId);
  });

  test("list approval comments", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/approvals/${approvalId}/comments`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    expect(body.data[0].body).toBe(
      "Looks good, but can we clarify the budget?"
    );
  });

  test("request revision", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/request-revision`,
      {
        data: { note: "Please add budget details" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("revision_requested");
    expect(body.decisionNote).toBe("Please add budget details");
  });

  test("verify status is revision_requested", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    const body = await res.json();
    expect(body.status).toBe("revision_requested");
  });

  test("resubmit the approval", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/resubmit`,
      {
        data: {
          description: "Updated with budget: $500/month",
          payload: {
            agentName: "Designer Agent",
            role: "designer",
            budget: 500,
          },
        },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("pending");
    // decision_note should be cleared
    expect(body.decisionNote).toBeNull();
  });

  test("verify status is pending after resubmit", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    const body = await res.json();
    expect(body.status).toBe("pending");
  });

  test("approve it", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/approve`,
      {
        data: { note: "Approved - go ahead!" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(body.decisionNote).toBe("Approved - go ahead!");
    expect(body.decisionAt).toBeTruthy();
  });

  test("verify status is approved", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    const body = await res.json();
    expect(body.status).toBe("approved");
  });

  test("approve again is idempotent (returns error since already approved)", async ({
    request,
  }) => {
    const res = await request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/approve`,
      {
        data: { note: "Double approve" },
      }
    );
    // Already approved, cannot approve again
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  test("cannot reject an approved approval", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/reject`,
      {
        data: { note: "Too late" },
      }
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  test("create approval without title returns 400", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/approvals`, {
      data: { type: "hire_agent" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("create approval without type returns 400", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/approvals`, {
      data: { title: "Some approval" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
