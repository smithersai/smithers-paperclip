/**
 * Realtime live events tests.
 *
 * These tests require a browser (EventSource + page.evaluate) and cannot run
 * in a pure API/vitest context. They remain in the Playwright browser e2e suite.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Realtime live events", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  it.skip("SSE fallback receives issue activity (requires browser EventSource)", () => {});
  it.skip("company scoped subscriptions do not leak events (requires browser EventSource)", () => {});
  it.skip("agent status changes are delivered live (requires browser EventSource)", () => {});
  it.skip("heartbeat run queued and status events are delivered live (requires browser EventSource)", () => {});
});
