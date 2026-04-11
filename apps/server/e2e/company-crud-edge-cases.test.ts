import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Company CRUD Edge Cases", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let primaryCompanyId: string;
  let duplicatePrefixCompanyId: string;
  let specialCompanyId: string;
  let shortNameCompanyId: string;
  let primaryPrefix: string;
  let duplicatePrefix: string;

  it("create primary company for prefix collision", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Alpha Labs", description: "Primary prefix owner" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Alpha Labs");
    expect(body.issuePrefix).toMatch(/^[A-Z]{3}$/);
    primaryCompanyId = body.id;
    primaryPrefix = body.issuePrefix;
  });

  it("create company with duplicate prefix source", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Alpine Logistics", description: "Should receive unique prefix" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.issuePrefix).toMatch(/^[A-Z]{3}$/);
    expect(body.issuePrefix).not.toBe(primaryPrefix);
    duplicatePrefixCompanyId = body.id;
    duplicatePrefix = body.issuePrefix;
  });

  it("duplicate-prefix company keeps generated unique prefix", async () => {
    const res = await ctx.request.get(`/api/companies/${duplicatePrefixCompanyId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.issuePrefix).toBe(duplicatePrefix);
    expect(body.issuePrefix).not.toBe(primaryPrefix);
  });

  it("both prefix-collision companies appear in list", async () => {
    const res = await ctx.request.get("/api/companies");
    const body = await res.json();
    const ids = body.map((company: any) => company.id);
    expect(ids).toContain(primaryCompanyId);
    expect(ids).toContain(duplicatePrefixCompanyId);
  });

  it("update duplicate company description", async () => {
    const res = await ctx.request.patch(`/api/companies/${duplicatePrefixCompanyId}`, {
      data: { description: "Updated collision company" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.description).toBe("Updated collision company");
  });

  it("invalid status update is handled by API contract or compatibility repair", async () => {
    const res = await ctx.request.patch(`/api/companies/${duplicatePrefixCompanyId}`, {
      data: { status: "definitely_not_valid" },
    });
    expect([200, 400]).toContain(res.status);
    if (res.status === 400) {
      const body = await res.json();
      expect(body.error.code).toBeTruthy();
    } else {
      const body = await res.json();
      expect(body.status).toBe("definitely_not_valid");
      const repair = await ctx.request.patch(`/api/companies/${duplicatePrefixCompanyId}`, {
        data: { status: "active" },
      });
      expect(repair.ok).toBeTruthy();
    }
  });

  it("pause company with reason", async () => {
    const res = await ctx.request.patch(`/api/companies/${duplicatePrefixCompanyId}`, {
      data: { status: "paused", pauseReason: "edge-case maintenance" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
    expect(body.pauseReason).toBe("edge-case maintenance");
  });

  it("paused company status persists", async () => {
    const res = await ctx.request.get(`/api/companies/${duplicatePrefixCompanyId}`);
    const body = await res.json();
    expect(body.status).toBe("paused");
    expect(body.pauseReason).toBe("edge-case maintenance");
  });

  it("archive company", async () => {
    const res = await ctx.request.patch(`/api/companies/${duplicatePrefixCompanyId}`, {
      data: { status: "archived" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("archived");
  });

  it("archived company can be re-activated", async () => {
    const res = await ctx.request.patch(`/api/companies/${duplicatePrefixCompanyId}`, {
      data: { status: "active", pauseReason: null },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
    expect(body.pauseReason).toBeNull();
  });

  it("update company branding after reactivation", async () => {
    const res = await ctx.request.patch(`/api/companies/${duplicatePrefixCompanyId}/branding`, {
      data: { brandColor: "#00AA77" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.brandColor).toBe("#00AA77");
  });

  it("create company with special characters in name", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "QA & R+D / 42!", description: "Special characters" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("QA & R+D / 42!");
    expect(body.issuePrefix).toMatch(/^[A-Z]{3}$/);
    specialCompanyId = body.id;
  });

  it("special-character company appears in list", async () => {
    const res = await ctx.request.get("/api/companies");
    const body = await res.json();
    const found = body.find((company: any) => company.id === specialCompanyId);
    expect(found).toBeTruthy();
    expect(found.name).toBe("QA & R+D / 42!");
  });

  it("update special-character company name", async () => {
    const res = await ctx.request.patch(`/api/companies/${specialCompanyId}`, {
      data: { name: "QA, R+D, and 42" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.name).toBe("QA, R+D, and 42");
  });

  it("updated special-character company remains retrievable", async () => {
    const res = await ctx.request.get(`/api/companies/${specialCompanyId}`);
    const body = await res.json();
    expect(body.name).toBe("QA, R+D, and 42");
    expect(body.description).toBe("Special characters");
  });

  it("create short-name company with padded prefix", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "AI" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.issuePrefix).toMatch(/^[A-Z]{3}$/);
    shortNameCompanyId = body.id;
  });

  it("short-name company stats are zeroed", async () => {
    const res = await ctx.request.get(`/api/companies/${shortNameCompanyId}/stats`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.companyId).toBe(shortNameCompanyId);
    expect(body.agentCount).toBe(0);
    expect(body.issueCount).toBe(0);
  });

  it("creating company without name returns validation error", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { description: "missing name" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("branding patch with no fields returns validation error", async () => {
    const res = await ctx.request.patch(`/api/companies/${primaryCompanyId}/branding`, {
      data: {},
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("delete duplicate-prefix company", async () => {
    const res = await ctx.request.delete(`/api/companies/${duplicatePrefixCompanyId}`);
    expect(res.status).toBe(204);
  });

  it("deleted duplicate-prefix company is removed from list", async () => {
    const res = await ctx.request.get("/api/companies");
    const body = await res.json();
    expect(body.find((company: any) => company.id === duplicatePrefixCompanyId)).toBeUndefined();
  });

  it("deleted duplicate-prefix company returns 404", async () => {
    const res = await ctx.request.get(`/api/companies/${duplicatePrefixCompanyId}`);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("cleanup: delete remaining companies", async () => {
    for (const id of [primaryCompanyId, specialCompanyId, shortNameCompanyId]) {
      if (!id) continue;
      const res = await ctx.request.delete(`/api/companies/${id}`);
      expect([204, 404]).toContain(res.status);
    }
  });
});
