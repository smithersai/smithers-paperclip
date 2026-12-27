import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { getSqlite } from "../src/domain/db/client.js";
import { startWorkflowRun, WorkflowRunServiceError } from "../src/workflows/run-service.js";

type HeartbeatRun = {
  id: string;
  companyId: string;
  agentId: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
};

describe("Workflow Foundation", () => {
  let ctx: TestContext;
  let companyId: string;
  let fastAgentId: string;
  let slowAgentId: string;

  beforeAll(async () => {
    ctx = await setupTestApp();

    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Workflow Foundation Co", description: "workflow foundation tests" },
    });
    expect(companyRes.status).toBe(201);
    const company = await companyRes.json() as any;
    companyId = company.id;

    const fastAgentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Foundation Fast Agent",
        role: "engineer",
        runtimeType: "test_mock",
        runtimeConfig: {
          output: "fast heartbeat output",
          inputTokens: 8,
          outputTokens: 4,
          costCents: 1,
        },
      },
    });
    expect(fastAgentRes.status).toBe(201);
    fastAgentId = (await fastAgentRes.json() as any).id;

    const slowAgentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Foundation Slow Agent",
        role: "engineer",
        runtimeType: "test_mock",
        runtimeConfig: {
          output: "slow heartbeat output",
          delayMs: 4000,
          inputTokens: 3,
          outputTokens: 2,
          costCents: 0,
        },
      },
    });
    expect(slowAgentRes.status).toBe(201);
    slowAgentId = (await slowAgentRes.json() as any).id;
  });

  afterAll(() => {
    ctx.cleanup();
  });

  it("manual wakeup launches heartbeat run and reaches succeeded", async () => {
    const wakeupRes = await ctx.request.post(
      `/api/agents/${fastAgentId}/wakeup?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          source: "on_demand",
          triggerDetail: "manual",
          reason: "workflow foundation wakeup",
        },
      },
    );
    expect(wakeupRes.status).toBe(201);
    const wakeupRun = await wakeupRes.json() as HeartbeatRun;
    expect(typeof wakeupRun.id).toBe("string");
    expect(wakeupRun.status).toBe("queued");

    const finalRun = await waitForRunTerminal(ctx, wakeupRun.id, 12_000);
    expect(finalRun.status).toBe("succeeded");
    expect(finalRun.startedAt).toBeTruthy();
    expect(finalRun.finishedAt).toBeTruthy();
  });

  it("wakeup idempotency key reuses the same heartbeat run", async () => {
    const idempotencyKey = `idem-${Date.now()}`;

    const first = await ctx.request.post(
      `/api/agents/${fastAgentId}/wakeup?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          source: "on_demand",
          triggerDetail: "manual",
          reason: "idempotency first",
          idempotencyKey,
        },
      },
    );
    expect(first.status).toBe(201);
    const firstRun = await first.json() as HeartbeatRun;

    const second = await ctx.request.post(
      `/api/agents/${fastAgentId}/wakeup?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          source: "on_demand",
          triggerDetail: "manual",
          reason: "idempotency second",
          idempotencyKey,
        },
      },
    );
    expect(second.status).toBe(201);
    const secondRun = await second.json() as HeartbeatRun;

    expect(secondRun.id).toBe(firstRun.id);
  });

  it("re-invoking an existing run id does not duplicate task side effects", async () => {
    const invokeRes = await ctx.request.post(
      `/api/agents/${fastAgentId}/heartbeat/invoke?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          source: "on_demand",
          triggerDetail: "manual",
          reason: "resume guard test",
        },
      },
    );
    expect(invokeRes.status).toBe(201);
    const run = await invokeRes.json() as HeartbeatRun;

    const finalRun = await waitForRunTerminal(ctx, run.id, 12_000);
    expect(finalRun.status).toBe("succeeded");

    const db = getSqlite();
    const before = db
      .prepare("SELECT COUNT(*) AS count FROM cost_events WHERE heartbeat_run_id = ?")
      .get(run.id) as { count: number };
    expect(before.count).toBe(1);

    try {
      await startWorkflowRun(ctx.config, {
        workflow: "agent.heartbeat",
        runId: run.id,
        auth: { actorType: "system", actorId: "resume-test", companyIds: [companyId] },
        input: {
          companyId,
          agentId: fastAgentId,
          issueId: null,
          source: "on_demand",
          triggerDetail: "manual",
          reason: "resume guard duplicate invoke",
          wakeupRequestId: null,
        },
      });
    } catch (error) {
      expect(error).toBeInstanceOf(WorkflowRunServiceError);
      const code = (error as WorkflowRunServiceError).code;
      if (code === "CONFLICT") {
        expect((error as WorkflowRunServiceError).message).toBe(`Run ${run.id} is already active`);
      } else {
        expect(["RUN_EXISTS", "RUN_ACTIVE", "RUN_NOT_ACTIVE", "HTTP_409"]).toContain(code);
      }
    }

    const after = db
      .prepare("SELECT COUNT(*) AS count FROM cost_events WHERE heartbeat_run_id = ?")
      .get(run.id) as { count: number };
    expect(after.count).toBe(before.count);
  });

  it("run transcript compatibility APIs return persisted events and log chunks", async () => {
    const invokeRes = await ctx.request.post(
      `/api/agents/${fastAgentId}/heartbeat/invoke?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          source: "on_demand",
          triggerDetail: "manual",
          reason: "transcript smoke",
        },
      },
    );
    expect(invokeRes.status).toBe(201);
    const run = await invokeRes.json() as HeartbeatRun;

    const finalRun = await waitForRunTerminal(ctx, run.id, 12_000);
    expect(finalRun.status).toBe("succeeded");

    const eventsRes = await ctx.request.get(`/api/heartbeat-runs/${run.id}/events?afterSeq=0&limit=100`);
    expect(eventsRes.status).toBe(200);
    const events = await eventsRes.json() as any[];
    expect(events.length).toBeGreaterThan(0);

    const logRes = await ctx.request.get(`/api/heartbeat-runs/${run.id}/log?offset=0&limitBytes=200000`);
    expect(logRes.status).toBe(200);
    const log = await logRes.json() as { content: string };
    expect(typeof log.content).toBe("string");
    const lines = log.content
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    expect(lines.length).toBeGreaterThan(0);
    const parsed = JSON.parse(lines[0]!);
    expect(typeof parsed.chunk).toBe("string");
    expect(["stdout", "stderr", "system"]).toContain(parsed.stream);
  });

  it("run cancellation updates run state to cancelled", async () => {
    const invokeRes = await ctx.request.post(
      `/api/agents/${slowAgentId}/heartbeat/invoke?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          source: "on_demand",
          triggerDetail: "manual",
          reason: "cancellation test",
        },
      },
    );
    expect(invokeRes.status).toBe(201);
    const run = await invokeRes.json() as HeartbeatRun;

    await waitForRunState(ctx, run.id, (status) => status === "running" || status === "succeeded", 6_000);

    const cancelRes = await ctx.request.post(`/api/heartbeat-runs/${run.id}/cancel`, { data: {} });
    expect(cancelRes.status).toBe(200);
    const cancelled = await cancelRes.json() as HeartbeatRun;
    expect(cancelled.status).toBe("cancelled");

    const finalRun = await waitForRunState(ctx, run.id, (status) => status === "cancelled", 6_000);
    expect(finalRun.status).toBe("cancelled");
  });
});

async function waitForRunTerminal(ctx: TestContext, runId: string, timeoutMs = 10_000): Promise<HeartbeatRun> {
  return waitForRunState(ctx, runId, (status) => {
    return status === "succeeded" || status === "failed" || status === "cancelled" || status === "timed_out";
  }, timeoutMs);
}

async function waitForRunState(
  ctx: TestContext,
  runId: string,
  isDone: (status: string) => boolean,
  timeoutMs = 8_000,
): Promise<HeartbeatRun> {
  const startedAt = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const res = await ctx.request.get(`/api/heartbeat-runs/${runId}`);
    expect(res.status).toBe(200);
    const run = await res.json() as HeartbeatRun;
    if (isDone(run.status)) return run;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for run ${runId}. Last status=${run.status}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
