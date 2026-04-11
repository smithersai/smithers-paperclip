import { afterEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { setupTestApp, type TestContext } from "./helpers.js";
import { resetRateLimitStateForTest } from "../src/api/middleware/rate-limit.js";

describe("Sensitive route rate limiting", () => {
  let ctx: TestContext | null = null;
  const originalAuthLimit = process.env.AUTH_RATE_LIMIT_MAX;
  const originalKeyLimit = process.env.KEY_RATE_LIMIT_MAX;

  afterEach(() => {
    resetRateLimitStateForTest();
    if (originalAuthLimit === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalAuthLimit;
    }
    if (originalKeyLimit === undefined) {
      delete process.env.KEY_RATE_LIMIT_MAX;
    } else {
      process.env.KEY_RATE_LIMIT_MAX = originalKeyLimit;
    }
    ctx?.cleanup();
    ctx = null;
  });

  it("throttles repeated auth attempts", async () => {
    process.env.AUTH_RATE_LIMIT_MAX = "2";
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "public",
    });

    const payload = {
      email: `missing-${randomBytes(4).toString("hex")}@example.com`,
      password: "wrong-password",
    };

    const first = await ctx.request.post("/api/auth/sign-in/email", { data: payload });
    const second = await ctx.request.post("/api/auth/sign-in/email", { data: payload });
    const third = await ctx.request.post("/api/auth/sign-in/email", { data: payload });

    expect(first.status).toBe(401);
    expect(second.status).toBe(401);
    expect(third.status).toBe(429);
    const body = await third.json();
    expect(body.error.code).toBe("RATE_LIMITED");
  });

  it("throttles board key creation endpoints", async () => {
    process.env.KEY_RATE_LIMIT_MAX = "1";
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "public",
    });

    const email = `ratelimit-${randomBytes(4).toString("hex")}@example.com`;
    const signUp = await ctx.request.post("/api/auth/sign-up/email", {
      data: {
        email,
        password: "correct horse battery staple",
        name: "Rate Limit User",
      },
    });
    expect(signUp.status).toBe(201);
    const session = await signUp.json();

    const first = await ctx.request.post("/api/auth/board-api-keys", {
      data: { name: "first" },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    const second = await ctx.request.post("/api/auth/board-api-keys", {
      data: { name: "second" },
      headers: { Authorization: `Bearer ${session.token}` },
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(429);
    const body = await second.json();
    expect(body.error.code).toBe("RATE_LIMITED");
  });
});
