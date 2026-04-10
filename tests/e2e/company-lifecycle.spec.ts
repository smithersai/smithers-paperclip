import { test, expect } from "@playwright/test";

test.describe.serial("Company Lifecycle", () => {
  let companyId: string;
  let issuePrefix: string;

  test("create a company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Test Corp", description: "An integration test company" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Test Corp");
    expect(body.description).toBe("An integration test company");
    expect(body.id).toBeTruthy();
    expect(body.status).toBe("active");
    companyId = body.id;
    issuePrefix = body.issuePrefix;
  });

  test("company has auto-generated 3-letter issue prefix", () => {
    expect(issuePrefix).toBeTruthy();
    expect(issuePrefix).toMatch(/^[A-Z]{3}$/);
  });

  test("company appears in list", async ({ request }) => {
    const res = await request.get("/api/companies");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((c: any) => c.id === companyId);
    expect(found).toBeTruthy();
    expect(found.name).toBe("Test Corp");
  });

  test("get company by id", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(companyId);
    expect(body.name).toBe("Test Corp");
  });

  test("update company name", async ({ request }) => {
    const res = await request.patch(`/api/companies/${companyId}`, {
      data: { name: "Test Corp Updated" },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.name).toBe("Test Corp Updated");
  });

  test("get company stats shows zeroes", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/stats`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.companyId).toBe(companyId);
    expect(body.agentCount).toBe(0);
    expect(body.issueCount).toBe(0);
    expect(body.projectCount).toBe(0);
    expect(body.goalCount).toBe(0);
    expect(body.pendingApprovals).toBe(0);
  });

  test("update branding", async ({ request }) => {
    const res = await request.patch(`/api/companies/${companyId}/branding`, {
      data: { brandColor: "#FF5500" },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.brandColor).toBe("#FF5500");
  });

  test("archive company", async ({ request }) => {
    const res = await request.patch(`/api/companies/${companyId}`, {
      data: { status: "paused", pauseReason: "Testing archive" },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
    expect(body.pauseReason).toBe("Testing archive");
  });

  test("verify archived status via GET", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
  });

  test("delete company", async ({ request }) => {
    await ensureCompany(request);

    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.status()).toBe(204);
  });

  test("deleted company is gone from list", async ({ request }) => {
    const res = await request.get("/api/companies");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((c: any) => c.id === companyId);
    expect(found).toBeUndefined();
  });

  test("get deleted company returns 404", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}`);
    expect(res.status()).toBe(404);
  });

  test("create company without name returns 400", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { description: "missing name" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("health shows ready after company creation", async ({ request }) => {
    // Create a company to move bootstrapStatus to ready
    const create = await request.post("/api/companies", {
      data: { name: "Bootstrap Check" },
    });
    expect(create.status()).toBe(201);

    const res = await request.get("/api/health");
    const body = await res.json();
    expect(body.bootstrapStatus).toBe("ready");

    // Clean up
    const cid = (await create.json()).id;
    await request.delete(`/api/companies/${cid}`);
  });

  async function ensureCompany(request: any) {
    if (companyId) return;

    const res = await request.post("/api/companies", {
      data: { name: "Test Corp", description: "An integration test company" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    companyId = body.id;
    issuePrefix = body.issuePrefix;
  }
});
