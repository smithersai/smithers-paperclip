import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Org Chart", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let ceoId: string;
  let managerId: string;
  let engineerId: string;
  let independentId: string;

  it("setup: create a company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Org Chart Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("setup: create CEO agent", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Olivia CEO",
        role: "executive",
        title: "CEO",
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    ceoId = (await res.json()).id;
  });

  it("setup: create manager reporting to CEO", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Mason Manager",
        role: "manager",
        title: "Engineering Manager",
        reportsTo: ceoId,
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
    managerId = body.id;
  });

  it("setup: create engineer reporting to manager", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Eli Engineer",
        role: "engineer",
        title: "Staff Engineer",
        reportsTo: managerId,
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(managerId);
    engineerId = body.id;
  });

  it("setup: create independent root agent", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Iris Independent",
        role: "advisor",
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    independentId = (await res.json()).id;
  });

  it("GET /companies/:cid/org returns agent hierarchy", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    expect(res.ok).toBeTruthy();
    const org = await res.json();

    expect(Array.isArray(org)).toBe(true);
    const ceo = org.find((node: any) => node.id === ceoId);
    const independent = org.find((node: any) => node.id === independentId);

    expect(ceo).toBeTruthy();
    expect(ceo.name).toBe("Olivia CEO");
    expect(ceo.role).toBe("executive");
    expect(ceo.status).toBe("active");
    expect(independent).toBeTruthy();
    expect(independent.reports).toEqual([]);

    const manager = ceo.reports.find((node: any) => node.id === managerId);
    expect(manager).toBeTruthy();
    expect(manager.name).toBe("Mason Manager");
    expect(manager.reports.length).toBe(1);
    expect(manager.reports[0].id).toBe(engineerId);
    expect(manager.reports[0].name).toBe("Eli Engineer");
  });

  it("agents with reportsTo expose chain of command on detail", async () => {
    const res = await ctx.request.get(`/api/agents/${engineerId}`);
    expect(res.ok).toBeTruthy();
    const engineer = await res.json();
    expect(engineer.reportsTo).toBe(managerId);
    expect(engineer.chainOfCommand.map((agent: any) => agent.id)).toEqual([managerId, ceoId]);
  });

  it("terminated agents are omitted from org chart", async () => {
    const terminateRes = await ctx.request.post(`/api/companies/${companyId}/agents/${independentId}/terminate`);
    expect(terminateRes.ok).toBeTruthy();

    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    expect(res.ok).toBeTruthy();
    const org = await res.json();
    const independent = org.find((node: any) => node.id === independentId);
    expect(independent).toBeUndefined();
  });

  it("creating an agent with invalid reportsTo returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Invalid Reporter",
        reportsTo: "00000000-0000-0000-0000-000000000000",
      },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("org for nonexistent company returns 404", async () => {
    const res = await ctx.request.get("/api/companies/00000000-0000-0000-0000-000000000000/org");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
