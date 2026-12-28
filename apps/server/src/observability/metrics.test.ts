import { afterEach, expect, it, vi } from "vitest";
import { log } from "./logger.js";
import { createMetricsRenderer, incrementApiRequests, resetApiMetricsForTest } from "./metrics.js";

afterEach(() => {
  resetApiMetricsForTest();
  vi.restoreAllMocks();
});

it("retains product samples if the optional module is absent", () => {
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  incrementApiRequests({ path: "/api/health" });
  const scrape = createMetricsRenderer();
  for (let n = 0; n < 2; n++) {
    const body = scrape();
    expect(body).toContain("paperclip_smithers_metrics_available 0\n");
    expect(body).toContain('api_requests_total{path="/api/health"} 1\n');
  }
  expect(warn.mock.calls).toEqual([["Smithers metrics unavailable", { stage: "load" }]]);
});

it("reports renderer failure and recovery exactly once per transition without exposing the cause", () => {
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  const info = vi.spyOn(log, "info").mockImplementation(() => {});
  const render = vi.fn(() => "smithers_runs_total 1\n");
  const scrape = createMetricsRenderer(render);
  expect(scrape()).toContain("paperclip_smithers_metrics_available 1\n");
  render.mockImplementationOnce(() => { throw new Error("private-sentinel"); });
  const unavailable = scrape();
  expect(unavailable).toContain("paperclip_smithers_metrics_available 0\n");
  expect(unavailable).toContain("api_requests_total 0\n");
  expect(unavailable).not.toContain("smithers_runs_total");
  render.mockReturnValueOnce("  \n");
  expect(scrape()).toContain("paperclip_smithers_metrics_available 0\n");
  expect(scrape()).toContain("smithers_runs_total 1\n");
  expect(scrape()).toContain("paperclip_smithers_metrics_available 1\n");
  expect(warn.mock.calls).toEqual([["Smithers metrics unavailable", { stage: "render" }]]);
  expect(info.mock.calls).toEqual([["Smithers metrics recovered"]]);
  expect(unavailable).not.toContain("private-sentinel");
});
