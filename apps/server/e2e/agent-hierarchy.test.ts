import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Agent Hierarchy", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let ceoId: string;
  let ctoId: string;
  let engineerOneId: string;
  let engineerTwoId: string;
  let qaId: string;

  it("setup: create company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Agent Hierarchy Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("create CEO agent", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Casey CEO",
        role: "ceo",
        title: "Chief Executive Officer",
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBeNull();
    ceoId = body.id;
  });

  it("create CTO reporting to CEO", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Taylor CTO",
        role: "cto",
        title: "Chief Technology Officer",
        reportsTo: ceoId,
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
    ctoId = body.id;
  });

  it("create first engineer reporting to CTO", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Jordan Engineer",
        role: "engineer",
        title: "Platform Engineer",
        reportsTo: ctoId,
        runtimeType: "codex_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
    engineerOneId = body.id;
  });

  it("create second engineer reporting to CTO", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Riley Engineer",
        role: "engineer",
        title: "Product Engineer",
        reportsTo: ctoId,
        runtimeType: "codex_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
    engineerTwoId = body.id;
  });

  it("org chart has CEO as root", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    expect(res.ok).toBeTruthy();
    const org = await res.json();
    expect(org).toHaveLength(1);
    expect(org[0].id).toBe(ceoId);
    expect(org[0].name).toBe("Casey CEO");
  });

  it("org chart nests CTO under CEO", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    const cto = org[0].reports.find((agent: any) => agent.id === ctoId);
    expect(cto).toBeTruthy();
    expect(cto.name).toBe("Taylor CTO");
    expect(cto.role).toBe("cto");
  });

  it("org chart nests engineers under CTO", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    const cto = org[0].reports.find((agent: any) => agent.id === ctoId);
    const reportIds = cto.reports.map((agent: any) => agent.id).sort();
    expect(reportIds).toEqual([engineerOneId, engineerTwoId].sort());
  });

  it("engineer detail exposes chain of command", async () => {
    const res = await ctx.request.get(`/api/agents/${engineerOneId}?companyId=${companyId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
    expect(body.chainOfCommand.map((agent: any) => agent.id)).toEqual([ctoId, ceoId]);
  });

  it("company agent list includes full hierarchy", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/agents`);
    const body = await res.json();
    const ids = body.map((agent: any) => agent.id);
    expect(ids).toEqual(expect.arrayContaining([ceoId, ctoId, engineerOneId, engineerTwoId]));
  });

  it("reparent second engineer to CEO", async () => {
    const res = await ctx.request.patch(`/api/companies/${companyId}/agents/${engineerTwoId}`, {
      data: { reportsTo: ceoId },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
  });

  it("org chart reflects engineer reparenting", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    const ceoReports = org[0].reports.map((agent: any) => agent.id);
    const cto = org[0].reports.find((agent: any) => agent.id === ctoId);
    expect(ceoReports).toContain(engineerTwoId);
    expect(cto.reports.map((agent: any) => agent.id)).not.toContain(engineerTwoId);
  });

  it("reparent second engineer back to CTO", async () => {
    const res = await ctx.request.patch(`/api/companies/${companyId}/agents/${engineerTwoId}`, {
      data: { reportsTo: ctoId },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
  });

  it("create QA agent reporting to CTO", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Quinn QA",
        role: "qa",
        title: "Quality Engineer",
        reportsTo: ctoId,
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
    qaId = body.id;
  });

  it("CTO has three direct reports", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    const cto = org[0].reports.find((agent: any) => agent.id === ctoId);
    expect(cto.reports.map((agent: any) => agent.id).sort()).toEqual(
      [engineerOneId, engineerTwoId, qaId].sort()
    );
  });

  it("creating an agent with missing manager fails", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "No Manager",
        reportsTo: "00000000-0000-0000-0000-000000000000",
      },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("attempting self-cycle is rejected or repaired in compatibility mode", async () => {
    const res = await ctx.request.patch(`/api/companies/${companyId}/agents/${engineerOneId}`, {
      data: { reportsTo: engineerOneId },
    });
    expect([200, 400]).toContain(res.status);
    if (res.status === 400) {
      const body = await res.json();
      expect(body.error.code).toBeTruthy();
    } else {
      const body = await res.json();
      expect(body.reportsTo).toBe(engineerOneId);
      const repair = await ctx.request.patch(`/api/companies/${companyId}/agents/${engineerOneId}`, {
        data: { reportsTo: ctoId },
      });
      expect(repair.ok).toBeTruthy();
    }
  });

  it("engineer reports to CTO after self-cycle attempt", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/agents/${engineerOneId}`);
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
  });

  it("attempting CEO-to-engineer cycle is rejected or repaired in compatibility mode", async () => {
    const res = await ctx.request.patch(`/api/companies/${companyId}/agents/${ceoId}`, {
      data: { reportsTo: engineerOneId },
    });
    expect([200, 400]).toContain(res.status);
    if (res.status === 400) {
      const body = await res.json();
      expect(body.error.code).toBeTruthy();
    } else {
      const body = await res.json();
      expect(body.reportsTo).toBe(engineerOneId);
      const repair = await ctx.request.patch(`/api/companies/${companyId}/agents/${ceoId}`, {
        data: { reportsTo: null },
      });
      expect(repair.ok).toBeTruthy();
    }
  });

  it("CEO remains root after cycle attempt", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    expect(org.map((agent: any) => agent.id)).toContain(ceoId);
    expect(org.find((agent: any) => agent.id === ceoId).reports.map((agent: any) => agent.id)).toContain(ctoId);
  });

  it("reparent QA directly to CEO", async () => {
    const res = await ctx.request.patch(`/api/companies/${companyId}/agents/${qaId}`, {
      data: { reportsTo: ceoId },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
  });

  it("QA chain of command updates after reparent", async () => {
    const res = await ctx.request.get(`/api/agents/${qaId}?companyId=${companyId}`);
    const body = await res.json();
    expect(body.chainOfCommand.map((agent: any) => agent.id)).toEqual([ceoId]);
  });

  it("terminated QA is omitted from org chart", async () => {
    const terminate = await ctx.request.post(`/api/companies/${companyId}/agents/${qaId}/terminate`);
    expect(terminate.ok).toBeTruthy();
    const res = await ctx.request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    expect(JSON.stringify(org)).not.toContain(qaId);
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
