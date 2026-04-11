/**
 * Auth middleware.
 *
 * Implements the actor model: none, board, agent, plugin, system.
 * In local_trusted mode, the implicit local board is always authenticated.
 * In authenticated mode, session tokens, API keys, and local agent JWTs are validated.
 */

import type { Context, Next } from "hono";
import { createMiddleware } from "hono/factory";
import { createHash } from "node:crypto";
import type { ServerConfig } from "../../config.js";
import { getSqlite } from "../../domain/db/client.js";
import {
  allCompanyIds,
  companyIdsForUser,
  isInstanceAdminUser,
} from "../access-control.js";
import { verifyLocalAgentJwt } from "../local-agent-jwt.js";
import type { AppEnv } from "../types.js";

export type ActorType = "none" | "board" | "agent" | "plugin" | "system";
export type ActorAuthSource =
  | "none"
  | "local_trusted"
  | "session_bearer"
  | "session_cookie"
  | "board_api_key"
  | "agent_api_key"
  | "agent_jwt"
  | "plugin"
  | "system";

export interface Actor {
  type: ActorType;
  id: string | null;
  userId?: string | null;
  agentId?: string | null;
  companyIds: string[];
  scopes: string[];
  authSource: ActorAuthSource;
}

export const ANONYMOUS_ACTOR: Actor = {
  type: "none",
  id: null,
  userId: null,
  agentId: null,
  companyIds: [],
  scopes: [],
  authSource: "none",
};
const BOARD_API_KEY_PREFIX = "pcp_board_";

/** SHA256 hash a plain-text key. */
function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function parseCookies(header: string | null | undefined): Record<string, string> {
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

function parseScopesJson(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .map((entry) => entry.trim());
  }
  if (typeof value === "string" && value.trim().length > 0) {
    try {
      const parsed = JSON.parse(value);
      return parseScopesJson(parsed);
    } catch {
      return [];
    }
  }
  return [];
}

function scopesFromAgentPermissions(raw: unknown): string[] {
  const parsed = typeof raw === "string"
    ? (() => {
      try {
        return JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })()
    : (raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {});

  const scopes = parseScopesJson(parsed.scopes);
  if (parsed.canCreateAgents === true) scopes.push("agents:create");
  if (parsed.canAssignTasks === true) scopes.push("tasks:assign");
  if (parsed.canApproveJoins === true) scopes.push("joins:approve");
  return [...new Set(scopes)];
}

type TokenSource = "none" | "bearer" | "cookie";

function readRequestToken(c: Context<AppEnv>): { token: string | null; source: TokenSource } {
  const authHeader = c.req.header("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, source: "bearer" };
  }

  const cookies = parseCookies(c.req.header("Cookie"));
  const cookieToken =
    cookies.paperclip_session
    ?? cookies.session
    ?? cookies.auth_token
    ?? null;
  if (cookieToken) return { token: cookieToken, source: "cookie" };

  return { token: null, source: "none" };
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

function authenticatedAgentStatus(status: string | null | undefined): boolean {
  return status !== "pending_approval" && status !== "terminated";
}

/**
 * Factory that creates the auth middleware for the given config.
 * Sets c.set("actor", actor) on every request.
 */
export function authMiddleware(config: ServerConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (config.deploymentMode === "local_trusted") {
      // In local_trusted mode, every request is treated as the local board user
      // with access to all companies.
      const db = getSqlite();
      const companies = db.prepare("SELECT id FROM companies").all() as { id: string }[];
      const companyIds = companies.map((r) => r.id);

      const actor: Actor = {
        type: "board",
        id: "__local_board__",
        userId: null,
        agentId: null,
        companyIds,
        scopes: ["*"],
        authSource: "local_trusted",
      };
      c.set("actor", actor);
      return next();
    }

    const { token, source } = readRequestToken(c);
    if (!token) {
      const actor: Actor = { ...ANONYMOUS_ACTOR };
      c.set("actor", actor);
      return next();
    }

    const db = getSqlite();

    const keyHash = sha256(token);

    // Agent API key authentication (pcp_* except pcp_board_*)
    if (token.startsWith("pcp_") && !token.startsWith(BOARD_API_KEY_PREFIX)) {
      const row = db
        .prepare(
          "SELECT ak.id, ak.agent_id, ak.company_id, ak.scopes, a.status, a.permissions FROM agent_api_keys ak INNER JOIN agents a ON a.id = ak.agent_id WHERE ak.key_hash = ? AND ak.revoked_at IS NULL",
        )
        .get(keyHash) as
        | {
          id: string;
          agent_id: string;
          company_id: string;
          scopes?: string | null;
          status: string;
          permissions?: string | null;
        }
        | undefined;

      if (row && authenticatedAgentStatus(row.status)) {
        const parsedScopes = parseScopesJson(row.scopes);
        const derivedScopes = scopesFromAgentPermissions(row.permissions);
        const scopes = parsedScopes.length > 0 ? parsedScopes : (derivedScopes.length > 0 ? derivedScopes : ["company:read"]);
        const actor: Actor = {
          type: "agent",
          id: row.agent_id,
          userId: null,
          agentId: row.agent_id,
          companyIds: [row.company_id],
          scopes,
          authSource: "agent_api_key",
        };
        c.set("actor", actor);
        return next();
      }
    }

    // Board API key authentication
    const boardKey = db
      .prepare(
        "SELECT bk.id, bk.user_id FROM board_api_keys bk WHERE bk.key_hash = ? AND bk.revoked_at IS NULL",
      )
      .get(keyHash) as { id: string; user_id: string | null } | undefined;

    if (boardKey) {
      const actor: Actor = {
        type: "board",
        id: boardKey.user_id ?? "__api_key__",
        userId: boardKey.user_id ?? null,
        agentId: null,
        companyIds: boardKeyCompanyIds(boardKey.user_id ?? null),
        scopes: ["*"],
        authSource: "board_api_key",
      };
      c.set("actor", actor);
      return next();
    }

    // Board session authentication
    const session = db
      .prepare(
        "SELECT s.user_id, s.expires_at FROM sessions s WHERE s.token = ? AND s.expires_at > unixepoch()",
      )
      .get(keyHash) as { user_id: string; expires_at: number } | undefined;

    if (session) {
      const actor: Actor = {
        type: "board",
        id: session.user_id,
        userId: session.user_id,
        agentId: null,
        companyIds: sessionCompanyIds(session.user_id),
        scopes: ["*"],
        authSource: source === "cookie" ? "session_cookie" : "session_bearer",
      };
      c.set("actor", actor);
      return next();
    }

    // Local agent JWT authentication
    const claims = verifyLocalAgentJwt(db, token);
    if (claims) {
      const agent = db
        .prepare("SELECT id, company_id, status FROM agents WHERE id = ?")
        .get(claims.agentId) as { id: string; company_id: string; status: string } | undefined;

      if (agent && agent.company_id === claims.companyId && authenticatedAgentStatus(agent.status)) {
        const actor: Actor = {
          type: "agent",
          id: claims.agentId,
          userId: null,
          agentId: claims.agentId,
          companyIds: [claims.companyId],
          scopes: claims.scopes.length > 0 ? claims.scopes : ["company:read"],
          authSource: "agent_jwt",
        };
        c.set("actor", actor);
        return next();
      }
    }

    const actor: Actor = { ...ANONYMOUS_ACTOR };
    c.set("actor", actor);
    return next();
  });
}

export function workflowAuthFromActor(actor: Actor | undefined) {
  if (!actor || actor.type === "none") {
    return {
      triggeredBy: "anonymous",
      actorType: "none",
      actorId: null,
      actorAgentId: null,
      actorUserId: null,
      companyIds: [],
      scopes: [],
      source: "none",
    };
  }

  const userId =
    actor.type === "board"
      ? actor.userId ?? (actor.id && !actor.id.startsWith("__") ? actor.id : null)
      : null;
  const agentId = actor.type === "agent" ? (actor.agentId ?? actor.id) : null;
  const actorId = actor.id ?? userId ?? agentId ?? null;
  return {
    triggeredBy: `${actor.type}:${actorId ?? "unknown"}`,
    actorType: actor.type,
    actorId,
    actorAgentId: agentId,
    actorUserId: userId,
    companyIds: actor.companyIds,
    scopes: actor.scopes ?? [],
    source: actor.authSource,
  };
}

/**
 * Guard middleware: requires the actor to be a board member.
 */
export function requireBoard() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const actor = c.get("actor") as Actor | undefined;
    if (!actor || actor.type !== "board") {
      return c.json(
        { error: { code: "UNAUTHORIZED", message: "Board access required" } },
        401
      );
    }
    return next();
  });
}

/**
 * Guard middleware: requires any authenticated actor (board, agent, plugin, system).
 */
export function requireAuth() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const actor = c.get("actor") as Actor | undefined;
    if (!actor || actor.type === "none") {
      return c.json(
        { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
        401
      );
    }
    return next();
  });
}
