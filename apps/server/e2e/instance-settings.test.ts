import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Instance Settings", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;

  it("setup: create a company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Instance Settings Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("GET general settings returns an object", async () => {
    const res = await ctx.request.get("/api/instance/settings/general");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body).toBeTruthy();
    expect(typeof body).toBe("object");
    expect(Array.isArray(body)).toBe(false);
  });

  it("PATCH general settings updates values", async () => {
    const res = await ctx.request.patch("/api/instance/settings/general", {
      data: {
        instance_name: "E2E Instance",
        timezone: "America/New_York",
        telemetry_enabled: true,
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.instance_name).toBe("E2E Instance");
    expect(body.timezone).toBe("America/New_York");
    expect(body.telemetry_enabled).toBe(true);
  });

  it("general settings persist across requests", async () => {
    const res = await ctx.request.get("/api/instance/settings/general");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.instance_name).toBe("E2E Instance");
    expect(body.timezone).toBe("America/New_York");
    expect(body.telemetry_enabled).toBe(true);
  });

  it("GET experimental settings returns an object", async () => {
    const res = await ctx.request.get("/api/instance/settings/experimental");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body).toBeTruthy();
    expect(typeof body).toBe("object");
    expect(Array.isArray(body)).toBe(false);
  });

  it("PATCH experimental settings updates values", async () => {
    const res = await ctx.request.patch("/api/instance/settings/experimental", {
      data: {
        experimental_agent_autonomy: true,
        experimental_multi_agent: true,
        experimental_worktrees: false,
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.experimental_agent_autonomy).toBe(true);
    expect(body.experimental_multi_agent).toBe(true);
    expect(body.experimental_worktrees).toBe(false);
  });

  it("experimental settings persist across requests", async () => {
    const res = await ctx.request.get("/api/instance/settings/experimental");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.experimental_agent_autonomy).toBe(true);
    expect(body.experimental_multi_agent).toBe(true);
    expect(body.experimental_worktrees).toBe(false);
  });

  it("GET all settings includes persisted general and experimental values", async () => {
    const res = await ctx.request.get("/api/instance/settings");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.instance_name).toBe("E2E Instance");
    expect(body.timezone).toBe("America/New_York");
    expect(body.experimental_agent_autonomy).toBe(true);
    expect(body.experimental_multi_agent).toBe(true);
  });

  it("PATCH general settings with non-object body returns 400", async () => {
    const res = await ctx.request.patch("/api/instance/settings/general", {
      data: 123,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("PATCH experimental settings with null body returns 400", async () => {
    const res = await ctx.request.patch("/api/instance/settings/experimental", {
      data: null,
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
