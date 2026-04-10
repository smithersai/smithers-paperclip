import type { LiveEventType } from "@paperclipai/shared";

export type LiveEventPayload = Record<string, unknown>;

export type PaperclipLiveEvent = {
  id: number;
  companyId: string;
  type: LiveEventType;
  createdAt: string;
  payload: LiveEventPayload;
  data: LiveEventPayload;
};

type LiveEventListener = (event: PaperclipLiveEvent) => void;

type LiveEventsSocketData = {
  companyId: string;
  unsubscribe?: () => void;
};

const subscribersByCompany = new Map<string, Set<LiveEventListener>>();
let nextEventId = 1;

function normalizeJson(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return null;
  const valueType = typeof value;
  if (valueType === "string" || valueType === "boolean") return value;
  if (valueType === "number") return Number.isFinite(value) ? value : null;
  if (valueType === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: value.stack ?? null,
    };
  }
  if (Array.isArray(value)) {
    return value.map((entry) => normalizeJson(entry, seen));
  }
  if (valueType === "object") {
    const objectValue = value as Record<string, unknown>;
    if (seen.has(objectValue)) return "[Circular]";
    seen.add(objectValue);
    const normalized: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(objectValue)) {
      normalized[key] = normalizeJson(entry, seen);
    }
    seen.delete(objectValue);
    return normalized;
  }
  return String(value);
}

function normalizePayload(payload: LiveEventPayload): LiveEventPayload {
  return normalizeJson(payload) as LiveEventPayload;
}

export function publishLiveEvent(
  companyId: string | null | undefined,
  type: LiveEventType,
  payload: LiveEventPayload = {},
  options: { createdAt?: string | Date } = {},
): PaperclipLiveEvent | null {
  if (!companyId) return null;

  const data = normalizePayload(payload);
  const createdAt =
    options.createdAt instanceof Date
      ? options.createdAt.toISOString()
      : options.createdAt ?? new Date().toISOString();
  const event: PaperclipLiveEvent = {
    id: nextEventId++,
    companyId,
    type,
    createdAt,
    payload: data,
    data,
  };

  const subscribers = subscribersByCompany.get(companyId);
  if (!subscribers || subscribers.size === 0) return event;

  for (const listener of [...subscribers]) {
    try {
      listener(event);
    } catch (error) {
      console.warn("[paperclip-smithers] live event subscriber failed", error);
    }
  }

  return event;
}

export function publishActivityLogged(companyId: string | null | undefined, payload: LiveEventPayload) {
  return publishLiveEvent(companyId, "activity.logged", payload);
}

export function publishAgentStatus(companyId: string | null | undefined, payload: LiveEventPayload) {
  return publishLiveEvent(companyId, "agent.status", payload);
}

export function publishRunQueued(companyId: string | null | undefined, payload: LiveEventPayload) {
  return publishLiveEvent(companyId, "heartbeat.run.queued", payload);
}

export function publishRunStatus(companyId: string | null | undefined, payload: LiveEventPayload, createdAt?: string | Date) {
  return publishLiveEvent(companyId, "heartbeat.run.status", payload, { createdAt });
}

export function publishRunEvent(companyId: string | null | undefined, payload: LiveEventPayload, createdAt?: string | Date) {
  return publishLiveEvent(companyId, "heartbeat.run.event", payload, { createdAt });
}

export function publishRunLog(companyId: string | null | undefined, payload: LiveEventPayload, createdAt?: string | Date) {
  return publishLiveEvent(companyId, "heartbeat.run.log", payload, { createdAt });
}

export function subscribeLiveEvents(companyId: string, listener: LiveEventListener): () => void {
  let subscribers = subscribersByCompany.get(companyId);
  if (!subscribers) {
    subscribers = new Set();
    subscribersByCompany.set(companyId, subscribers);
  }
  subscribers.add(listener);

  return () => {
    const current = subscribersByCompany.get(companyId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      subscribersByCompany.delete(companyId);
    }
  };
}

export function handleLiveEventsUpgrade(
  request: Request,
  server: Bun.Server<LiveEventsSocketData>,
): Response | undefined | null {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/companies\/([^/]+)\/events\/ws$/);
  if (!match) return null;

  const companyId = decodeURIComponent(match[1] ?? "");
  if (!companyId) {
    return new Response("Missing companyId", { status: 400 });
  }

  const upgraded = server.upgrade(request, {
    data: { companyId },
  });
  if (upgraded) return undefined;

  return new Response("WebSocket upgrade required", {
    status: 426,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Upgrade": "websocket",
    },
  });
}

export function openLiveEventsSocket(ws: Bun.ServerWebSocket<LiveEventsSocketData>) {
  const { companyId } = ws.data;
  ws.data.unsubscribe = subscribeLiveEvents(companyId, (event) => {
    try {
      ws.send(JSON.stringify(event));
    } catch (error) {
      console.warn("[paperclip-smithers] failed to send live websocket event", error);
    }
  });
}

export function closeLiveEventsSocket(ws: Bun.ServerWebSocket<LiveEventsSocketData>) {
  ws.data.unsubscribe?.();
  ws.data.unsubscribe = undefined;
}

export function messageLiveEventsSocket(
  ws: Bun.ServerWebSocket<LiveEventsSocketData>,
  message: string | Buffer,
) {
  if (typeof message !== "string") return;
  if (message !== "ping") return;
  ws.send(JSON.stringify({
    type: "pong",
    data: { ts: Date.now() },
  }));
}
