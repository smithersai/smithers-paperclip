import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import type { ServerConfig } from "../src/config.js";
import { metricsRoutes } from "../src/api/compatibility-routes/metrics.js";
import type { Actor } from "../src/api/middleware/auth.js";
import { privateHostnameGuard, trustedOriginBoardMutationGuard } from "../src/api/middleware/request-guards.js";
import { requestLogger } from "../src/api/middleware/request-logger.js";
import { resetApiMetricsForTest } from "../src/observability/metrics.js";

type JsonRecord = Record<string, unknown>;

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

function parseJsonRecord(value: unknown): JsonRecord | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object") {
      return parsed as JsonRecord;
    }
  } catch {
    return null;
  }
  return null;
}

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

    const host = `public-${randomBytes(4).toString("hex")}.example.com`;
    const response = await ctx.app.request(`http://${host}/api/health`);
    expect(response.status).toBe(403);

    const body = await response.json();
    expect(body.error.code).toBe("PRIVATE_HOST_REQUIRED");
    expect(body.error.remediation.host).toBe(host);
    expect(body.error.remediation.allowlist).toContain("localhost");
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

  it("request logging redacts sensitive payload/query values and never logs auth header secrets", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "debug").mockImplementation(() => undefined);

    const ctx = setupMiddlewareTestApp();
    const authToken = randomBytes(16).toString("hex");
    const apiKeySecret = randomBytes(8).toString("hex");
    const querySecret = randomBytes(10).toString("hex");
    const bodySecret = randomBytes(10).toString("hex");

    const response = await ctx.request.post(`/api/companies?apiToken=${querySecret}`, {
      data: {
        name: "Log Redaction Co",
        password: bodySecret,
        nested: { secretKey: bodySecret },
      },
      headers: {
        Authorization: `Bearer ${authToken}`,
        "X-Api-Key": apiKeySecret,
      },
    });
    expect(response.status).toBe(201);

    const requestLog = infoSpy.mock.calls
      .map(([line]) => parseJsonRecord(line))
      .find((record) => (
        record?.message === "request completed"
        && record.path === "/api/companies"
        && record.method === "POST"
      ));

    expect(requestLog).toBeTruthy();
    const query = (requestLog?.query ?? {}) as JsonRecord;
    expect(query.apiToken).toBe("[REDACTED]");
    const body = (requestLog?.body ?? {}) as JsonRecord;
    expect(body.password).toBe("[REDACTED]");
    expect(((body.nested as JsonRecord | undefined)?.secretKey)).toBe("[REDACTED]");
    expect(requestLog?.authorization).toBeUndefined();
    expect(requestLog?.headers).toBeUndefined();

    const output = [
      ...infoSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
    ]
      .map(([line]) => String(line ?? ""))
      .join("\n");

    expect(output).not.toContain(authToken);
    expect(output).not.toContain(apiKeySecret);
    expect(output).not.toContain(querySecret);
    expect(output).not.toContain(bodySecret);
  });
});
