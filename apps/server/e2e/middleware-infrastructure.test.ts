import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { setupTestApp, type TestContext } from "./helpers.js";
import { resetApiMetricsForTest } from "../src/observability/metrics.js";

type JsonRecord = Record<string, unknown>;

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

async function createSessionCookie(ctx: TestContext): Promise<string> {
  const email = `middleware-${randomBytes(6).toString("hex")}@example.com`;
  const password = "correct horse battery staple";

  const signUp = await ctx.request.post("/api/auth/sign-up/email", {
    data: {
      email,
      password,
      name: "Middleware User",
    },
  });
  expect(signUp.status).toBe(201);

  const signIn = await ctx.request.post("/api/auth/sign-in/email", {
    data: { email, password },
  });
  expect(signIn.status).toBe(200);

  const setCookie = signIn.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  return setCookie!.split(";")[0]!;
}

describe("Middleware & infrastructure e2e", () => {
  let ctx: TestContext | null = null;

  beforeEach(() => {
    resetApiMetricsForTest();
  });

  afterEach(() => {
    ctx?.cleanup();
    ctx = null;
    resetApiMetricsForTest();
    vi.restoreAllMocks();
  });

  it("GET /metrics returns Prometheus text output", async () => {
    ctx = await setupTestApp();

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
    ctx = await setupTestApp();

    const response = await ctx.request.post("/api/companies", {
      data: {},
    });
    expect(response.status).toBe(400);

    const body = await response.json();
    expect(body.error.code).toBe("VALIDATION");
    expect(String(body.error.message)).toContain("name");
  });

  it("private hostname guard rejects non-whitelisted hosts in authenticated private mode", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const host = `public-${randomBytes(4).toString("hex")}.example.com`;
    const response = await ctx.app.request(`http://${host}/api/health`);
    expect(response.status).toBe(403);

    const body = await response.json();
    expect(body.error.code).toBe("PRIVATE_HOST_REQUIRED");
    expect(body.error.remediation.host).toBe(host);
    expect(body.error.remediation.allowlist).toContain("localhost");
  });

  it("board mutation guard blocks session-cookie mutations when trusted-origin checks fail", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const cookie = await createSessionCookie(ctx);

    const denied = await ctx.request.post("/api/companies", {
      data: { name: "Origin Blocked Co" },
      headers: { Cookie: cookie },
    });
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe("UNTRUSTED_ORIGIN");

    const allowed = await ctx.request.post("/api/companies", {
      data: { name: "Origin Allowed Co" },
      headers: {
        Cookie: cookie,
        Origin: "http://localhost",
        Referer: "http://localhost/companies/new",
      },
    });
    expect(allowed.status).toBe(201);
  });

  it("request logging redacts sensitive payload/query values and never logs auth header secrets", async () => {
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "debug").mockImplementation(() => undefined);

    ctx = await setupTestApp();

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
