import { describe, it, test, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Company Lifecycle", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let issuePrefix: string;

  it("create a company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Test Corp", description: "An integration test company" },
    });
    expect(res.status).toBe(201);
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

  it("company appears in list", async () => {
    const res = await ctx.request.get("/api/companies");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((c: any) => c.id === companyId);
    expect(found).toBeTruthy();
    expect(found.name).toBe("Test Corp");
  });

  it("get company by id", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(companyId);
    expect(body.name).toBe("Test Corp");
  });

  it("update company name", async () => {
    const res = await ctx.request.patch(`/api/companies/${companyId}`, {
      data: { name: "Test Corp Updated" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.name).toBe("Test Corp Updated");
  });

  it("get company stats shows zeroes", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/stats`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.companyId).toBe(companyId);
    expect(body.agentCount).toBe(0);
    expect(body.issueCount).toBe(0);
    expect(body.projectCount).toBe(0);
    expect(body.goalCount).toBe(0);
    expect(body.pendingApprovals).toBe(0);
  });

  it("update branding", async () => {
    const res = await ctx.request.patch(`/api/companies/${companyId}/branding`, {
      data: { brandColor: "#FF5500" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.brandColor).toBe("#FF5500");
  });

  it("archive company", async () => {
    const res = await ctx.request.patch(`/api/companies/${companyId}`, {
      data: { status: "paused", pauseReason: "Testing archive" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
    expect(body.pauseReason).toBe("Testing archive");
  });

  it("verify archived status via GET", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
  });

  it("delete company", async () => {
    await ensureCompany();

    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.status).toBe(204);
  });

  it("deleted company is gone from list", async () => {
    const res = await ctx.request.get("/api/companies");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((c: any) => c.id === companyId);
    expect(found).toBeUndefined();
  });

  it("get deleted company returns 404", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}`);
    expect(res.status).toBe(404);
  });

  it("create company without name returns 400", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { description: "missing name" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("health shows ready after company creation", async () => {
    // Create a company to move bootstrapStatus to ready
    const create = await ctx.request.post("/api/companies", {
      data: { name: "Bootstrap Check" },
    });
    expect(create.status).toBe(201);

    const res = await ctx.request.get("/api/health");
    const body = await res.json();
    expect(body.bootstrapStatus).toBe("ready");

    // Clean up
    const cid = (await create.json()).id;
    await ctx.request.delete(`/api/companies/${cid}`);
  });

  async function ensureCompany() {
    if (companyId) return;

    const res = await ctx.request.post("/api/companies", {
      data: { name: "Test Corp", description: "An integration test company" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    companyId = body.id;
    issuePrefix = body.issuePrefix;
  }
});
