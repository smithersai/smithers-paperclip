import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Routine UI compatibility bindings", () => {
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

  let companyId: string;
  let routineId: string;
  let scheduleTriggerId: string;
  let webhookTriggerId: string;

  it("setup: create company and routine", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Routine UI Binding Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const routineRes = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "UI routine {{name}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    expect(routineRes.status).toBe(201);
    routineId = (await routineRes.json()).id;
  });

  it("top-level create trigger returns secret material for signed webhook", async () => {
    const res = await ctx.request.post(`/api/routines/${routineId}/triggers`, {
      data: {
        kind: "webhook",
        signingMode: "bearer",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();

    expect(body.trigger.kind).toBe("webhook");
    expect(body.trigger.signingSecret).toBeUndefined();
    expect(body.secretMaterial.webhookUrl).toContain("/api/webhooks/routines/");
    expect(body.secretMaterial.webhookSecret).toBeTruthy();

    webhookTriggerId = body.trigger.id;
  });

  it("top-level run route dispatches and links an issue", async () => {
    const res = await ctx.request.post(`/api/routines/${routineId}/run`, {
      data: {
        source: "api",
        payload: { name: "deploy" },
      },
    });
    expect(res.status).toBe(201);
    const run = await res.json();

    expect(run.source).toBe("api");
    expect(run.linkedIssueId).toBeTruthy();

    const runsRes = await ctx.request.get(`/api/routines/${routineId}/runs`);
    expect(runsRes.ok).toBeTruthy();
    const runs = await runsRes.json();
    const found = runs.find((item: any) => item.id === run.id);
    expect(found.linkedIssue.id).toBe(run.linkedIssueId);
    expect(found.linkedIssue.title).toBe("UI routine deploy");
  });

  it("top-level schedule trigger changes reconcile gateway cron", async () => {
    const createRes = await ctx.request.post(`/api/routines/${routineId}/triggers`, {
      data: {
        kind: "schedule",
        cronExpression: "*/10 * * * *",
        timezone: "UTC",
      },
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    scheduleTriggerId = created.trigger.id;

    const before = await gatewayRpc("cron.list", {});
    expect(before.some((cron: any) => cron.cronId === `gateway:routine.${scheduleTriggerId}`)).toBe(true);

    const patchRes = await ctx.request.patch(`/api/routine-triggers/${scheduleTriggerId}`, {
      data: { enabled: false },
    });
    expect(patchRes.ok).toBeTruthy();

    const after = await gatewayRpc("cron.list", {});
    expect(after.some((cron: any) => cron.cronId === `gateway:routine.${scheduleTriggerId}`)).toBe(false);
  });

  it("top-level rotate-secret returns one-time secret material", async () => {
    const res = await ctx.request.post(`/api/routine-triggers/${webhookTriggerId}/rotate-secret`, {
      data: {},
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();

    expect(body.trigger.id).toBe(webhookTriggerId);
    expect(body.trigger.signingSecret).toBeUndefined();
    expect(body.secretMaterial.webhookSecret).toBeTruthy();
    expect(body.secretMaterial.webhookUrl).toContain("/api/webhooks/routines/");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
