import { test, expect, type APIRequestContext } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";

async function gatewayRpc(request: APIRequestContext, method: string, params: Record<string, unknown>) {
  const res = await request.post("http://127.0.0.1:3101/rpc", {
    headers: {
      Authorization: "Bearer internal",
      "Content-Type": "application/json",
    },
    data: {
      id: randomUUID(),
      method,
      params,
    },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  expect(body.ok).toBe(true);
  return body.payload;
}

test.describe.serial("Routine scheduling and webhooks", () => {
  let companyId: string;
  let agentId: string;

  test("setup: create company + agent", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Routine Scheduling Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Routine Runner", runtimeType: "claude_local" },
    });
    expect(agentRes.status()).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  test("registers schedule triggers with Gateway cron", async ({ request }) => {
    const routineRes = await request.post(`/api/companies/${companyId}/routines`, {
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
    expect(routineRes.status()).toBe(201);
    const routine = await routineRes.json();

    const triggerRes = await request.post(`/api/companies/${companyId}/routines/${routine.id}/triggers`, {
      data: {
        type: "schedule",
        cronExpression: "*/5 * * * *",
        timezone: "UTC",
      },
    });
    expect(triggerRes.status()).toBe(201);
    const trigger = await triggerRes.json();
    expect(trigger.nextRunAt).toBeTruthy();

    const crons = await gatewayRpc(request, "cron.list", {});
    expect(crons.some((cron: any) => cron.cronId === `gateway:routine.${trigger.id}` && cron.pattern === "*/5 * * * *")).toBe(true);
  });

  test("manual run creates an interpolated linked issue", async ({ request }) => {
    const routineRes = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Deploy {{service}}",
        description: "Ship {{service}} for {{owner}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    const routine = await routineRes.json();

    const runRes = await request.post(`/api/companies/${companyId}/routines/${routine.id}/run`, {
      data: { payload: { service: "billing", owner: "platform" } },
    });
    expect(runRes.status()).toBe(201);
    const run = await runRes.json();
    expect(run.linkedIssueId).toBeTruthy();

    const runsRes = await request.get(`/api/companies/${companyId}/routines/${routine.id}/runs`);
    expect(runsRes.ok()).toBeTruthy();
    const runs = await runsRes.json();
    const found = runs.find((item: any) => item.id === run.id);
    expect(found.linkedIssue.title).toBe("Deploy billing");
    expect(found.linkedIssue.id).toBe(run.linkedIssueId);
  });

  test("webhook HMAC signatures gate firing", async ({ request }) => {
    const secret = "routine-webhook-secret";
    const routineRes = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Webhook {{event}}",
        description: "Webhook for {{event}}",
        concurrencyPolicy: "always_enqueue",
      },
    });
    const routine = await routineRes.json();

    const triggerRes = await request.post(`/api/companies/${companyId}/routines/${routine.id}/triggers`, {
      data: {
        type: "webhook",
        signingMode: "hmac_sha256",
        signingSecret: secret,
      },
    });
    expect(triggerRes.status()).toBe(201);
    const trigger = await triggerRes.json();

    const rawPayload = JSON.stringify({ event: "release" });
    const validSignature = "sha256=" + createHmac("sha256", secret).update(rawPayload).digest("hex");

    const invalidRes = await request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature-256": "sha256=bad",
      },
      data: rawPayload,
    });
    expect(invalidRes.status()).toBe(403);

    const validRes = await request.post(`/api/webhooks/routines/${trigger.publicTriggerId}`, {
      headers: {
        "Content-Type": "application/json",
        "X-Signature-256": validSignature,
      },
      data: rawPayload,
    });
    expect(validRes.status()).toBe(201);
    const run = await validRes.json();
    expect(run.source).toBe("webhook");
    expect(run.linkedIssueId).toBeTruthy();
  });

  test("concurrency policies coalesce or skip active routine issues", async ({ request }) => {
    const coalesceRoutineRes = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Coalesce {{n}}",
        concurrencyPolicy: "coalesce_if_active",
      },
    });
    const coalesceRoutine = await coalesceRoutineRes.json();

    const firstCoalesce = await request.post(`/api/companies/${companyId}/routines/${coalesceRoutine.id}/run`, {
      data: { payload: { n: "one" } },
    });
    const firstRun = await firstCoalesce.json();

    const secondCoalesce = await request.post(`/api/companies/${companyId}/routines/${coalesceRoutine.id}/run`, {
      data: { payload: { n: "two" } },
    });
    const coalescedRun = await secondCoalesce.json();
    expect(coalescedRun.status).toBe("coalesced");
    expect(coalescedRun.linkedIssueId).toBe(firstRun.linkedIssueId);

    const skipRoutineRes = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Skip {{n}}",
        concurrencyPolicy: "skip_if_active",
      },
    });
    const skipRoutine = await skipRoutineRes.json();

    await request.post(`/api/companies/${companyId}/routines/${skipRoutine.id}/run`, {
      data: { payload: { n: "one" } },
    });
    const skippedRes = await request.post(`/api/companies/${companyId}/routines/${skipRoutine.id}/run`, {
      data: { payload: { n: "two" } },
    });
    const skippedRun = await skippedRes.json();
    expect(skippedRun.status).toBe("skipped");
    expect(skippedRun.failureReason).toBe("active_issue_exists");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
