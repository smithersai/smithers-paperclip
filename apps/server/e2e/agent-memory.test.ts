import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Agent Memory", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;

  it("setup: create company and agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Memory Test Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Memory Agent",
        role: "engineer",
        runtimeType: "test_mock",
      },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("store memory facts via API", async () => {
    const res = await ctx.request.post(`/api/agents/${agentId}/memory?companyId=${companyId}`, {
      data: {
        facts: [
          {
            key: "preference.language",
            value: "Prefers TypeScript for backend workflow tasks.",
          },
          {
            key: "learned.pattern",
            value: "Check existing compatibility routes before adding new API handlers.",
          },
        ],
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.facts).toHaveLength(2);
  });

  it("retrieve memory facts", async () => {
    const res = await ctx.request.get(`/api/agents/${agentId}/memory?companyId=${companyId}`);
    expect(res.ok).toBeTruthy();
    const facts = await res.json();
    expect(facts.map((fact: any) => fact.key)).toEqual([
      "learned.pattern",
      "preference.language",
    ]);
    expect(facts.find((fact: any) => fact.key === "preference.language").value)
      .toContain("TypeScript");
  });

  it("search memory", async () => {
    const res = await ctx.request.get(
      `/api/agents/${agentId}/memory/search?companyId=${companyId}&q=TypeScript%20workflow`,
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.results.length).toBeGreaterThan(0);
    expect(body.results.some((result: any) => result.content.includes("TypeScript"))).toBeTruthy();
  });

  it("clear memory", async () => {
    const clearRes = await ctx.request.delete(`/api/agents/${agentId}/memory?companyId=${companyId}`);
    expect(clearRes.status).toBe(204);

    const listRes = await ctx.request.get(`/api/agents/${agentId}/memory?companyId=${companyId}`);
    expect(listRes.ok).toBeTruthy();
    expect(await listRes.json()).toEqual([]);

    const searchRes = await ctx.request.get(
      `/api/agents/${agentId}/memory/search?companyId=${companyId}&q=TypeScript`,
    );
    expect(searchRes.ok).toBeTruthy();
    const searchBody = await searchRes.json();
    expect(searchBody.results).toEqual([]);
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.status).toBe(204);
  });
});
