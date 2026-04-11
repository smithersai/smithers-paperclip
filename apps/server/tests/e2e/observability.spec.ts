import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import type { ServerConfig } from "../../src/config.js";
import { closeDatabase, initDatabase } from "../../src/domain/db/client.js";
import { migrateDatabase } from "../../src/domain/db/migrate.js";
import { createApiApp } from "../../src/api/app.js";
import { resetApiMetricsForTest } from "../../src/observability/metrics.js";

describe("observability", () => {
  let app: Hono;

  beforeEach(async () => {
    closeDatabase();
    resetApiMetricsForTest();

    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);

    const config: ServerConfig = {
      deploymentMode: "local_trusted",
      exposure: "private",
      databaseMode: "sqlite-compat",
      port: 0,
      host: "127.0.0.1",
      instanceDir: ".paperclip-test",
      storageProvider: "local",
      secretProvider: "local",
      telemetry: false,
    };

    app = new Hono();
    app.route("/api", createApiApp(db, config));
  });

  afterEach(() => {
    closeDatabase();
    resetApiMetricsForTest();
  });

  it("returns Prometheus text format from GET /api/metrics", async () => {
    const response = await app.request("/api/metrics");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain; version=0.0.4");
    expect(body).toContain("# HELP");
    expect(body).toContain("# TYPE");
    expect(body).toContain("api_requests_total");
  });

  it("includes Smithers counters", async () => {
    const response = await app.request("/api/metrics");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).toContain("smithers_runs_total");
    expect(body).toContain("smithers_nodes_started");
  });

  it("increments request counters after API calls", async () => {
    const beforeResponse = await app.request("/api/metrics");
    const before = sumMetricSamples(await beforeResponse.text(), "api_requests_total");

    await app.request("/api/health");
    await app.request("/api/health");

    const afterResponse = await app.request("/api/metrics");
    const afterBody = await afterResponse.text();
    const after = sumMetricSamples(afterBody, "api_requests_total");

    expect(after).toBeGreaterThanOrEqual(before + 2);
    expect(afterBody).toMatch(/api_requests_total\{[^}]*method="GET"[^}]*path="\/api\/health"[^}]*status="200"[^}]*}/);
    expect(afterBody).toContain("api_request_duration_seconds_count");
  });
});

function sumMetricSamples(body: string, metricName: string) {
  return body
    .split("\n")
    .filter((line) => line.startsWith(`${metricName}{`) || line.startsWith(`${metricName} `))
    .reduce((sum, line) => {
      const value = Number(line.trim().split(/\s+/).at(-1));
      return Number.isFinite(value) ? sum + value : sum;
    }, 0);
}
