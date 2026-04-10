import { test, expect } from "@playwright/test";

test.describe.serial("Routines", () => {
  let companyId: string;
  let agentId: string;
  let routineId: string;
  let scheduleTrigId: string;
  let webhookTrigId: string;
  let runId: string;

  test("setup: create company + agent", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Routine Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await request.post(
      `/api/companies/${companyId}/agents`,
      {
        data: { name: "Standup Bot", runtimeType: "claude_local" },
      }
    );
    expect(agentRes.status()).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  test("create a routine with schedule trigger", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/routines`, {
      data: {
        title: "Daily Standup",
        description: "Runs every morning at 9am",
        assigneeId: agentId,
        priority: "medium",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("Daily Standup");
    expect(body.description).toBe("Runs every morning at 9am");
    expect(body.status).toBe("active");
    expect(body.assigneeId).toBe(agentId);
    routineId = body.id;
  });

  test("routine appears in list", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/routines`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((r: any) => r.id === routineId);
    expect(found).toBeTruthy();
    expect(found.title).toBe("Daily Standup");
  });

  test("add a schedule trigger", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/routines/${routineId}/triggers`,
      {
        data: {
          type: "schedule",
          cronExpression: "0 9 * * *",
          timezone: "America/New_York",
        },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.type).toBe("schedule");
    expect(body.cronExpression).toBe("0 9 * * *");
    expect(body.timezone).toBe("America/New_York");
    scheduleTrigId = body.id;
  });

  test("add a webhook trigger", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/routines/${routineId}/triggers`,
      {
        data: { type: "webhook" },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.type).toBe("webhook");
    expect(body.publicTriggerId).toBeTruthy();
    webhookTrigId = body.id;
  });

  test("routine detail includes triggers", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/routines/${routineId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.triggers).toBeTruthy();
    expect(body.triggers.length).toBe(2);
    const types = body.triggers.map((t: any) => t.type);
    expect(types).toContain("schedule");
    expect(types).toContain("webhook");
  });

  test("update schedule trigger", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/routines/${routineId}/triggers/${scheduleTrigId}`,
      {
        data: { cronExpression: "0 10 * * *" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.cronExpression).toBe("0 10 * * *");
  });

  test("manual run of routine", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/routines/${routineId}/run`,
      {
        data: { payload: { reason: "testing" } },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.routineId).toBe(routineId);
    expect(body.source).toBe("manual");
    expect(body.status).toBe("pending");
    runId = body.id;
  });

  test("routine detail includes recent runs", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/routines/${routineId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.recentRuns).toBeTruthy();
    expect(body.recentRuns.length).toBeGreaterThanOrEqual(1);
    const found = body.recentRuns.find((r: any) => r.id === runId);
    expect(found).toBeTruthy();
    expect(found.source).toBe("manual");
  });

  test("routine lastTriggeredAt is updated after run", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/routines/${routineId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.lastTriggeredAt).toBeTruthy();
  });

  test("pause routine", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/routines/${routineId}`,
      {
        data: { status: "paused" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
  });

  test("cannot run a paused routine", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/routines/${routineId}/run`,
      {
        data: {},
      }
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  test("delete webhook trigger", async ({ request }) => {
    await ensureWebhookTrigger(request);

    const res = await request.delete(
      `/api/companies/${companyId}/routines/${routineId}/triggers/${webhookTrigId}`
    );
    expect(res.status()).toBe(204);
  });

  test("delete schedule trigger", async ({ request }) => {
    const res = await request.delete(
      `/api/companies/${companyId}/routines/${routineId}/triggers/${scheduleTrigId}`
    );
    expect(res.status()).toBe(204);
  });

  test("routine detail shows no triggers after deletion", async ({
    request,
  }) => {
    const res = await request.get(
      `/api/companies/${companyId}/routines/${routineId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.triggers).toEqual([]);
  });

  test("delete routine", async ({ request }) => {
    const res = await request.delete(
      `/api/companies/${companyId}/routines/${routineId}`
    );
    expect(res.status()).toBe(204);
  });

  test("create routine without title returns 400", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/routines`, {
      data: { description: "no title" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("create trigger without type returns 400", async ({ request }) => {
    // First create a routine for the trigger test
    const routineRes = await request.post(
      `/api/companies/${companyId}/routines`,
      { data: { title: "Temp Routine" } }
    );
    const tempRoutineId = (await routineRes.json()).id;

    const res = await request.post(
      `/api/companies/${companyId}/routines/${tempRoutineId}/triggers`,
      {
        data: { cronExpression: "* * * * *" },
      }
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");

    // Clean up
    await request.delete(
      `/api/companies/${companyId}/routines/${tempRoutineId}`
    );
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });

  async function ensureWebhookTrigger(request: any) {
    if (companyId && routineId && webhookTrigId) return;

    if (!companyId) {
      const companyRes = await request.post("/api/companies", {
        data: { name: "Routine Co" },
      });
      expect(companyRes.status()).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!agentId) {
      const agentRes = await request.post(`/api/companies/${companyId}/agents`, {
        data: { name: "Standup Bot", runtimeType: "claude_local" },
      });
      expect(agentRes.status()).toBe(201);
      agentId = (await agentRes.json()).id;
    }

    if (!routineId) {
      const routineRes = await request.post(`/api/companies/${companyId}/routines`, {
        data: {
          title: "Daily Standup",
          description: "Runs every morning at 9am",
          assigneeId: agentId,
          priority: "medium",
        },
      });
      expect(routineRes.status()).toBe(201);
      routineId = (await routineRes.json()).id;
    }

    const triggerRes = await request.post(
      `/api/companies/${companyId}/routines/${routineId}/triggers`,
      { data: { type: "webhook" } }
    );
    expect(triggerRes.status()).toBe(201);
    webhookTrigId = (await triggerRes.json()).id;
  }
});
