import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Budgets and Costs", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;
  let policyId: string;

  it("setup: create company + agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Budget Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(
      `/api/companies/${companyId}/agents`,
      {
        data: { name: "Cost Tracker", runtimeType: "claude_local" },
      }
    );
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("create a budget policy: company scope, hard stop at 1000 cents", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/budgets`, {
      data: {
        scope: "company",
        amount: 1000,
        metric: "billed_cents",
        window: "calendar_month_utc",
        warningPct: 80,
        hardStop: true,
        notifications: true,
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.scope).toBe("company");
    expect(body.amount).toBe(1000);
    expect(body.metric).toBe("billed_cents");
    expect(body.hardStop).toBe(1);
    expect(body.active).toBe(1);
    policyId = body.id;
  });

  it("verify policy exists in list", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/budgets`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((p: any) => p.id === policyId);
    expect(found).toBeTruthy();
    expect(found.scope).toBe("company");
    expect(found.amount).toBe(1000);
  });

  it("check budget incidents - should be empty", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/budgets/incidents`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body).toEqual([]);
  });

  it("get cost summary - should be zero", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.totalCostCents).toBe(0);
    expect(body.eventCount).toBe(0);
    expect(body.totalInputTokens).toBe(0);
    expect(body.totalOutputTokens).toBe(0);
  });

  it("get costs by agent - should be empty", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/costs/by-agent`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body).toEqual([]);
  });

  it("get costs by model - should be empty", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/costs/by-model`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body).toEqual([]);
  });

  it("get cost events - should be empty", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/costs/events`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body).toEqual([]);
  });

  it("update budget policy amount", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/budgets/${policyId}`,
      {
        data: { amount: 2000, warningPct: 90 },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.amount).toBe(2000);
    expect(body.warningPct).toBe(90);
  });

  it("disable budget policy", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/budgets/${policyId}`,
      {
        data: { active: false },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.active).toBe(0);
  });

  it("delete budget policy", async () => {
    await ensureBudgetPolicy();

    const res = await ctx.request.delete(
      `/api/companies/${companyId}/budgets/${policyId}`
    );
    expect(res.status).toBe(204);
  });

  it("deleted policy is gone from list", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/budgets`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((p: any) => p.id === policyId);
    expect(found).toBeUndefined();
  });

  it("create budget policy without required fields returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/budgets`, {
      data: { scope: "company" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });

  async function ensureBudgetPolicy() {
    if (companyId && policyId) return;

    if (!companyId) {
      const companyRes = await ctx.request.post("/api/companies", {
        data: { name: "Budget Co" },
      });
      expect(companyRes.status).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    const policyRes = await ctx.request.post(`/api/companies/${companyId}/budgets`, {
      data: {
        scope: "company",
        amount: 1000,
        metric: "billed_cents",
        window: "calendar_month_utc",
        warningPct: 80,
        hardStop: true,
        notifications: true,
      },
    });
    expect(policyRes.status).toBe(201);
    policyId = (await policyRes.json()).id;
  }
});
