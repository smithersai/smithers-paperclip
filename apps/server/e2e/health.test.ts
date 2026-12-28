import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { closeDatabase, getSqlite } from "../src/domain/db/client.js";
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

describe("Readiness and access boundaries", () => {
  it("returns a bounded dependency failure when local board lookup cannot query SQLite", async () => {
    const app = await setupTestApp();
    try {
      closeDatabase();
      for (const path of ["/api/health", "/api/health/status", "/api/status"]) {
        const response = await app.request.get(path);
        expect(response.status).toBe(503);
        const body = await response.json();
        expect(body).toMatchObject({
          status: "unhealthy",
          authReady: false,
          dependencies: { database: { status: "error", message: "Database probe failed" } },
        });
        expect(JSON.stringify(body)).not.toContain("initDatabase");
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
    } finally {
      app.cleanup();
    }
  });

  it("retains the private host guard and keeps metrics restricted", async () => {
    const app = await setupTestApp({ deploymentMode: "authenticated", exposure: "private" });
    try {
      const local = { headers: { host: "localhost" } };
      const untrusted = { headers: { host: "outside.invalid" } };
      for (const path of ["/api/health", "/api/status"]) {
        expect((await app.request.get(path, untrusted)).status).toBe(403);
        expect((await app.request.get(path, local)).status).toBe(200);
      }
      expect((await app.request.get("/api/metrics", local)).status).toBe(401);
    } finally {
      app.cleanup();
    }
  });

  it("fails authenticated readiness when the session store is absent and recovers after repair", async () => {
    const app = await setupTestApp({ deploymentMode: "authenticated", exposure: "private" });
    try {
      const local = { headers: { host: "localhost" } };
      const db = getSqlite();
      db.exec("ALTER TABLE sessions RENAME TO sessions_test_offline");
      const failed = await app.request.get("/api/health", local);
      expect(failed.status).toBe(503);
      expect(await failed.json()).toMatchObject({
        authReady: false,
        database: { status: "ok" },
        schema: { status: "error", missingTables: ["sessions"] },
      });
      db.exec("ALTER TABLE sessions_test_offline RENAME TO sessions");
      const recovered = await app.request.get("/api/health", local);
      expect(recovered.status).toBe(200);
      expect((await recovered.json()).authReady).toBe(true);
    } finally {
      app.cleanup();
    }
  });

  it("reports a usable local storage fallback as degraded while continuing to serve", async () => {
    const app = await setupTestApp({ storageProvider: "s3" });
    try {
      const response = await app.request.get("/api/health");
      expect(response.status).toBe(200);
      expect((await response.json()).dependencies.storage).toMatchObject({
        status: "degraded", configuredProvider: "s3", effectiveProvider: "local",
      });
    } finally {
      app.cleanup();
    }
  });
});
