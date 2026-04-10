import { test, expect } from "@playwright/test";
import { createHmac } from "node:crypto";

test.describe.serial("Routine Webhooks", () => {
  let companyId: string;
  let agentId: string;
  let hmacRoutineId: string;
  let hmacTriggerId: string;
  let hmacPublicId: string;
  let hmacRunId: string;
  let bearerRoutineId: string;
  let bearerPublicId: string;
  let noneRoutineId: string;
  let noneTriggerId: string;
  let nonePublicId: string;

  const hmacSecret = "routine-webhook-hmac-secret";
  const bearerSecret = "routine-webhook-bearer-secret";

  function hmac(rawPayload: string) {
    return "sha256=" + createHmac("sha256", hmacSecret).update(rawPayload).digest("hex");
  }

  test("setup: create company and agent", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Routine Webhook Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Webhook Runner", runtimeType: "claude_local" },
    });
    expect(agentRes.status()).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  test("create routine for HMAC webhook trigger", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Webhook {{event}}",
        description: "Handle {{event}} from {{source}}",
        assigneeId: agentId,
        concurrencyPolicy: "always_enqueue",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.status).toBe("active");
    hmacRoutineId = body.id;
  });

  test("add HMAC webhook trigger", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/routines/${hmacRoutineId}/triggers`, {
      data: {
        type: "webhook",
        signingMode: "hmac_sha256",
        signingSecret: hmacSecret,
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.type).toBe("webhook");
    expect(body.signingMode).toBe("hmac_sha256");
    expect(body.publicTriggerId).toBeTruthy();
    expect(body.signingSecret).toBeUndefined();
    hmacTriggerId = body.id;
    hmacPublicId = body.publicTriggerId;
  });

  test("routine detail includes redacted HMAC trigger", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/routines/${hmacRoutineId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const trigger = body.triggers.find((item: any) => item.id === hmacTriggerId);
    expect(trigger.publicTriggerId).toBe(hmacPublicId);
    expect(trigger.signingMode).toBe("hmac_sha256");
    expect(trigger.signingSecret).toBeUndefined();
  });

  test("invalid HMAC signature is rejected", async ({ request }) => {
    const rawPayload = JSON.stringify({ event: "release", source: "invalid" });
    const res = await request.post(`/api/webhooks/routines/${hmacPublicId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature-256": "sha256=not-valid",
      },
      data: rawPayload,
    });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_SIGNATURE");
  });

  test("missing HMAC signature is rejected", async ({ request }) => {
    const res = await request.post(`/api/webhooks/routines/${hmacPublicId}`, {
      headers: { "Content-Type": "application/json" },
      data: JSON.stringify({ event: "release", source: "missing" }),
    });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_SIGNATURE");
  });

  test("valid HMAC signature fires webhook", async ({ request }) => {
    const rawPayload = JSON.stringify({ event: "release", source: "hmac" });
    const res = await request.post(`/api/webhooks/routines/${hmacPublicId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature-256": hmac(rawPayload),
      },
      data: rawPayload,
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.routineId).toBe(hmacRoutineId);
    expect(body.triggerId).toBe(hmacTriggerId);
    expect(body.source).toBe("webhook");
    expect(body.linkedIssueId).toBeTruthy();
    hmacRunId = body.id;
  });

  test("webhook run stores payload", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/routines/${hmacRoutineId}/runs`);
    const body = await res.json();
    const run = body.find((item: any) => item.id === hmacRunId);
    expect(run.triggerPayload.event).toBe("release");
    expect(run.triggerPayload.source).toBe("hmac");
  });

  test("webhook run creates linked issue with interpolated title", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/routines/${hmacRoutineId}/runs`);
    const body = await res.json();
    const run = body.find((item: any) => item.id === hmacRunId);
    expect(run.linkedIssue.id).toBe(run.linkedIssueId);
    expect(run.linkedIssue.title).toBe("Webhook release");
  });

  test("webhook updates routine lastTriggeredAt", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/routines/${hmacRoutineId}`);
    const body = await res.json();
    expect(body.lastTriggeredAt).toBeTruthy();
  });

  test("idempotency key returns existing webhook run", async ({ request }) => {
    const routineRes = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Idempotent {{event}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    const routine = await routineRes.json();
    const triggerRes = await request.post(`/api/companies/${companyId}/routines/${routine.id}/triggers`, {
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
    const first = await request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      headers,
      data: rawPayload,
    });
    const second = await request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      headers,
      data: rawPayload,
    });
    expect(first.status()).toBe(201);
    expect(second.status()).toBe(201);
    expect((await second.json()).id).toBe((await first.json()).id);
  });

  test("create routine for bearer webhook trigger", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Bearer {{event}}",
        description: "Bearer webhook",
        concurrencyPolicy: "always_enqueue",
      },
    });
    expect(res.status()).toBe(201);
    bearerRoutineId = (await res.json()).id;
  });

  test("add bearer webhook trigger", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/routines/${bearerRoutineId}/triggers`, {
      data: {
        type: "webhook",
        signingMode: "bearer",
        signingSecret: bearerSecret,
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.signingMode).toBe("bearer");
    expect(body.signingSecret).toBeUndefined();
    bearerPublicId = body.publicTriggerId;
  });

  test("missing bearer token is rejected", async ({ request }) => {
    const res = await request.post(`/api/webhooks/routines/${bearerPublicId}`, {
      data: { event: "deploy" },
    });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_SIGNATURE");
  });

  test("invalid bearer token is rejected", async ({ request }) => {
    const res = await request.post(`/api/webhooks/routines/${bearerPublicId}`, {
      headers: { Authorization: "Bearer wrong-token" },
      data: { event: "deploy" },
    });
    expect(res.status()).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_SIGNATURE");
  });

  test("valid bearer token fires webhook", async ({ request }) => {
    const res = await request.post(`/api/webhooks/routines/${bearerPublicId}`, {
      headers: { Authorization: `Bearer ${bearerSecret}` },
      data: { event: "deploy" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.routineId).toBe(bearerRoutineId);
    expect(body.source).toBe("webhook");
    expect(body.linkedIssueId).toBeTruthy();
  });

  test("bearer routine run appears in history", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/routines/${bearerRoutineId}/runs`);
    const body = await res.json();
    const run = body.find((item: any) => item.source === "webhook");
    expect(run.triggerPayload.event).toBe("deploy");
    expect(run.linkedIssue.title).toBe("Bearer deploy");
  });

  test("create routine for unsigned webhook trigger", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Unsigned {{event}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    expect(res.status()).toBe(201);
    noneRoutineId = (await res.json()).id;
  });

  test("add unsigned webhook trigger", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/routines/${noneRoutineId}/triggers`, {
      data: { type: "webhook", signingMode: "none" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.signingMode).toBe("none");
    noneTriggerId = body.id;
    nonePublicId = body.publicTriggerId;
  });

  test("unsigned webhook fires without auth header", async ({ request }) => {
    const res = await request.post(`/api/webhooks/routines/${nonePublicId}`, {
      data: { event: "ping" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.routineId).toBe(noneRoutineId);
    expect(body.triggerPayload.event).toBe("ping");
  });

  test("disabled webhook trigger is rejected", async ({ request }) => {
    const patch = await request.patch(`/api/companies/${companyId}/routines/${noneRoutineId}/triggers/${noneTriggerId}`, {
      data: { enabled: false },
    });
    expect(patch.ok()).toBeTruthy();

    const res = await request.post(`/api/webhooks/routines/${nonePublicId}`, {
      data: { event: "blocked" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("DISABLED");
  });

  test("unknown public webhook id returns 404", async ({ request }) => {
    const res = await request.post("/api/webhooks/routines/00000000-0000-0000-0000-000000000000", {
      data: { event: "missing" },
    });
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("paused routine rejects webhook firing", async ({ request }) => {
    const routineRes = await request.post(`/api/companies/${companyId}/routines`, {
      data: { title: "Paused {{event}}" },
    });
    const routine = await routineRes.json();
    const triggerRes = await request.post(`/api/companies/${companyId}/routines/${routine.id}/triggers`, {
      data: { type: "webhook", signingMode: "none" },
    });
    const trigger = await triggerRes.json();
    const patch = await request.patch(`/api/companies/${companyId}/routines/${routine.id}`, {
      data: { status: "paused" },
    });
    expect(patch.ok()).toBeTruthy();

    const res = await request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      data: { event: "paused" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
