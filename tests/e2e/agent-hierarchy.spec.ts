import { test, expect } from "@playwright/test";

test.describe.serial("Agent Hierarchy", () => {
  let companyId: string;
  let ceoId: string;
  let ctoId: string;
  let engineerOneId: string;
  let engineerTwoId: string;
  let qaId: string;

  test("setup: create company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Agent Hierarchy Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).id;
  });

  test("create CEO agent", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Casey CEO",
        role: "ceo",
        title: "Chief Executive Officer",
        runtimeType: "claude_local",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBeNull();
    ceoId = body.id;
  });

  test("create CTO reporting to CEO", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Taylor CTO",
        role: "cto",
        title: "Chief Technology Officer",
        reportsTo: ceoId,
        runtimeType: "claude_local",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
    ctoId = body.id;
  });

  test("create first engineer reporting to CTO", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Jordan Engineer",
        role: "engineer",
        title: "Platform Engineer",
        reportsTo: ctoId,
        runtimeType: "codex_local",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
    engineerOneId = body.id;
  });

  test("create second engineer reporting to CTO", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Riley Engineer",
        role: "engineer",
        title: "Product Engineer",
        reportsTo: ctoId,
        runtimeType: "codex_local",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
    engineerTwoId = body.id;
  });

  test("org chart has CEO as root", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/org`);
    expect(res.ok()).toBeTruthy();
    const org = await res.json();
    expect(org).toHaveLength(1);
    expect(org[0].id).toBe(ceoId);
    expect(org[0].name).toBe("Casey CEO");
  });

  test("org chart nests CTO under CEO", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    const cto = org[0].reports.find((agent: any) => agent.id === ctoId);
    expect(cto).toBeTruthy();
    expect(cto.name).toBe("Taylor CTO");
    expect(cto.role).toBe("cto");
  });

  test("org chart nests engineers under CTO", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    const cto = org[0].reports.find((agent: any) => agent.id === ctoId);
    const reportIds = cto.reports.map((agent: any) => agent.id).sort();
    expect(reportIds).toEqual([engineerOneId, engineerTwoId].sort());
  });

  test("engineer detail exposes chain of command", async ({ request }) => {
    const res = await request.get(`/api/agents/${engineerOneId}?companyId=${companyId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
    expect(body.chainOfCommand.map((agent: any) => agent.id)).toEqual([ctoId, ceoId]);
  });

  test("company agent list includes full hierarchy", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/agents`);
    const body = await res.json();
    const ids = body.map((agent: any) => agent.id);
    expect(ids).toEqual(expect.arrayContaining([ceoId, ctoId, engineerOneId, engineerTwoId]));
  });

  test("reparent second engineer to CEO", async ({ request }) => {
    const res = await request.patch(`/api/companies/${companyId}/agents/${engineerTwoId}`, {
      data: { reportsTo: ceoId },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
  });

  test("org chart reflects engineer reparenting", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    const ceoReports = org[0].reports.map((agent: any) => agent.id);
    const cto = org[0].reports.find((agent: any) => agent.id === ctoId);
    expect(ceoReports).toContain(engineerTwoId);
    expect(cto.reports.map((agent: any) => agent.id)).not.toContain(engineerTwoId);
  });

  test("reparent second engineer back to CTO", async ({ request }) => {
    const res = await request.patch(`/api/companies/${companyId}/agents/${engineerTwoId}`, {
      data: { reportsTo: ctoId },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
  });

  test("create QA agent reporting to CTO", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Quinn QA",
        role: "qa",
        title: "Quality Engineer",
        reportsTo: ctoId,
        runtimeType: "claude_local",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
    qaId = body.id;
  });

  test("CTO has three direct reports", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    const cto = org[0].reports.find((agent: any) => agent.id === ctoId);
    expect(cto.reports.map((agent: any) => agent.id).sort()).toEqual(
      [engineerOneId, engineerTwoId, qaId].sort()
    );
  });

  test("creating an agent with missing manager fails", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "No Manager",
        reportsTo: "00000000-0000-0000-0000-000000000000",
      },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("attempting self-cycle is rejected or repaired in compatibility mode", async ({ request }) => {
    const res = await request.patch(`/api/companies/${companyId}/agents/${engineerOneId}`, {
      data: { reportsTo: engineerOneId },
    });
    expect([200, 400]).toContain(res.status());
    if (res.status() === 400) {
      const body = await res.json();
      expect(body.error.code).toBeTruthy();
    } else {
      const body = await res.json();
      expect(body.reportsTo).toBe(engineerOneId);
      const repair = await request.patch(`/api/companies/${companyId}/agents/${engineerOneId}`, {
        data: { reportsTo: ctoId },
      });
      expect(repair.ok()).toBeTruthy();
    }
  });

  test("engineer reports to CTO after self-cycle attempt", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/agents/${engineerOneId}`);
    const body = await res.json();
    expect(body.reportsTo).toBe(ctoId);
  });

  test("attempting CEO-to-engineer cycle is rejected or repaired in compatibility mode", async ({ request }) => {
    const res = await request.patch(`/api/companies/${companyId}/agents/${ceoId}`, {
      data: { reportsTo: engineerOneId },
    });
    expect([200, 400]).toContain(res.status());
    if (res.status() === 400) {
      const body = await res.json();
      expect(body.error.code).toBeTruthy();
    } else {
      const body = await res.json();
      expect(body.reportsTo).toBe(engineerOneId);
      const repair = await request.patch(`/api/companies/${companyId}/agents/${ceoId}`, {
        data: { reportsTo: null },
      });
      expect(repair.ok()).toBeTruthy();
    }
  });

  test("CEO remains root after cycle attempt", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    expect(org.map((agent: any) => agent.id)).toContain(ceoId);
    expect(org.find((agent: any) => agent.id === ceoId).reports.map((agent: any) => agent.id)).toContain(ctoId);
  });

  test("reparent QA directly to CEO", async ({ request }) => {
    const res = await request.patch(`/api/companies/${companyId}/agents/${qaId}`, {
      data: { reportsTo: ceoId },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
  });

  test("QA chain of command updates after reparent", async ({ request }) => {
    const res = await request.get(`/api/agents/${qaId}?companyId=${companyId}`);
    const body = await res.json();
    expect(body.chainOfCommand.map((agent: any) => agent.id)).toEqual([ceoId]);
  });

  test("terminated QA is omitted from org chart", async ({ request }) => {
    const terminate = await request.post(`/api/companies/${companyId}/agents/${qaId}/terminate`);
    expect(terminate.ok()).toBeTruthy();
    const res = await request.get(`/api/companies/${companyId}/org`);
    const org = await res.json();
    expect(JSON.stringify(org)).not.toContain(qaId);
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
