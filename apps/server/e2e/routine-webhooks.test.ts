import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { createHmac } from "node:crypto";

describe("Routine Webhooks", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;
  let hmacRoutineId: string;
  let hmacTriggerId: string;
  let hmacPublicId: string;
  let hmacRunId: string;
  let bearerRoutineId: string;
  let bearerPublicId: string;
  let githubRoutineId: string;
  let githubPublicId: string;
  let noneRoutineId: string;
  let noneTriggerId: string;
  let nonePublicId: string;

  const hmacSecret = "routine-webhook-hmac-secret";
  const bearerSecret = "routine-webhook-bearer-secret";
  const githubSecret = "routine-webhook-github-secret";

  function hmac(rawPayload: string) {
    return "sha256=" + createHmac("sha256", hmacSecret).update(rawPayload).digest("hex");
  }

  it("setup: create company and agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Routine Webhook Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Webhook Runner", runtimeType: "claude_local" },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("create routine for HMAC webhook trigger", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Webhook {{event}}",
        description: "Handle {{event}} from {{source}}",
        assigneeId: agentId,
        concurrencyPolicy: "always_enqueue",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.status).toBe("active");
    hmacRoutineId = body.id;
  });

  it("add HMAC webhook trigger", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/routines/${hmacRoutineId}/triggers`, {
      data: {
        type: "webhook",
        signingMode: "hmac_sha256",
        signingSecret: hmacSecret,
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.type).toBe("webhook");
    expect(body.signingMode).toBe("hmac_sha256");
    expect(body.publicTriggerId).toBeTruthy();
    expect(body.signingSecret).toBeUndefined();
    hmacTriggerId = body.id;
    hmacPublicId = body.publicTriggerId;
  });

  it("routine detail includes redacted HMAC trigger", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/routines/${hmacRoutineId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const trigger = body.triggers.find((item: any) => item.id === hmacTriggerId);
    expect(trigger.publicTriggerId).toBe(hmacPublicId);
    expect(trigger.signingMode).toBe("hmac_sha256");
    expect(trigger.signingSecret).toBeUndefined();
  });

  it("invalid HMAC signature is rejected", async () => {
    const rawPayload = JSON.stringify({ event: "release", source: "invalid" });
    const res = await ctx.request.post(`/api/webhooks/routines/${hmacPublicId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature-256": "sha256=not-valid",
      },
      data: rawPayload,
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_SIGNATURE");
  });

  it("missing HMAC signature is rejected", async () => {
    const res = await ctx.request.post(`/api/webhooks/routines/${hmacPublicId}`, {
      headers: { "Content-Type": "application/json" },
      data: JSON.stringify({ event: "release", source: "missing" }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_SIGNATURE");
  });

  it("valid HMAC signature fires webhook", async () => {
    const rawPayload = JSON.stringify({ event: "release", source: "hmac" });
    const res = await ctx.request.post(`/api/webhooks/routines/${hmacPublicId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature-256": hmac(rawPayload),
      },
      data: rawPayload,
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.routineId).toBe(hmacRoutineId);
    expect(body.triggerId).toBe(hmacTriggerId);
    expect(body.source).toBe("webhook");
    expect(body.linkedIssueId).toBeTruthy();
    hmacRunId = body.id;
  });

  it("webhook run stores payload", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/routines/${hmacRoutineId}/runs`);
    const body = await res.json();
    const run = body.find((item: any) => item.id === hmacRunId);
    expect(run.triggerPayload.event).toBe("release");
    expect(run.triggerPayload.source).toBe("hmac");
  });

  it("webhook run creates linked issue with interpolated title", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/routines/${hmacRoutineId}/runs`);
    const body = await res.json();
    const run = body.find((item: any) => item.id === hmacRunId);
    expect(run.linkedIssue.id).toBe(run.linkedIssueId);
    expect(run.linkedIssue.title).toBe("Webhook release");
  });

  it("webhook updates routine lastTriggeredAt", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/routines/${hmacRoutineId}`);
    const body = await res.json();
    expect(body.lastTriggeredAt).toBeTruthy();
  });

  it("idempotency key returns existing webhook run", async () => {
    const routineRes = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Idempotent {{event}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    const routine = await routineRes.json();
    const triggerRes = await ctx.request.post(`/api/companies/${companyId}/routines/${routine.id}/triggers`, {
      data: {
        type: "webhook",
        signingMode: "hmac_sha256",
        signingSecret: hmacSecret,
      },
    });
    const trigger = await triggerRes.json();
    const rawPayload = JSON.stringify({ event: "deploy" });
    const headers = {
      "Content-Type": "application/json",
      "Idempotency-Key": "routine-webhook-idempotency",
      "X-Signature-256": hmac(rawPayload),
    };
    const first = await ctx.request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      headers,
      data: rawPayload,
    });
    const second = await ctx.request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      headers,
      data: rawPayload,
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect((await second.json()).id).toBe((await first.json()).id);
  });

  it("create routine for bearer webhook trigger", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Bearer {{event}}",
        description: "Bearer webhook",
        concurrencyPolicy: "always_enqueue",
      },
    });
    expect(res.status).toBe(201);
    bearerRoutineId = (await res.json()).id;
  });

  it("add bearer webhook trigger", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/routines/${bearerRoutineId}/triggers`, {
      data: {
        type: "webhook",
        signingMode: "bearer",
        signingSecret: bearerSecret,
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.signingMode).toBe("bearer");
    expect(body.signingSecret).toBeUndefined();
    bearerPublicId = body.publicTriggerId;
  });

  it("missing bearer token is rejected", async () => {
    const res = await ctx.request.post(`/api/webhooks/routines/${bearerPublicId}`, {
      data: { event: "deploy" },
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_SIGNATURE");
  });

  it("invalid bearer token is rejected", async () => {
    const res = await ctx.request.post(`/api/webhooks/routines/${bearerPublicId}`, {
      headers: { Authorization: "Bearer wrong-token" },
      data: { event: "deploy" },
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_SIGNATURE");
  });

  it("valid bearer token fires webhook", async () => {
    const res = await ctx.request.post(`/api/webhooks/routines/${bearerPublicId}`, {
      headers: { Authorization: `Bearer ${bearerSecret}` },
      data: { event: "deploy" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.routineId).toBe(bearerRoutineId);
    expect(body.source).toBe("webhook");
    expect(body.linkedIssueId).toBeTruthy();
  });

  it("bearer routine run appears in history", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/routines/${bearerRoutineId}/runs`);
    const body = await res.json();
    const run = body.find((item: any) => item.source === "webhook");
    expect(run.triggerPayload.event).toBe("deploy");
    expect(run.linkedIssue.title).toBe("Bearer deploy");
  });

  it("create routine for github_hmac webhook trigger", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "GitHub {{event}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    expect(res.status).toBe(201);
    githubRoutineId = (await res.json()).id;
  });

  it("add github_hmac webhook trigger", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/routines/${githubRoutineId}/triggers`, {
      data: {
        type: "webhook",
        signingMode: "github_hmac",
        signingSecret: githubSecret,
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.signingMode).toBe("github_hmac");
    githubPublicId = body.publicTriggerId;
  });

  it("github_hmac webhook validates X-Hub-Signature-256", async () => {
    const rawPayload = JSON.stringify({ event: "opened" });
    const bad = await ctx.request.post(`/api/webhooks/routines/${githubPublicId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": "sha256=bad",
      },
      data: rawPayload,
    });
    expect(bad.status).toBe(403);

    const goodSignature = "sha256=" + createHmac("sha256", githubSecret).update(rawPayload).digest("hex");
    const good = await ctx.request.post(`/api/webhooks/routines/${githubPublicId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": goodSignature,
      },
      data: rawPayload,
    });
    expect(good.status).toBe(201);
    const run = await good.json();
    expect(run.routineId).toBe(githubRoutineId);
    expect(run.triggerPayload.event).toBe("opened");
  });

  it("create routine for unsigned webhook trigger", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Unsigned {{event}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    expect(res.status).toBe(201);
    noneRoutineId = (await res.json()).id;
  });

  it("add unsigned webhook trigger", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/routines/${noneRoutineId}/triggers`, {
      data: { type: "webhook", signingMode: "none" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.signingMode).toBe("none");
    noneTriggerId = body.id;
    nonePublicId = body.publicTriggerId;
  });

  it("unsigned webhook fires without auth header", async () => {
    const res = await ctx.request.post(`/api/webhooks/routines/${nonePublicId}`, {
      data: { event: "ping" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.routineId).toBe(noneRoutineId);
    expect(body.triggerPayload.event).toBe("ping");
  });

  it("disabled webhook trigger is rejected", async () => {
    const patch = await ctx.request.patch(`/api/companies/${companyId}/routines/${noneRoutineId}/triggers/${noneTriggerId}`, {
      data: { enabled: false },
    });
    expect(patch.ok).toBeTruthy();

    const res = await ctx.request.post(`/api/webhooks/routines/${nonePublicId}`, {
      data: { event: "blocked" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("DISABLED");
  });

  it("unknown public webhook id returns 404", async () => {
    const res = await ctx.request.post("/api/webhooks/routines/00000000-0000-0000-0000-000000000000", {
      data: { event: "missing" },
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("paused routine rejects webhook firing", async () => {
    const routineRes = await ctx.request.post(`/api/companies/${companyId}/routines`, {
      data: { title: "Paused {{event}}" },
    });
    const routine = await routineRes.json();
    const triggerRes = await ctx.request.post(`/api/companies/${companyId}/routines/${routine.id}/triggers`, {
      data: { type: "webhook", signingMode: "none" },
    });
    const trigger = await triggerRes.json();
    const patch = await ctx.request.patch(`/api/companies/${companyId}/routines/${routine.id}`, {
      data: { status: "paused" },
    });
    expect(patch.ok).toBeTruthy();

    const res = await ctx.request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      data: { event: "paused" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
