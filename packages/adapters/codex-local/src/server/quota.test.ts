import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCodexQuota, fetchWithTimeout, mapCodexRpcQuota } from "./quota.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("quota window labels", () => {
  it("labels RPC windows by reported duration", () => {
    const { windows } = mapCodexRpcQuota({
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 10, windowDurationMins: 10080 },
        secondary: { usedPercent: 20, windowDurationMins: 43200 },
      },
    });

    expect(windows.map((window) => window.label)).toEqual(["Weekly limit", "30d limit"]);
  });

  it("keeps the default RPC labels when no duration is reported", () => {
    const { windows } = mapCodexRpcQuota({
      rateLimits: { limitId: "codex", primary: { usedPercent: 10 }, secondary: { usedPercent: 20 } },
    });

    expect(windows.map((window) => window.label)).toEqual(["5h limit", "Weekly limit"]);
  });

  it("labels WHAM windows by reported duration", async () => {
    const body = {
      rate_limit: {
        primary_window: { used_percent: 10, limit_window_seconds: 604800 },
        secondary_window: { used_percent: 20, limit_window_seconds: 86400 },
      },
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body))));

    const windows = await fetchCodexQuota("token", null);

    expect(windows.map((window) => window.label)).toEqual(["Weekly limit", "24h limit"]);
  });
});

describe("fetchWithTimeout", () => {
  it("aborts a response body that stalls after headers arrive", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
          },
        });
        return new Response(body);
      }),
    );

    const response = await fetchWithTimeout("https://example.invalid", {}, 20);

    await expect(response.text()).rejects.toThrow("aborted");
  });
});
