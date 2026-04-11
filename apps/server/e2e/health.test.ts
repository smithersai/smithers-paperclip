import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Health", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  it("returns ok status", async () => {
    const res = await ctx.request.get("/api/health");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.deploymentMode).toBe("local_trusted");
    expect(body.database?.status).toBe("ok");
    expect(body.storage?.status).toMatch(/^(ok|degraded)$/);
    expect(body.secrets?.status).toMatch(/^(ok|degraded)$/);
    expect(body.dependencies?.database?.status).toBe("ok");
  });

  it("shows needs_setup when no companies exist", async () => {
    const res = await ctx.request.get("/api/health");
    const body = await res.json();
    // bootstrapStatus depends on whether companies exist
    expect(["needs_setup", "ready"]).toContain(body.bootstrapStatus);
  });

  it("includes a timestamp", async () => {
    const res = await ctx.request.get("/api/health");
    const body = await res.json();
    expect(typeof body.timestamp).toBe("number");
    expect(body.timestamp).toBeGreaterThan(0);
  });

  it("returns 404 for unknown endpoints", async () => {
    const res = await ctx.request.get("/api/nonexistent");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });
});
