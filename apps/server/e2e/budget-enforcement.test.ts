import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { getSqlite } from "../src/domain/db/client.js";

describe("Budget Enforcement at Runtime", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;
  let hardPolicyId: string;
  let hardIncidentId: string;

  it("setup: create company and agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Runtime Budget Co", monthlyBudget: 500 },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Budget Runner", runtimeType: "claude_local" },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("hard stop creates an incident and pauses the agent", async () => {
    const policyRes = await ctx.request.post(`/api/companies/${companyId}/budgets`, {
      data: {
        scope: "agent",
        scopeId: agentId,
        amount: 100,
        warningPct: 80,
        hardStop: true,
        notifications: true,
      },
    });
    expect(policyRes.status).toBe(201);
    const policy = await policyRes.json();
    hardPolicyId = policy.id;

    const costRes = await ctx.request.post(`/api/companies/${companyId}/costs`, {
      data: {
        agentId,
        costCents: 150,
        provider: "test",
        biller: "test",
        billingType: "tokens",
        model: "test-model",
        inputTokens: 10,
        outputTokens: 5,
      },
    });
    expect(costRes.status).toBe(201);
    const cost = await costRes.json();
    expect(cost.budgetEvaluation.breached).toBe(true);
    expect(cost.budgetEvaluation.incidents).toHaveLength(1);
    expect(cost.budgetEvaluation.incidents[0].policyId).toBe(hardPolicyId);

    const incidentsRes = await ctx.request.get(`/api/companies/${companyId}/budgets/incidents?status=active`);
    expect(incidentsRes.ok).toBeTruthy();
    const incidents = await incidentsRes.json();
    expect(incidents).toHaveLength(1);
    expect(incidents[0].budgetPolicyId).toBe(hardPolicyId);
    expect(incidents[0].observedAmount).toBe(150);
    hardIncidentId = incidents[0].id;

    const agentRes = await ctx.request.get(`/api/companies/${companyId}/agents/${agentId}`);
    expect(agentRes.ok).toBeTruthy();
    const agent = await agentRes.json();
    expect(agent.status).toBe("paused");
    expect(agent.pauseReason).toBe("budget");
  });

  it("dashboard reports budget utilization and active incidents", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/dashboard`);
    expect(res.ok).toBeTruthy();
    const dashboard = await res.json();

    expect(dashboard.costs.monthSpendCents).toBe(150);
    expect(dashboard.costs.monthUtilizationPercent).toBe(30);
    expect(dashboard.budgets.activeIncidentCount).toBe(1);
    expect(dashboard.budgets.utilizationPercent).toBe(30);
  });

  it("paused agent heartbeat is blocked by preflight", async () => {
    await ensurePausedBudgetAgent();

    const res = await ctx.request.post(`/api/companies/${companyId}/agents/${agentId}/heartbeat/invoke`, {
      data: { source: "on_demand", reason: "budget preflight check" },
    });
    expect(res.status).toBe(201);
    const run = await res.json();

    await expect
      .poll(async () => {
        const runRes = await ctx.request.get(`/api/heartbeat-runs/${run.id}`);
        const latest = await runRes.json();
        return latest.status;
      })
      .toBe("failed");

    const finalRunRes = await ctx.request.get(`/api/heartbeat-runs/${run.id}`);
    const finalRun = await finalRunRes.json();
    expect(finalRun.error).toContain("Agent is paused");
  });

  it("raise_and_resume resolves the incident and reactivates the agent", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/budgets/incidents/${hardIncidentId}/resolve`,
      { data: { action: "raise_and_resume", amount: 300 } },
    );
    expect(res.ok).toBeTruthy();
    const incident = await res.json();
    expect(incident.status).toBe("resolved_resumed");

    const policyRes = await ctx.request.get(`/api/companies/${companyId}/budgets`);
    expect(policyRes.ok).toBeTruthy();
    const policies = await policyRes.json();
    const policy = policies.find((item: any) => item.id === hardPolicyId);
    expect(policy.amount).toBe(300);

    const agentRes = await ctx.request.get(`/api/companies/${companyId}/agents/${agentId}`);
    expect(agentRes.ok).toBeTruthy();
    const agent = await agentRes.json();
    expect(agent.status).toBe("active");
    expect(agent.pauseReason).toBeNull();
  });

  it("soft threshold warning logs activity without blocking", async () => {
    const softRes = await ctx.request.post(`/api/companies/${companyId}/budgets`, {
      data: {
        scope: "agent",
        scopeId: agentId,
        amount: 400,
        warningPct: 50,
        hardStop: false,
        notifications: true,
      },
    });
    expect(softRes.status).toBe(201);
    const softPolicy = await softRes.json();

    const costRes = await ctx.request.post(`/api/companies/${companyId}/costs`, {
      data: {
        agentId,
        costCents: 60,
        provider: "test",
        biller: "test",
        billingType: "tokens",
        model: "test-model",
      },
    });
    expect(costRes.status).toBe(201);
    const cost = await costRes.json();
    expect(cost.budgetEvaluation.warnings.some((warning: any) => warning.policyId === softPolicy.id)).toBe(true);
    expect(cost.budgetEvaluation.incidents).toHaveLength(0);

    const activityRes = await ctx.request.get(
      `/api/companies/${companyId}/activity?entityType=budget_policy&action=budget.warning`,
    );
    expect(activityRes.ok).toBeTruthy();
    const activity = await activityRes.json();
    expect(activity.some((event: any) => event.entityId === softPolicy.id)).toBe(true);

    const agentRes = await ctx.request.get(`/api/companies/${companyId}/agents/${agentId}`);
    expect(agentRes.ok).toBeTruthy();
    const agent = await agentRes.json();
    expect(agent.status).toBe("active");
  });

  it("manual budget overview includes active incident count and utilization", async () => {
    const evaluateRes = await ctx.request.post(`/api/companies/${companyId}/budgets/evaluate`, {
      data: {},
    });
    expect(evaluateRes.ok).toBeTruthy();

    const overviewRes = await ctx.request.get(`/api/companies/${companyId}/budgets/overview`);
    expect(overviewRes.ok).toBeTruthy();
    const overview = await overviewRes.json();

    expect(overview.activeIncidentCount ?? overview.activeIncidents?.length ?? 0).toBe(0);
    expect(overview.utilizationPercent).toBe(42);
    expect(overview.policies.length).toBeGreaterThanOrEqual(2);
  });

  it("resets company and agent monthly spend on first heartbeat invocation of a new month", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Monthly Reset Co", monthlyBudget: 2500 },
    });
    expect(companyRes.status).toBe(201);
    const monthlyCompanyId = (await companyRes.json()).id as string;

    const agentRes = await ctx.request.post(`/api/companies/${monthlyCompanyId}/agents`, {
      data: { name: "Monthly Reset Agent", runtimeType: "claude_local" },
    });
    expect(agentRes.status).toBe(201);
    const monthlyAgentId = (await agentRes.json()).id as string;

    const db = getSqlite();
    const now = Math.floor(Date.now() / 1000);
    db.prepare("UPDATE companies SET current_month_spend = ?, updated_at = ? WHERE id = ?")
      .run(999, now, monthlyCompanyId);
    db.prepare("UPDATE agents SET status = 'paused', current_month_spend = ?, updated_at = ? WHERE id = ? AND company_id = ?")
      .run(777, now, monthlyAgentId, monthlyCompanyId);

    const invokeRes = await ctx.request.post(`/api/companies/${monthlyCompanyId}/agents/${monthlyAgentId}/heartbeat/invoke`, {
      data: { source: "on_demand", reason: "monthly reset validation" },
    });
    expect(invokeRes.status).toBe(201);
    const run = await invokeRes.json() as { id: string };

    await expect
      .poll(async () => {
        const runRes = await ctx.request.get(`/api/heartbeat-runs/${run.id}`);
        const latest = await runRes.json();
        return latest.status;
      })
      .toBe("failed");

    const companyRow = db
      .prepare("SELECT current_month_spend FROM companies WHERE id = ?")
      .get(monthlyCompanyId) as { current_month_spend: number } | undefined;
    const agentRow = db
      .prepare("SELECT current_month_spend FROM agents WHERE id = ? AND company_id = ?")
      .get(monthlyAgentId, monthlyCompanyId) as { current_month_spend: number } | undefined;

    expect(Number(companyRow?.current_month_spend ?? -1)).toBe(0);
    expect(Number(agentRow?.current_month_spend ?? -1)).toBe(0);
  });

  async function ensurePausedBudgetAgent() {
    if (companyId && agentId) return;

    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Runtime Budget Co", monthlyBudget: 500 },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Budget Runner", runtimeType: "claude_local" },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;

    const policyRes = await ctx.request.post(`/api/companies/${companyId}/budgets`, {
      data: {
        scope: "agent",
        scopeId: agentId,
        amount: 100,
        warningPct: 80,
        hardStop: true,
        notifications: true,
      },
    });
    expect(policyRes.status).toBe(201);
    hardPolicyId = (await policyRes.json()).id;

    const costRes = await ctx.request.post(`/api/companies/${companyId}/costs`, {
      data: {
        agentId,
        costCents: 150,
        provider: "test",
        biller: "test",
        billingType: "tokens",
        model: "test-model",
      },
    });
    expect(costRes.status).toBe(201);

    const incidentsRes = await ctx.request.get(`/api/companies/${companyId}/budgets/incidents?status=active`);
    expect(incidentsRes.ok).toBeTruthy();
    hardIncidentId = (await incidentsRes.json())[0]?.id;
  }
});
