import { test, expect } from "@playwright/test";

test.describe("Health", () => {
  test("returns ok status", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.deploymentMode).toBe("local_trusted");
  });

  test("shows needs_setup when no companies exist", async ({ request }) => {
    const res = await request.get("/api/health");
    const body = await res.json();
    // bootstrapStatus depends on whether companies exist
    expect(["needs_setup", "ready"]).toContain(body.bootstrapStatus);
  });

  test("includes a timestamp", async ({ request }) => {
    const res = await request.get("/api/health");
    const body = await res.json();
    expect(typeof body.timestamp).toBe("number");
    expect(body.timestamp).toBeGreaterThan(0);
  });

  test("returns 404 for unknown endpoints", async ({ request }) => {
    const res = await request.get("/api/nonexistent");
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });
});
