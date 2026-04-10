import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

type LiveEventRecord = {
  id: number;
  companyId: string;
  type: string;
  createdAt: string;
  payload?: Record<string, unknown>;
  data?: Record<string, unknown>;
};

type ExpectedLiveEvent = {
  type: string;
  companyId?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  agentId?: string;
  runId?: string;
  status?: string;
  triggerDetail?: string;
};

const LIVE_EVENT_TYPES = [
  "activity.logged",
  "agent.status",
  "heartbeat.run.queued",
  "heartbeat.run.status",
  "heartbeat.run.event",
  "heartbeat.run.log",
];

async function createCompany(request: APIRequestContext, name: string) {
  const res = await request.post("/api/companies", {
    data: { name },
  });
  expect(res.status()).toBe(201);
  return await res.json();
}

async function createAgent(request: APIRequestContext, companyId: string, name: string) {
  const res = await request.post(`/api/companies/${companyId}/agents`, {
    data: { name, runtimeType: "claude_local" },
  });
  expect(res.status()).toBe(201);
  return await res.json();
}

async function createIssue(
  request: APIRequestContext,
  companyId: string,
  title: string,
  extra: Record<string, unknown> = {},
) {
  const res = await request.post(`/api/companies/${companyId}/issues`, {
    data: { title, ...extra },
  });
  expect(res.status()).toBe(201);
  return await res.json();
}

async function openLiveEvents(page: Page, companyId: string) {
  await page.goto("/api/health");
  await page.evaluate(
    ({ companyId, eventTypes }) => {
      const liveWindow = window as typeof window & {
        __realtimeEvents?: unknown[];
        __realtimeOpened?: boolean;
        __realtimeSource?: EventSource;
      };

      liveWindow.__realtimeSource?.close();
      liveWindow.__realtimeEvents = [];
      liveWindow.__realtimeOpened = false;

      const source = new EventSource(`/api/companies/${encodeURIComponent(companyId)}/events/sse`);
      liveWindow.__realtimeSource = source;
      source.onopen = () => {
        liveWindow.__realtimeOpened = true;
      };

      for (const type of eventTypes) {
        source.addEventListener(type, (message) => {
          try {
            liveWindow.__realtimeEvents?.push(JSON.parse(message.data));
          } catch {
            liveWindow.__realtimeEvents?.push({ type, raw: message.data });
          }
        });
      }
    },
    { companyId, eventTypes: LIVE_EVENT_TYPES },
  );
  await expect
    .poll(() => page.evaluate(() => (window as typeof window & { __realtimeOpened?: boolean }).__realtimeOpened === true), {
      timeout: 5_000,
    })
    .toBe(true);
}

async function closeLiveEvents(page: Page) {
  if (page.isClosed()) return;
  await page.evaluate(() => {
    const liveWindow = window as typeof window & { __realtimeSource?: EventSource };
    liveWindow.__realtimeSource?.close();
  }).catch(() => undefined);
}

async function waitForLiveEvent(
  page: Page,
  expected: ExpectedLiveEvent,
  timeout = 5_000,
): Promise<LiveEventRecord> {
  const handle = await page.waitForFunction(
    (expected) => {
      const liveWindow = window as typeof window & { __realtimeEvents?: LiveEventRecord[] };
      const events = liveWindow.__realtimeEvents ?? [];
      return events.find((event) => {
        const payload = event.payload ?? event.data ?? {};
        if (event.type !== expected.type) return false;
        if (expected.companyId && event.companyId !== expected.companyId) return false;
        if (expected.action && payload.action !== expected.action) return false;
        if (expected.entityType && payload.entityType !== expected.entityType) return false;
        if (expected.entityId && payload.entityId !== expected.entityId) return false;
        if (expected.agentId && payload.agentId !== expected.agentId) return false;
        if (expected.runId && payload.runId !== expected.runId) return false;
        if (expected.status && payload.status !== expected.status) return false;
        if (expected.triggerDetail && payload.triggerDetail !== expected.triggerDetail) return false;
        return true;
      }) ?? null;
    },
    expected,
    { timeout },
  );

  return await handle.jsonValue() as LiveEventRecord;
}

async function recordedLiveEvents(page: Page): Promise<LiveEventRecord[]> {
  return await page.evaluate(() => {
    const liveWindow = window as typeof window & { __realtimeEvents?: LiveEventRecord[] };
    return liveWindow.__realtimeEvents ?? [];
  });
}

function payloadOf(event: LiveEventRecord): Record<string, unknown> {
  return event.payload ?? event.data ?? {};
}

test.describe.serial("Realtime live events", () => {
  test.afterEach(async ({ page }) => {
    await closeLiveEvents(page);
  });

  test("SSE fallback receives issue activity with the UI live event shape", async ({ page, request }) => {
    const company = await createCompany(request, "Realtime Issue Events Co");
    await openLiveEvents(page, company.id);

    const issue = await createIssue(request, company.id, "Realtime issue created");
    const event = await waitForLiveEvent(page, {
      type: "activity.logged",
      companyId: company.id,
      action: "issue.created",
      entityType: "issue",
      entityId: issue.id,
    });
    const payload = payloadOf(event);

    expect(event.companyId).toBe(company.id);
    expect(event.createdAt).toEqual(expect.any(String));
    expect(payload.action).toBe("issue.created");
    expect(payload.entityType).toBe("issue");
    expect(payload.entityId).toBe(issue.id);
    expect(event.data?.action).toBe("issue.created");
    expect((payload.details as Record<string, unknown>).identifier).toBe(issue.identifier);
  });

  test("company scoped subscriptions do not receive another company's events", async ({ page, request }) => {
    const companyA = await createCompany(request, "Realtime Company Scope A");
    const companyB = await createCompany(request, "Realtime Company Scope B");
    await openLiveEvents(page, companyA.id);

    const issueB = await createIssue(request, companyB.id, "Hidden issue from company B");
    await page.waitForTimeout(750);

    const leakedEvents = (await recordedLiveEvents(page)).filter((event) => {
      const payload = payloadOf(event);
      return event.companyId === companyB.id || payload.entityId === issueB.id;
    });
    expect(leakedEvents).toEqual([]);

    const issueA = await createIssue(request, companyA.id, "Visible issue from company A");
    await waitForLiveEvent(page, {
      type: "activity.logged",
      companyId: companyA.id,
      action: "issue.created",
      entityType: "issue",
      entityId: issueA.id,
    });
  });

  test("agent status changes are delivered live", async ({ page, request }) => {
    const company = await createCompany(request, "Realtime Agent Status Co");
    const agent = await createAgent(request, company.id, "Realtime Status Agent");
    await openLiveEvents(page, company.id);

    const pauseRes = await request.post(`/api/companies/${company.id}/agents/${agent.id}/pause`, {
      data: { reason: "realtime e2e" },
    });
    expect(pauseRes.ok()).toBeTruthy();

    const event = await waitForLiveEvent(page, {
      type: "agent.status",
      companyId: company.id,
      agentId: agent.id,
      status: "paused",
    });
    const payload = payloadOf(event);

    expect(payload.agentId).toBe(agent.id);
    expect(payload.status).toBe("paused");
    expect(payload.previousStatus).toBe("active");
    expect(event.data?.status).toBe("paused");
  });

  test("heartbeat run queued and status events are delivered live", async ({ page, request }) => {
    const company = await createCompany(request, "Realtime Heartbeat Co");
    const agent = await createAgent(request, company.id, "Realtime Heartbeat Agent");
    const pauseRes = await request.post(`/api/companies/${company.id}/agents/${agent.id}/pause`, {
      data: { reason: "block workflow execution during realtime e2e" },
    });
    expect(pauseRes.ok()).toBeTruthy();

    await openLiveEvents(page, company.id);

    const triggerDetail = "realtime-heartbeat-e2e";
    const invokePromise = request.post(`/api/companies/${company.id}/agents/${agent.id}/heartbeat/invoke`, {
      data: {
        source: "on_demand",
        triggerDetail,
        reason: "Realtime heartbeat event test",
      },
    });

    const queuedEvent = await waitForLiveEvent(page, {
      type: "heartbeat.run.queued",
      companyId: company.id,
      agentId: agent.id,
      status: "queued",
      triggerDetail,
    });
    const queuedPayload = payloadOf(queuedEvent);
    const runId = queuedPayload.runId;
    expect(typeof runId).toBe("string");

    const invokeRes = await invokePromise;
    expect([201, 502]).toContain(invokeRes.status());

    const statusEvent = await waitForLiveEvent(page, {
      type: "heartbeat.run.status",
      companyId: company.id,
      runId: runId as string,
    }, 15_000);
    const statusPayload = payloadOf(statusEvent);

    expect(statusPayload.runId).toBe(runId);
    expect(statusPayload.agentId).toBe(agent.id);
    expect(["running", "succeeded", "failed", "cancelled", "timed_out"]).toContain(statusPayload.status);
    expect(statusEvent.data?.runId).toBe(runId);
  });
});
