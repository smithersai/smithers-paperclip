import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import type { ServerConfig } from "../src/config.js";
import { metricsRoutes } from "../src/api/compatibility-routes/metrics.js";
import type { Actor } from "../src/api/middleware/auth.js";
import { privateHostnameGuard, trustedOriginBoardMutationGuard } from "../src/api/middleware/request-guards.js";
import { requestLogger } from "../src/api/middleware/request-logger.js";
import {
  api_errors_total,
  api_request_duration_seconds,
  api_requests_total,
  renderProductMetrics,
  resetApiMetricsForTest,
} from "../src/observability/metrics.js";

type TestRequest = {
  get: (url: string, opts?: { headers?: Record<string, string> }) => Promise<Response>;
  post: (url: string, opts?: { data?: unknown; headers?: Record<string, string> }) => Promise<Response>;
};

type TestContext = {
  app: Hono;
  request: TestRequest;
};

const BASE_CONFIG: ServerConfig = {
  deploymentMode: "local_trusted",
  exposure: "private",
  databaseMode: "sqlite-compat",
  port: 0,
  host: "127.0.0.1",
  instanceDir: process.cwd(),
  storageProvider: "local",
  secretProvider: "local",
  telemetry: false,
};

function boardActor(overrides: Partial<Actor> = {}): Actor {
  return {
    type: "board",
    id: "__local_board__",
    userId: null,
    agentId: null,
    companyIds: [],
    scopes: ["*"],
    authSource: "local_trusted",
    ...overrides,
  };
}

function setupMiddlewareTestApp(input: {
  configOverrides?: Partial<ServerConfig>;
  actor?: Actor;
} = {}): TestContext {
  const config: ServerConfig = {
    ...BASE_CONFIG,
    ...(input.configOverrides ?? {}),
  };

  const actor = input.actor ?? boardActor();
  const app = new Hono();

  app.use("*", requestLogger());
  app.use("*", privateHostnameGuard(config));
  app.use("*", (c, next) => {
    c.set("actor", actor);
    return next();
  });
  app.use("*", trustedOriginBoardMutationGuard(config));

  app.onError((error, c) => {
    const message = error instanceof Error ? error.message : String(error);
    const isBadRequest =
      error instanceof SyntaxError || /json|body|parse|invalid request/i.test(message);
    return c.json(
      {
        error: {
          code: isBadRequest ? "BAD_REQUEST" : "INTERNAL_ERROR",
          message: isBadRequest ? "Invalid request body" : "Internal server error",
        },
      },
      isBadRequest ? 400 : 500,
    );
  });

  app.get("/api/health", (c) => c.json({ ok: true }));
  app.route("/api/metrics", metricsRoutes());

  app.post("/api/companies", async (c) => {
    const body = await c.req.json() as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) {
      return c.json(
        {
          error: {
            code: "VALIDATION",
            message: "name is required",
          },
        },
        400,
      );
    }
    return c.json({ id: `co_${randomBytes(8).toString("hex")}`, name }, 201);
  });

  const request: TestRequest = {
    get: (url, opts) => app.request(url, { headers: opts?.headers ?? {} }),
    post: (url, opts) =>
      app.request(url, {
        method: "POST",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: {
          ...(opts?.data ? { "Content-Type": "application/json" } : {}),
          ...(opts?.headers ?? {}),
        },
      }),
  };

  return { app, request };
}

describe("Middleware & infrastructure e2e", () => {
  beforeEach(() => {
    resetApiMetricsForTest();
  });

  afterEach(() => {
    resetApiMetricsForTest();
    vi.restoreAllMocks();
    delete process.env.BOARD_READ_ONLY_MODE;
  });

  it("GET /metrics returns Prometheus text output", async () => {
    const ctx = setupMiddlewareTestApp();

    const warmup = await ctx.request.get("/api/health");
    expect(warmup.status).toBe(200);

    const response = await ctx.request.get("/api/metrics");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toContain("text/plain");

    const body = await response.text();
    expect(body).toContain("# HELP api_requests_total");
    expect(body).toContain("# TYPE api_requests_total counter");
    expect(body).toMatch(/api_requests_total(?:\{[^}]*\})?\s+\d+/);
    expect(body).toMatch(/api_request_duration_seconds_bucket\{[^}]*le=\"\+Inf\"[^}]*\}\s+\d+/);
  });

  it("invalid request body returns 400 validation details", async () => {
    const ctx = setupMiddlewareTestApp();

    const response = await ctx.request.post("/api/companies", {
      data: {},
    });
    expect(response.status).toBe(400);

    const body = await response.json();
    expect(body.error.code).toBe("VALIDATION");
    expect(String(body.error.message)).toContain("name");
  });

  it("malformed JSON request body returns 400 bad request details", async () => {
    const ctx = setupMiddlewareTestApp();

    const response = await ctx.app.request("/api/companies", {
      method: "POST",
      body: "{\"name\":\"Broken JSON\"",
      headers: {
        "Content-Type": "application/json",
      },
    });
    expect(response.status).toBe(400);

    const body = await response.json();
    expect(body.error.code).toBe("BAD_REQUEST");
    expect(String(body.error.message)).toContain("Invalid request body");
  });

  it("private hostname guard rejects non-whitelisted hosts in authenticated private mode", async () => {
    const ctx = setupMiddlewareTestApp({
      configOverrides: {
        deploymentMode: "authenticated",
        exposure: "private",
      },
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const host = `public-${randomBytes(4).toString("hex")}.example.com`;
    const response = await ctx.app.request(`http://${host}/api/health`);
    expect(response.status).toBe(403);

    const body = await response.json();
    expect(body.error.code).toBe("PRIVATE_HOST_REQUIRED");
    expect(body.error.remediation.host).toBe(host);
    expect(body.error.remediation.allowlist).toContain("localhost");
    expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({
      status: 403,
      path: "unmatched",
      request_id: response.headers.get("X-Request-Id"),
    });
    expect(renderProductMetrics()).toContain('path="unmatched",status="403"');
  });

  it("board mutation guard blocks board mutations while read-only mode is enabled", async () => {
    process.env.BOARD_READ_ONLY_MODE = "true";

    const ctx = setupMiddlewareTestApp({
      configOverrides: {
        deploymentMode: "authenticated",
        exposure: "private",
      },
      actor: boardActor({
        id: "board-user-id",
        userId: "board-user-id",
        authSource: "session_bearer",
      }),
    });

    const denied = await ctx.request.post("/api/companies", {
      data: { name: "Read-only Blocked Co" },
    });
    expect(denied.status).toBe(403);
    const body = await denied.json();
    expect(body.error.code).toBe("BOARD_READ_ONLY");
    expect(String(body.error.message).toLowerCase()).toContain("read-only");
  });

  it("logs only completion metadata and ignores caller-provided request IDs", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const ctx = setupMiddlewareTestApp();
    const sentinel = "private-sentinel";
    const response = await ctx.request.post(`/api/companies?search=${sentinel}`, {
      data: { name: sentinel, password: sentinel, nested: { secretKey: sentinel } },
      headers: {
        Authorization: `Bearer ${sentinel}`,
        "X-Api-Key": sentinel,
        "X-Request-Id": sentinel,
      },
    });
    expect(response.status).toBe(201);
    expect((await response.json()).name).toBe(sentinel);

    const requestId = response.headers.get("X-Request-Id");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(info).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(info.mock.calls[0][0]);
    expect(entry).toEqual({
      timestamp: expect.any(String),
      level: "info",
      message: "request completed",
      request_id: requestId,
      method: "POST",
      path: "/api/companies",
      status: 201,
      duration_ms: expect.any(Number),
    });
    expect(entry.duration_ms).toBeGreaterThanOrEqual(0);
    expect(renderProductMetrics()).not.toContain(requestId);
  });

  it("bounds all metric maps for dynamic routes, unknown methods and unmatched requests", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { app } = setupMiddlewareTestApp();
    app.get("/api/invites/:token", (c) => c.notFound());
    app.all("*", (c) => c.notFound());

    for (let i = 0; i < 32; i++) {
      const token = `private-sentinel-${i}`;
      await app.request(`/api/invites/${token}?q=${token}`);
      await app.request(`/api/missing/${token}`, { method: i % 2 ? "PROPFIND" : "REPORT" });
    }

    expect(warn).toHaveBeenCalledTimes(64);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private-sentinel");
    const metrics = renderProductMetrics();
    expect(metrics).not.toContain("private-sentinel");
    for (const map of [api_requests_total, api_errors_total, api_request_duration_seconds]) {
      expect(map.size).toBe(2);
    }
    for (const name of ["api_requests_total", "api_errors_total", "api_request_duration_seconds_count"]) {
      expect(metrics).toContain(`${name}{method="GET",path="/api/invites/:token",status="404"} 32`);
      expect(metrics).toContain(`${name}{method="OTHER",path="unmatched",status="404"} 32`);
    }
  });

  it("records the error response without the exception or its inputs", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { app } = setupMiddlewareTestApp();
    app.get("/api/failure/:id", (c) => {
      throw new Error(`private-sentinel-exception ${c.req.url}`);
    });
    const response = await app.request("/api/failure/private-sentinel-path?q=private-sentinel-query");
    expect(response.status).toBe(500);
    expect((await response.json()).error.code).toBe("INTERNAL_ERROR");
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.parse(error.mock.calls[0][0])).toMatchObject({
      message: "request completed",
      request_id: response.headers.get("X-Request-Id"),
      path: "/api/failure/:id",
      status: 500,
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain("private-sentinel");
    const metrics = renderProductMetrics();
    expect(metrics).not.toContain("private-sentinel");
    expect(metrics).toContain('api_errors_total{method="GET",path="/api/failure/:id",status="500"} 1');
  });

  it("still emits one safe failure record when an exception escapes the handler", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new Error("private-sentinel-exception");
    const app = new Hono();
    app.use("*", requestLogger());
    app.onError((cause) => {
      throw cause;
    });
    app.get("/api/failure", () => {
      throw failure;
    });

    await expect(app.request("/api/failure")).rejects.toBe(failure);
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain("private-sentinel");
    expect(JSON.parse(error.mock.calls[0][0])).toMatchObject({
      message: "request completed",
      path: "/api/failure",
      status: 500,
    });
    expect(renderProductMetrics()).toContain('api_errors_total{method="GET",path="/api/failure",status="500"} 1');
  });
});
