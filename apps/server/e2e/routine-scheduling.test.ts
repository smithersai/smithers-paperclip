import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { createHmac, randomUUID } from "node:crypto";

describe("Routine scheduling and webhooks", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  async function gatewayRpc(method: string, params: Record<string, unknown>) {
    const gatewayPort = Number.parseInt(process.env.SMITHERS_GATEWAY_PORT ?? String(ctx.config.port + 1), 10);
    const res = await fetch(`http://127.0.0.1:${gatewayPort}/rpc`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.SMITHERS_GATEWAY_TOKEN ?? "internal"}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        id: randomUUID(),
        method,
        params,
      }),
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.ok).toBe(true);
    return body.payload;
  }

  async function restartGateway() {
    await ctx.gateway?.close();

    const { createWorkflowGateway } = await import("../src/workflows/gateway.js");
    const { attachGatewayLiveEventBridge } = await import("../src/events/compatibility-translator.js");

    const gateway = createWorkflowGateway();
    attachGatewayLiveEventBridge(gateway);
    const gatewayPort = Number.parseInt(process.env.SMITHERS_GATEWAY_PORT ?? String(ctx.config.port + 1), 10);
    await gateway.listen({ port: gatewayPort });
    ctx.gateway = gateway;
  }

  let companyId: string;
  let agentId: string;
  let scheduleTriggerId: string;

  it("setup: create company + agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Routine Scheduling Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Routine Runner", runtimeType: "claude_local" },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("registers schedule triggers with Gateway cron", async () => {
    const routineRes = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Scheduled {{service}}",
        description: "Owner {{owner}}",
        assigneeId: agentId,
        concurrencyPolicy: "always_enqueue",
        variables: [
          { name: "service", default: "fallback" },
          { name: "owner", default: "ops" },
        ],
      },
    });
    expect(routineRes.status).toBe(201);
    const routine = await routineRes.json();

    const triggerRes = await ctx.request.post(`/api/companies/${companyId}/routines/${routine.id}/triggers`, {
      data: {
        type: "schedule",
        cronExpression: "*/5 * * * *",
        timezone: "UTC",
      },
    });
    expect(triggerRes.status).toBe(201);
    const trigger = await triggerRes.json();
    expect(trigger.nextRunAt).toBeTruthy();
    scheduleTriggerId = trigger.id;

    const crons = await gatewayRpc("cron.list", {});
    expect(crons.some((cron: any) => cron.cronId === `gateway:routine.${trigger.id}` && cron.pattern === "*/5 * * * *")).toBe(true);
  });

  it("re-registers active schedule triggers on gateway startup", async () => {
    await restartGateway();

    const crons = await gatewayRpc("cron.list", {});
    expect(
      crons.some((cron: any) => cron.cronId === `gateway:routine.${scheduleTriggerId}` && cron.pattern === "*/5 * * * *"),
    ).toBe(true);
  });

  it("manual run creates an interpolated linked issue", async () => {
    const routineRes = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Deploy {{service}}",
        description: "Ship {{service}} for {{owner}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    const routine = await routineRes.json();

    const runRes = await ctx.request.post(`/api/companies/${companyId}/routines/${routine.id}/run`, {
      data: { payload: { service: "billing", owner: "platform" } },
    });
    expect(runRes.status).toBe(201);
    const run = await runRes.json();
    expect(run.linkedIssueId).toBeTruthy();

    const runsRes = await ctx.request.get(`/api/companies/${companyId}/routines/${routine.id}/runs`);
    expect(runsRes.ok).toBeTruthy();
    const runs = await runsRes.json();
    const found = runs.find((item: any) => item.id === run.id);
    expect(found.linkedIssue.title).toBe("Deploy billing");
    expect(found.linkedIssue.id).toBe(run.linkedIssueId);
  });

  it("webhook HMAC signatures gate firing", async () => {
    const secret = "routine-webhook-secret";
    const routineRes = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Webhook {{event}}",
        description: "Webhook for {{event}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    const routine = await routineRes.json();

    const triggerRes = await ctx.request.post(`/api/companies/${companyId}/routines/${routine.id}/triggers`, {
      data: {
        type: "webhook",
        signingMode: "hmac_sha256",
        signingSecret: secret,
      },
    });
    expect(triggerRes.status).toBe(201);
    const trigger = await triggerRes.json();

    const rawPayload = JSON.stringify({ event: "release" });
    const validSignature = "sha256=" + createHmac("sha256", secret).update(rawPayload).digest("hex");

    const invalidRes = await ctx.request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature-256": "sha256=bad",
      },
      data: rawPayload,
    });
    expect(invalidRes.status).toBe(403);

    const validRes = await ctx.request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature-256": validSignature,
      },
      data: rawPayload,
    });
    expect(validRes.status).toBe(201);
    const run = await validRes.json();
    expect(run.source).toBe("webhook");
    expect(run.linkedIssueId).toBeTruthy();
  });

  it("concurrency policies coalesce or skip active routine issues", async () => {
    const coalesceRoutineRes = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Coalesce {{n}}",
        concurrencyPolicy: "coalesce_if_active",
      },
    });
    const coalesceRoutine = await coalesceRoutineRes.json();

    const firstCoalesce = await ctx.request.post(`/api/companies/${companyId}/routines/${coalesceRoutine.id}/run`, {
      data: { payload: { n: "one" } },
    });
    const firstRun = await firstCoalesce.json();

    const secondCoalesce = await ctx.request.post(`/api/companies/${companyId}/routines/${coalesceRoutine.id}/run`, {
      data: { payload: { n: "two" } },
    });
    const coalescedRun = await secondCoalesce.json();
    expect(coalescedRun.status).toBe("coalesced");
    expect(coalescedRun.linkedIssueId).toBe(firstRun.linkedIssueId);

    const skipRoutineRes = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Skip {{n}}",
        concurrencyPolicy: "skip_if_active",
      },
    });
    const skipRoutine = await skipRoutineRes.json();

    await ctx.request.post(`/api/companies/${companyId}/routines/${skipRoutine.id}/run`, {
      data: { payload: { n: "one" } },
    });
    const skippedRes = await ctx.request.post(`/api/companies/${companyId}/routines/${skipRoutine.id}/run`, {
      data: { payload: { n: "two" } },
    });
    const skippedRun = await skippedRes.json();
    expect(skippedRun.status).toBe("skipped");
    expect(skippedRun.failureReason).toBe("active_issue_exists");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
