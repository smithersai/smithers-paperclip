import { expect, it, vi } from "vitest";
import { closeDatabase, getSqlite } from "../src/domain/db/client.js";
import { attachGatewayLiveEventBridge, publishSmithersProgress } from "../src/events/compatibility-translator.js";
import { closeLiveEventsSocket, openLiveEventsSocket, publishRunEvent, subscribeLiveEvents } from "../src/events/live-events.js";
import * as runService from "../src/workflows/run-service.js";
import { log } from "../src/observability/logger.js";
import { renderProductMetrics, resetApiMetricsForTest } from "../src/observability/metrics.js";
import { setupTestApp } from "./helpers.js";

it("separates absent heartbeat rows from lookup errors without losing gateway events", async () => {
  const ctx = await setupTestApp();
  resetApiMetricsForTest();
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  try {
    const event = { type: "TokenUsageReported", runId: "private-sentinel" };
    publishSmithersProgress(event);
    expect(renderProductMetrics()).toContain('paperclip_event_bridge_failures_total{stage="lookup"} 0');
    expect(warn).not.toHaveBeenCalled();
    const original = vi.fn();
    const gateway = { handleSmithersEvent: original };
    attachGatewayLiveEventBridge(gateway);
    attachGatewayLiveEventBridge(gateway);
    closeDatabase();
    gateway.handleSmithersEvent(event);
    gateway.handleSmithersEvent(event);
    expect(original).toHaveBeenCalledTimes(2);
    const metrics = renderProductMetrics();
    expect(metrics).toContain('paperclip_event_bridge_failures_total{stage="lookup"} 2');
    expect(metrics).not.toContain("private-sentinel");
    expect(warn.mock.calls).toEqual([["Smithers event bridge failure", { stage: "lookup" }]]);
    attachGatewayLiveEventBridge({});
    expect(renderProductMetrics()).toContain('paperclip_event_bridge_failures_total{stage="attach"} 1');
  } finally {
    warn.mockRestore();
    resetApiMetricsForTest();
    ctx.cleanup();
  }
});

it("distinguishes dropped and failed sends from backpressure and preserves subsequent subscribers", () => {
  resetApiMetricsForTest();
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  const companyId = "private-sentinel";
  const subscriber = vi.fn();
  const stopThrowing = subscribeLiveEvents(companyId, () => { throw new Error(companyId); });
  const stopCounting = subscribeLiveEvents(companyId, subscriber);
  const send = vi.fn().mockReturnValueOnce(-1).mockReturnValueOnce(0)
    .mockImplementationOnce(() => { throw new Error(companyId); }).mockReturnValue(32);
  const socket = { data: { companyId }, send } as unknown as Parameters<typeof openLiveEventsSocket>[0];
  openLiveEventsSocket(socket);
  try {
    publishRunEvent(companyId, {});
    expect(renderProductMetrics()).toContain('paperclip_event_bridge_failures_total{stage="send"} 0');
    for (let i = 0; i < 3; i++) publishRunEvent(companyId, {});
    expect(subscriber).toHaveBeenCalledTimes(4);
    expect(send).toHaveBeenCalledTimes(4);
    expect(renderProductMetrics()).toContain('paperclip_event_bridge_failures_total{stage="send"} 2');
    expect(renderProductMetrics()).toContain('paperclip_event_bridge_failures_total{stage="subscriber"} 4');
    expect(warn.mock.calls).toEqual([
      ["Smithers event bridge failure", { stage: "subscriber" }],
      ["Smithers event bridge failure", { stage: "send" }],
    ]);
  } finally {
    closeLiveEventsSocket(socket);
    stopThrowing();
    stopCounting();
    warn.mockRestore();
    resetApiMetricsForTest();
  }
});

it("counts projection and sequence errors and keeps failed cancellation diagnostics private", async () => {
  const ctx = await setupTestApp();
  const warn = vi.spyOn(log, "warn").mockImplementation(() => {});
  const cancel = vi.spyOn(runService, "cancelWorkflowRun").mockRejectedValue(new Error("private-sentinel"));
  resetApiMetricsForTest();
  try {
    const company = await ctx.request.post("/api/companies", { data: { name: "Bridge Test" } });
    const companyId = (await company.json()).id;
    const agent = await ctx.request.post(`/api/companies/${companyId}/agents`, { data: { name: "Agent", role: "engineer" } });
    const agentId = (await agent.json()).id;
    const runId = crypto.randomUUID();
    const db = getSqlite();
    db.prepare(`INSERT INTO heartbeat_runs
      (id, company_id, agent_id, source, trigger_detail, reason, status, started_at, created_at, updated_at)
      VALUES (?, ?, ?, 'on_demand', 'manual', 'test', 'running', unixepoch(), unixepoch(), unixepoch())`)
      .run(runId, companyId, agentId);
    db.exec("ALTER TABLE heartbeat_run_events RENAME TO events_offline");
    publishSmithersProgress({ type: "RunStarted", runId });
    db.exec("ALTER TABLE events_offline RENAME TO heartbeat_run_events");
    for (const stage of ["sequence", "projection"]) {
      expect(renderProductMetrics()).toContain(`paperclip_event_bridge_failures_total{stage="${stage}"} 1`);
    }
    const events: unknown[] = [];
    const stop = subscribeLiveEvents(companyId, (event) => events.push(event.data));
    const response = await ctx.request.post(`/api/heartbeat-runs/${runId}/cancel`, { data: {} }).finally(stop);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.status).toBe("cancelled");
    expect(cancel).toHaveBeenCalledOnce();
    expect(events).toContainEqual(expect.objectContaining({
      gatewayWarning: expect.stringContaining("could not be confirmed"),
    }));
    expect(JSON.stringify([result, events, warn.mock.calls])).not.toContain("private-sentinel");
    expect(JSON.stringify(warn.mock.calls)).not.toContain(runId);
  } finally {
    cancel.mockRestore();
    warn.mockRestore();
    resetApiMetricsForTest();
    ctx.cleanup();
  }
});

it("keeps the heartbeat outcome when its enclosing workflow reports a different status", async () => {
  const ctx = await setupTestApp();
  try {
    const company = await ctx.request.post("/api/companies", { data: { name: "Terminal outcomes" } });
    const companyId = (await company.json()).id;
    const agent = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Fixture", role: "engineer" },
    });
    const agentId = (await agent.json()).id;
    const db = getSqlite();
    const insert = db.prepare(`INSERT INTO heartbeat_runs
      (id, company_id, agent_id, source, trigger_detail, reason, status, error, result_json, finished_at, created_at, updated_at)
      VALUES (?, ?, ?, 'on_demand', 'manual', 'test', ?, ?, ?, ?, 1, 1)`);
    const read = db.prepare("SELECT status, error, result_json, finished_at FROM heartbeat_runs WHERE id = ?");

    for (const status of ["failed", "cancelled", "timed_out", "succeeded"]) {
      const runId = crypto.randomUUID();
      insert.run(runId, companyId, agentId, status, status === "failed" ? "Agent is paused" : null, '{"costCents":0}', 2);
      const before = read.get(runId);
      const statuses: unknown[] = [];
      const stop = subscribeLiveEvents(companyId, (event) => {
        if (event.type === "heartbeat.run.status" && event.data.runId === runId) statuses.push(event.data.status);
      });
      try {
        const success = status === "succeeded";
        publishSmithersProgress({ type: "RunStarted", runId });
        publishSmithersProgress({ type: "RunStatusChanged", runId, status: success ? "failed" : "finished" });
        publishSmithersProgress({ type: success ? "RunFailed" : "RunFinished", runId });
        if (status !== "cancelled") publishSmithersProgress({ type: "RunCancelled", runId });
      } finally {
        stop();
      }
      expect(read.get(runId)).toEqual(before);
      expect([...new Set(statuses)]).toEqual([status]);
      expect(db.prepare("SELECT seq FROM heartbeat_run_events WHERE run_id = ?").all(runId)).toEqual([]);
    }

    // A matching completion still carries its payload after the status event.
    const runId = crypto.randomUUID();
    insert.run(runId, companyId, agentId, "running", null, null, null);
    publishSmithersProgress({ type: "RunStatusChanged", runId, status: "finished" });
    publishSmithersProgress({ type: "RunFinished", runId, result: { count: 3 } });
    expect(JSON.parse(read.get(runId).result_json)).toMatchObject({ status: "succeeded", payload: { count: 3 } });
  } finally {
    ctx.cleanup();
  }
});
