import { describe, it, expect, beforeAll, afterAll, test } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Cost Attribution", () => {
  let ctx: TestContext;

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;
  let secondAgentId: string;
  let projectId: string;
  let issueId: string;
  let costEventId: string;
  let secondCostEventId: string;
  let financeEventId: string;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  it("setup: create company and primary agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Cost Attribution Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Cost Owner", role: "engineer", runtimeType: "claude_local" },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("setup: create attributed project", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/projects`, {
      data: { name: "Costed Project", description: "Project with attributed spend" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Costed Project");
    projectId = body.id;
  });

  it("setup: create attributed issue", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Costed issue", projectId, billingCode: "FIN-ATTR-1" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.projectId).toBe(projectId);
    expect(body.billingCode).toBe("FIN-ATTR-1");
    issueId = body.id;
  });

  it("cost summary starts empty", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.totalCostCents).toBe(0);
    expect(body.eventCount).toBe(0);
  });

  it("cost breakdowns start empty", async () => {
    const byAgent = await ctx.request.get(`/api/companies/${companyId}/costs/by-agent`);
    const byModel = await ctx.request.get(`/api/companies/${companyId}/costs/by-model`);
    const byProject = await ctx.request.get(`/api/companies/${companyId}/costs/by-project`);
    expect(await byAgent.json()).toEqual([]);
    expect(await byModel.json()).toEqual([]);
    expect(await byProject.json()).toEqual([]);
  });

  it("record cost event with full attribution", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/costs`, {
      data: {
        agentId,
        issueId,
        projectId,
        billingCode: "FIN-ATTR-1",
        provider: "openai",
        biller: "openai",
        billingType: "metered_api",
        model: "gpt-4.1",
        inputTokens: 1200,
        cachedInputTokens: 250,
        outputTokens: 350,
        costCents: 199,
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.agentId).toBe(agentId);
    expect(body.issueId).toBe(issueId);
    expect(body.projectId).toBe(projectId);
    expect(body.model).toBe("gpt-4.1");
    costEventId = body.id;
  });

  it("recorded cost event exposes token attribution", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/events`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((event: any) => event.id === costEventId);
    expect(found.inputTokens).toBe(1200);
    expect(found.cachedInputTokens).toBe(250);
    expect(found.outputTokens).toBe(350);
    expect(found.costCents).toBe(199);
  });

  it("cost summary includes attributed event", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs`);
    const body = await res.json();
    expect(body.totalCostCents).toBe(199);
    expect(body.totalInputTokens).toBe(1200);
    expect(body.totalCachedInputTokens).toBe(250);
    expect(body.totalOutputTokens).toBe(350);
    expect(body.eventCount).toBe(1);
  });

  it("cost-by-agent aggregation includes agent", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/by-agent`);
    const body = await res.json();
    const found = body.find((row: any) => row.agentId === agentId);
    expect(found.agentName).toBe("Cost Owner");
    expect(found.totalCostCents).toBe(199);
    expect(found.eventCount).toBe(1);
  });

  it("cost-by-model aggregation includes model and provider", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/by-model`);
    const body = await res.json();
    const found = body.find((row: any) => row.model === "gpt-4.1");
    expect(found.provider).toBe("openai");
    expect(found.totalCostCents).toBe(199);
    expect(found.totalOutputTokens).toBe(350);
  });

  it("cost-by-project aggregation includes project", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/by-project`);
    const body = await res.json();
    const found = body.find((row: any) => row.projectId === projectId);
    expect(found.projectName).toBe("Costed Project");
    expect(found.totalCostCents).toBe(199);
    expect(found.totalInputTokens).toBe(1200);
  });

  it("cost event list can filter by agent", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/events?agentId=${agentId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.map((event: any) => event.id)).toContain(costEventId);
    expect(body.every((event: any) => event.agentId === agentId)).toBe(true);
  });

  it("setup: create second agent for split attribution", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Second Cost Owner", role: "qa", runtimeType: "codex_local" },
    });
    expect(res.status).toBe(201);
    secondAgentId = (await res.json()).id;
  });

  it("record second cost event on a different model", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/costs`, {
      data: {
        agentId: secondAgentId,
        provider: "anthropic",
        biller: "anthropic",
        billingType: "metered_api",
        model: "claude-3-5-sonnet",
        inputTokens: 400,
        outputTokens: 120,
        costCents: 51,
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.agentId).toBe(secondAgentId);
    secondCostEventId = body.id;
  });

  it("summary totals both cost events", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs`);
    const body = await res.json();
    expect(body.totalCostCents).toBe(250);
    expect(body.eventCount).toBe(2);
    expect(body.currentMonthSpend).toBe(250);
  });

  it("cost-by-agent separates agents", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/by-agent`);
    const body = await res.json();
    expect(body.find((row: any) => row.agentId === agentId).totalCostCents).toBe(199);
    expect(body.find((row: any) => row.agentId === secondAgentId).totalCostCents).toBe(51);
  });

  it("cost-by-model separates provider model pairs", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/by-model`);
    const body = await res.json();
    expect(body.find((row: any) => row.model === "gpt-4.1").totalCostCents).toBe(199);
    expect(body.find((row: any) => row.model === "claude-3-5-sonnet").totalCostCents).toBe(51);
  });

  it("project breakdown keeps attributed project row", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/by-project`);
    const body = await res.json();
    const projectRow = body.find((row: any) => row.projectId === projectId);
    expect(projectRow.totalCostCents).toBe(199);
    expect(body.map((row: any) => row.totalCostCents)).toContain(51);
  });

  it("agent detail exposes monthly spend", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/agents/${agentId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.spentMonthlyCents).toBe(199);
  });

  test("seed finance event for the primary cost event", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/costs/finance-events`, {
      data: {
        agentId,
        issueId,
        projectId,
        costEventId,
        billingCode: "FIN-ATTR-1",
        eventKind: "inference_charge",
        direction: "debit",
        description: "Attributed inference charge",
        amountCents: 199,
        unit: "request",
        quantity: 1,
        provider: "openai",
        biller: "openai",
        model: "gpt-4.1",
        currency: "USD",
        estimated: false,
        metadataJson: { source: "cost-attribution-e2e" },
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    financeEventId = body.id;
    expect(financeEventId).toBeTruthy();
  });

  it("finance events include cost attribution", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/finance-events`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((event: any) => event.id === financeEventId);
    expect(found.costEventId).toBe(costEventId);
    expect(found.agentId).toBe(agentId);
    expect(found.issueId).toBe(issueId);
    expect(found.projectId).toBe(projectId);
    expect(found.amountCents).toBe(199);
  });

  it("finance summary includes debit amount", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/costs/finance-summary`);
    const body = await res.json();
    expect(body.debitCents).toBe(199);
    expect(body.creditCents).toBe(0);
    expect(body.netCents).toBe(199);
    expect(body.eventCount).toBe(1);
  });

  it("finance by kind and biller aggregate the seeded event", async () => {
    const byKind = await ctx.request.get(`/api/companies/${companyId}/costs/finance-by-kind`);
    const byBiller = await ctx.request.get(`/api/companies/${companyId}/costs/finance-by-biller`);
    const kindRows = await byKind.json();
    const billerRows = await byBiller.json();
    expect(kindRows.find((row: any) => row.eventKind === "inference_charge").debitCents).toBe(199);
    expect(billerRows.find((row: any) => row.biller === "openai").debitCents).toBe(199);
  });

  test("cost event ids are distinct", () => {
    expect(costEventId).toBeTruthy();
    expect(secondCostEventId).toBeTruthy();
    expect(secondCostEventId).not.toBe(costEventId);
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
