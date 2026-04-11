import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

type SseEvent = {
  id: string | null;
  event: string | null;
  data: Record<string, unknown> | null;
};

type SseConnection = {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  decoder: TextDecoder;
  buffer: string;
  pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null;
};

describe("Realtime live events", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  }, 30000);

  afterAll(() => {
    ctx?.cleanup();
  });

  it("SSE fallback receives issue activity", async () => {
    const company = await createCompany("Realtime SSE Co");
    const sse = await openSse(company.id);
    try {
      const issue = await createIssue(company.id, "Realtime event issue");
      const event = await waitForSseEvent(
        sse,
        (evt) => evt.data?.type === "activity.logged" && payloadString(evt.data, "entityId") === issue.id,
      );
      expect(event.event).toBe("activity.logged");
      expect(payloadString(event.data, "action")).toBe("issue.created");
    } finally {
      await sse.reader.cancel();
    }
  });

  it("company scoped subscriptions do not leak events", async () => {
    const companyA = await createCompany("Realtime Scope A");
    const companyB = await createCompany("Realtime Scope B");
    const sse = await openSse(companyA.id);
    try {
      const issueB = await createIssue(companyB.id, "Out-of-scope issue");
      await expect(
        waitForSseEvent(
          sse,
          (evt) => payloadString(evt.data, "entityId") === issueB.id,
          700,
        ),
      ).rejects.toThrow("Timed out waiting for SSE event");

      const issueA = await createIssue(companyA.id, "In-scope issue");
      const event = await waitForSseEvent(
        sse,
        (evt) => payloadString(evt.data, "entityId") === issueA.id,
      );
      expect(event.data?.companyId).toBe(companyA.id);
    } finally {
      await sse.reader.cancel();
    }
  });

  it("agent status changes are delivered live", async () => {
    const company = await createCompany("Realtime Agent Status Co");
    const agent = await createAgent(company.id, "Realtime Agent");
    const sse = await openSse(company.id);
    try {
      const pauseRes = await ctx.request.post(`/api/companies/${company.id}/agents/${agent.id}/pause`, {
        data: { reason: "status-test" },
      });
      expect(pauseRes.status).toBe(200);

      const event = await waitForSseEvent(
        sse,
        (evt) => evt.data?.type === "agent.status" && payloadString(evt.data, "agentId") === agent.id,
      );
      expect(event.event).toBe("agent.status");
      expect(payloadString(event.data, "status")).toBe("paused");
    } finally {
      await sse.reader.cancel();
    }
  });

  it("heartbeat run queued and status events are delivered live", async () => {
    const company = await createCompany("Realtime Run Status Co");
    const agent = await createAgent(company.id, "Realtime Runner");
    const sse = await openSse(company.id);
    try {
      const wakeup = await ctx.request.post(`/api/companies/${company.id}/agents/${agent.id}/wakeup`, {
        data: {
          source: "on_demand",
          triggerDetail: "manual",
          reason: "realtime-test",
        },
      });
      expect([200, 201, 202]).toContain(wakeup.status);
      const payload = await wakeup.json();
      const runId = payload.id as string;
      expect(typeof runId).toBe("string");

      const queuedEvent = await waitForSseEvent(
        sse,
        (evt) =>
          evt.data?.type === "heartbeat.run.queued"
          && payloadString(evt.data, "runId") === runId
          && payloadString(evt.data, "agentId") === agent.id,
      );
      expect(queuedEvent.event).toBe("heartbeat.run.queued");
      expect(payloadString(queuedEvent.data, "status")).toBe("queued");
    } finally {
      await sse.reader.cancel();
    }
  });

  async function createCompany(name: string) {
    const res = await ctx.request.post("/api/companies", {
      data: { name: `${name} ${Date.now()}-${Math.random().toString(16).slice(2, 8)}` },
    });
    expect(res.status).toBe(201);
    return await res.json() as { id: string };
  }

  async function createIssue(companyId: string, title: string) {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title, priority: "medium" },
    });
    expect(res.status).toBe(201);
    return await res.json() as { id: string };
  }

  async function createAgent(companyId: string, name: string) {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name, runtimeType: "claude_local" },
    });
    expect(res.status).toBe(201);
    return await res.json() as { id: string };
  }

  async function openSse(companyId: string): Promise<SseConnection> {
    const response = await ctx.app.request(`/api/companies/${companyId}/events/sse`, {
      headers: {
        Accept: "text/event-stream",
      },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    if (!response.body) {
      throw new Error("SSE response did not include a stream body");
    }
    return {
      reader: response.body.getReader(),
      decoder: new TextDecoder(),
      buffer: "",
      pendingRead: null,
    };
  }
});

async function waitForSseEvent(
  connection: SseConnection,
  predicate: (event: SseEvent) => boolean,
  timeoutMs = 4000,
): Promise<SseEvent> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(deadline - Date.now(), 50);
    if (connection.pendingRead === null) {
      connection.pendingRead = connection.reader.read();
    }
    const chunk = await Promise.race([
      connection.pendingRead,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.min(remaining, 100))),
    ]);
    if (chunk === null) continue;
    connection.pendingRead = null;
    if (chunk.done) break;

    connection.buffer += connection.decoder.decode(chunk.value, { stream: true });
    let delimiterIndex = connection.buffer.indexOf("\n\n");
    while (delimiterIndex >= 0) {
      const block = connection.buffer.slice(0, delimiterIndex);
      connection.buffer = connection.buffer.slice(delimiterIndex + 2);
      const parsed = parseSseBlock(block);
      if (parsed && predicate(parsed)) {
        return parsed;
      }
      delimiterIndex = connection.buffer.indexOf("\n\n");
    }
  }
  throw new Error("Timed out waiting for SSE event");
}

function parseSseBlock(block: string): SseEvent | null {
  const lines = block.split("\n");
  let id: string | null = null;
  let event: string | null = null;
  let dataRaw = "";

  for (const line of lines) {
    if (!line || line.startsWith(":")) continue;
    if (line.startsWith("id:")) {
      id = line.slice(3).trim();
      continue;
    }
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("data:")) {
      dataRaw += `${line.slice(5).trim()}\n`;
    }
  }

  if (!event && !dataRaw) return null;

  let data: Record<string, unknown> | null = null;
  if (dataRaw.trim()) {
    try {
      data = JSON.parse(dataRaw.trim()) as Record<string, unknown>;
    } catch {
      data = null;
    }
  }

  return { id, event, data };
}

function payloadString(eventData: Record<string, unknown> | null, key: string): string | null {
  if (!eventData) return null;
  const payload = (eventData.payload as Record<string, unknown> | undefined) ?? {};
  const value = payload[key];
  return typeof value === "string" ? value : null;
}
