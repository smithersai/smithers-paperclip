import type { LiveEventType } from "@paperclipai/shared";
import { createHash } from "node:crypto";
import type { ServerConfig } from "../config.js";
import { startRequestObservation } from "../api/middleware/request-logger.js";
import { recordBridgeFailure } from "../observability/metrics.js";
import { getSqlite } from "../domain/db/client.js";
import { allCompanyIds, companyIdsForUser, isInstanceAdminUser } from "../api/access-control.js";
import { verifyLocalAgentJwt } from "../api/local-agent-jwt.js";
import { redactSensitiveFields } from "../domain/services/redaction.js";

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
  actorType: string;
  actorId: string | null;
  isAlive: boolean;
  heartbeat?: ReturnType<typeof setInterval>;
  unsubscribe?: () => void;
};

const subscribersByCompany = new Map<string, Set<LiveEventListener>>();
let nextEventId = 1;
const SOCKET_OPEN = 1;
const LIVE_SOCKET_HEARTBEAT_MS = 25_000;
const BOARD_API_KEY_PREFIX = "pcp_board_";

type LiveEventsActor = {
  type: "board" | "agent";
  id: string | null;
  companyIds: string[];
};

type LiveEventsAccessResult =
  | { ok: true; actor: LiveEventsActor }
  | { ok: false; response: Response };

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function parseCookies(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    if (!key) continue;
    const value = part.slice(separator + 1).trim();
    try {
      cookies[key] = decodeURIComponent(value);
    } catch {
      cookies[key] = value;
    }
  }

  return cookies;
}

function readRequestToken(request: Request, url: URL): string | null {
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const queryToken = url.searchParams.get("access_token") ?? url.searchParams.get("token");
  if (queryToken) return queryToken;

  const cookies = parseCookies(request.headers.get("Cookie"));
  return cookies.paperclip_session ?? cookies.session ?? cookies.auth_token ?? null;
}

function companyExists(companyId: string): boolean {
  const row = getSqlite()
    .prepare("SELECT id FROM companies WHERE id = ?")
    .get(companyId) as { id: string } | undefined;
  return !!row;
}

function boardKeyCompanyIds(userId: string | null): string[] {
  const db = getSqlite();
  if (!userId) return allCompanyIds(db);
  return companyIdsForUser(userId, db);
}

function sessionCompanyIds(userId: string): string[] {
  const db = getSqlite();
  if (isInstanceAdminUser(userId, db)) return allCompanyIds(db);
  return companyIdsForUser(userId, db);
}

function authorizeLiveEventsRequest(
  request: Request,
  url: URL,
  companyId: string,
  config: Pick<ServerConfig, "deploymentMode">,
): LiveEventsAccessResult {
  if (!companyExists(companyId)) {
    return { ok: false, response: jsonError(404, "NOT_FOUND", "Company not found") };
  }

  if (config.deploymentMode === "local_trusted") {
    return {
      ok: true,
      actor: {
        type: "board",
        id: "__local_board__",
        companyIds: allCompanyIds(getSqlite()),
      },
    };
  }

  const token = readRequestToken(request, url);
  if (!token) {
    return { ok: false, response: jsonError(401, "UNAUTHORIZED", "Authentication required") };
  }

  const db = getSqlite();
  const keyHash = sha256(token);
  let actor: LiveEventsActor | null = null;

  if (token.startsWith("pcp_") && !token.startsWith(BOARD_API_KEY_PREFIX)) {
    const row = db
      .prepare(
        "SELECT ak.agent_id, ak.company_id FROM agent_api_keys ak WHERE ak.key_hash = ? AND ak.revoked_at IS NULL",
      )
      .get(keyHash) as { agent_id: string; company_id: string } | undefined;

    if (row) {
      const agent = db
        .prepare("SELECT id, status FROM agents WHERE id = ?")
        .get(row.agent_id) as { id: string; status: string } | undefined;
      if (agent && agent.status !== "terminated" && agent.status !== "pending_approval") {
        actor = {
          type: "agent",
          id: row.agent_id,
          companyIds: [row.company_id],
        };
      }
    }
  }

  if (!actor) {
    const boardKey = db
      .prepare(
        "SELECT bk.user_id FROM board_api_keys bk WHERE bk.key_hash = ? AND bk.revoked_at IS NULL",
      )
      .get(keyHash) as { user_id: string | null } | undefined;

    if (boardKey) {
      actor = {
        type: "board",
        id: boardKey.user_id ?? "__api_key__",
        companyIds: boardKeyCompanyIds(boardKey.user_id ?? null),
      };
    }
  }

  if (!actor) {
    const session = db
      .prepare(
        "SELECT s.user_id FROM sessions s WHERE s.token = ? AND s.expires_at > unixepoch()",
      )
      .get(keyHash) as { user_id: string } | undefined;

    if (session) {
      const companyIds = sessionCompanyIds(session.user_id);
      actor = {
        type: "board",
        id: session.user_id,
        companyIds,
      };
    }
  }

  if (!actor) {
    const claims = verifyLocalAgentJwt(db, token);
    if (claims) {
      const agent = db
        .prepare("SELECT id, company_id, status FROM agents WHERE id = ?")
        .get(claims.agentId) as { id: string; company_id: string; status: string } | undefined;
      if (
        agent
        && agent.company_id === claims.companyId
        && agent.status !== "terminated"
        && agent.status !== "pending_approval"
      ) {
        actor = {
          type: "agent",
          id: claims.agentId,
          companyIds: [claims.companyId],
        };
      }
    }
  }

  if (!actor) {
    return { ok: false, response: jsonError(401, "UNAUTHORIZED", "Authentication required") };
  }

  if (!actor.companyIds.includes(companyId)) {
    return { ok: false, response: jsonError(403, "FORBIDDEN", "Access to this company is denied") };
  }

  return { ok: true, actor };
}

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
  return normalizeJson(redactSensitiveFields(payload)) as LiveEventPayload;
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
    } catch {
      recordBridgeFailure("subscriber");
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
  config: Pick<ServerConfig, "deploymentMode">,
): Response | undefined | null {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/companies\/([^/]+)\/events\/ws$/);
  if (!match) return null;

  const observation = startRequestObservation(request.method);
  let response: Response | undefined;
  try {
    response = upgradeCompanyEvents(request, server, config, url, match[1] ?? "", observation.requestId);
  } catch {
    response = new Response("Internal Server Error", { status: 500 });
  }
  // Bun sends the 101 response itself on a successful upgrade.
  response?.headers.set("X-Request-Id", observation.requestId);
  observation.complete("/api/companies/:companyId/events/ws", response?.status ?? 101, true);
  return response;
}

function upgradeCompanyEvents(
  request: Request,
  server: Bun.Server<LiveEventsSocketData>,
  config: Pick<ServerConfig, "deploymentMode">,
  url: URL,
  segment: string,
  requestId: string,
): Response | undefined {
  let companyId: string;
  try {
    companyId = decodeURIComponent(segment);
  } catch {
    return new Response("Invalid companyId", { status: 400 });
  }
  if (!companyId) {
    return new Response("Missing companyId", { status: 400 });
  }

  const access = authorizeLiveEventsRequest(request, url, companyId, config);
  if (!access.ok) return access.response;

  const upgraded = server.upgrade(request, {
    headers: { "X-Request-Id": requestId },
    data: {
      companyId,
      actorType: access.actor.type,
      actorId: access.actor.id,
      isAlive: true,
    },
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
  ws.data.isAlive = true;
  ws.data.unsubscribe = subscribeLiveEvents(companyId, (event) => {
    try {
      // Bun returns 0 for a dropped non-empty payload and -1 for queued backpressure.
      if (ws.send(JSON.stringify(event)) === 0) recordBridgeFailure("send");
    } catch {
      recordBridgeFailure("send");
    }
  });
  ws.data.heartbeat = setInterval(() => {
    if (ws.readyState !== SOCKET_OPEN) {
      closeLiveEventsSocket(ws);
      return;
    }
    if (!ws.data.isAlive) {
      closeLiveEventsSocket(ws);
      ws.terminate();
      return;
    }
    ws.data.isAlive = false;
    ws.ping("paperclip-live");
  }, LIVE_SOCKET_HEARTBEAT_MS);
}

export function closeLiveEventsSocket(ws: Bun.ServerWebSocket<LiveEventsSocketData>) {
  if (ws.data.heartbeat) {
    clearInterval(ws.data.heartbeat);
    ws.data.heartbeat = undefined;
  }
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

export function pongLiveEventsSocket(ws: Bun.ServerWebSocket<LiveEventsSocketData>) {
  ws.data.isAlive = true;
}
