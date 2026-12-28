import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Approvals", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let approvalId: string;

  it("setup: create company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Approvals Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("create a hire_agent approval", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/approvals`, {
      data: {
        type: "hire_agent",
        title: "Hire a new designer agent",
        description: "We need a designer to create the UI mockups",
        payload: { agentName: "Designer Agent", role: "designer" },
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.type).toBe("hire_agent");
    expect(body.title).toBe("Hire a new designer agent");
    expect(body.status).toBe("pending");
    expect(body.description).toBe(
      "We need a designer to create the UI mockups"
    );
    approvalId = body.id;
  });

  it("verify status is pending", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("pending");
  });

  it("list approvals shows 1 pending", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/approvals`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((a: any) => a.id === approvalId);
    expect(found).toBeTruthy();
    expect(found.status).toBe("pending");
  });

  it("filter approvals by status", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/approvals?status=pending`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    body.forEach((a: any) => expect(a.status).toBe("pending"));
  });

  it("add a comment to the approval", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/comments`,
      {
        data: { body: "Looks good, but can we clarify the budget?" },
      }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.body).toBe("Looks good, but can we clarify the budget?");
    expect(body.approvalId).toBe(approvalId);
  });

  it("list approval comments", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/approvals/${approvalId}/comments`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    expect(body[0].body).toBe(
      "Looks good, but can we clarify the budget?"
    );
  });

  it("request revision", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/request-revision`,
      {
        data: { note: "Please add budget details" },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("revision_requested");
    expect(body.decisionNote).toBe("Please add budget details");
  });

  it("verify status is revision_requested", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    const body = await res.json();
    expect(body.status).toBe("revision_requested");
  });

  it("resubmit the approval", async () => {
    const res = await ctx.request.post(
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
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("pending");
    // decision_note should be cleared
    expect(body.decisionNote).toBeNull();
  });

  it("verify status is pending after resubmit", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    const body = await res.json();
    expect(body.status).toBe("pending");
  });

  it("approve it", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/approve`,
      {
        data: { note: "Approved - go ahead!" },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(body.decisionNote).toBe("Approved - go ahead!");
    expect(body.decisionAt).toBeTruthy();
  });

  it("verify status is approved", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    const body = await res.json();
    expect(body.status).toBe("approved");
  });

  it("returns the same decision on an identical approval retry", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/approve`,
      { data: { note: "Approved - go ahead!" } },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(approvalId);
    expect(body.status).toBe("approved");
    expect(body.decisionNote).toBe("Approved - go ahead!");
  });

  it("cannot overwrite an approved decision with a different note", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/approve`,
      {
        data: { note: "Double approve" },
      }
    );
    // Already approved, cannot approve again
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  it("preserves the first note after a conflicting approval", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/approvals/${approvalId}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.decisionNote).toBe("Approved - go ahead!");
  });

  it("cannot reject an approved approval", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/reject`,
      {
        data: { note: "Too late" },
      }
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  it("create approval without title returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/approvals`, {
      data: { type: "hire_agent" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("create approval without type returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/approvals`, {
      data: { title: "Some approval" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
