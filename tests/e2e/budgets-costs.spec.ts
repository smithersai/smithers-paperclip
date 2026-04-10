import { test, expect } from "@playwright/test";

test.describe.serial("Budgets and Costs", () => {
  let companyId: string;
  let agentId: string;
  let policyId: string;

  test("setup: create company + agent", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Budget Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await request.post(
      `/api/companies/${companyId}/agents`,
      {
        data: { name: "Cost Tracker", runtimeType: "claude_local" },
      }
    );
    expect(agentRes.status()).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  test("create a budget policy: company scope, hard stop at 1000 cents", async ({
    request,
  }) => {
    const res = await request.post(`/api/companies/${companyId}/budgets`, {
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
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.scope).toBe("company");
    expect(body.amount).toBe(1000);
    expect(body.metric).toBe("billed_cents");
    expect(body.hardStop).toBe(1);
    expect(body.active).toBe(1);
    policyId = body.id;
  });

  test("verify policy exists in list", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/budgets`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((p: any) => p.id === policyId);
    expect(found).toBeTruthy();
    expect(found.scope).toBe("company");
    expect(found.amount).toBe(1000);
  });

  test("check budget incidents - should be empty", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/budgets/incidents`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body).toEqual([]);
  });

  test("get cost summary - should be zero", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.totalCostCents).toBe(0);
    expect(body.eventCount).toBe(0);
    expect(body.totalInputTokens).toBe(0);
    expect(body.totalOutputTokens).toBe(0);
  });

  test("get costs by agent - should be empty", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/costs/by-agent`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body).toEqual([]);
  });

  test("get costs by model - should be empty", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/costs/by-model`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body).toEqual([]);
  });

  test("get cost events - should be empty", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/costs/events`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body).toEqual([]);
  });

  test("update budget policy amount", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/budgets/${policyId}`,
      {
        data: { amount: 2000, warningPct: 90 },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.amount).toBe(2000);
    expect(body.warningPct).toBe(90);
  });

  test("disable budget policy", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/budgets/${policyId}`,
      {
        data: { active: false },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.active).toBe(0);
  });

  test("delete budget policy", async ({ request }) => {
    await ensureBudgetPolicy(request);

    const res = await request.delete(
      `/api/companies/${companyId}/budgets/${policyId}`
    );
    expect(res.status()).toBe(204);
  });

  test("deleted policy is gone from list", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/budgets`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((p: any) => p.id === policyId);
    expect(found).toBeUndefined();
  });

  test("create budget policy without required fields returns 400", async ({
    request,
  }) => {
    const res = await request.post(`/api/companies/${companyId}/budgets`, {
      data: { scope: "company" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });

  async function ensureBudgetPolicy(request: any) {
    if (companyId && policyId) return;

    if (!companyId) {
      const companyRes = await request.post("/api/companies", {
        data: { name: "Budget Co" },
      });
      expect(companyRes.status()).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    const policyRes = await request.post(`/api/companies/${companyId}/budgets`, {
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
    expect(policyRes.status()).toBe(201);
    policyId = (await policyRes.json()).id;
  }
});
