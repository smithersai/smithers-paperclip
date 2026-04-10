/**
 * Auth middleware.
 *
 * Implements the actor model: none, board, agent, plugin, system.
 * In local_trusted mode, the implicit local board is always authenticated.
 * In authenticated mode, bearer tokens are validated against board/agent API keys.
 */

import type { Context, Next } from "hono";
import { createMiddleware } from "hono/factory";
import { createHash } from "node:crypto";
import type { ServerConfig } from "../../config.js";
import { getSqlite } from "../../domain/db/client.js";
import type { AppEnv } from "../types.js";

export type ActorType = "none" | "board" | "agent" | "plugin" | "system";

export interface Actor {
  type: ActorType;
  id: string | null;
  agentId?: string | null;
  companyIds: string[];
}

export const ANONYMOUS_ACTOR: Actor = { type: "none", id: null, companyIds: [] };

/** SHA256 hash a plain-text key. */
function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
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
        companyIds,
      };
      c.set("actor", actor);
      return next();
    }

    // Authenticated mode — check Authorization header
    const authHeader = c.req.header("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      const actor: Actor = { ...ANONYMOUS_ACTOR };
      c.set("actor", actor);
      return next();
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      const actor: Actor = { ...ANONYMOUS_ACTOR };
      c.set("actor", actor);
      return next();
    }

    const db = getSqlite();

    // Check if it's an agent API key (pcp_ prefix)
    if (token.startsWith("pcp_")) {
      const keyHash = sha256(token);
      const row = db
        .prepare(
          "SELECT ak.id, ak.agent_id, ak.company_id FROM agent_api_keys ak WHERE ak.key_hash = ? AND ak.revoked_at IS NULL"
        )
        .get(keyHash) as { id: string; agent_id: string; company_id: string } | undefined;

      if (row) {
        // Verify agent is active
        const agent = db
          .prepare("SELECT id, status FROM agents WHERE id = ?")
          .get(row.agent_id) as { id: string; status: string } | undefined;

        if (agent && agent.status !== "terminated") {
          const actor: Actor = {
            type: "agent",
            id: row.agent_id,
            agentId: row.agent_id,
            companyIds: [row.company_id],
          };
          c.set("actor", actor);
          return next();
        }
      }

      // Invalid agent key
      const actor: Actor = { ...ANONYMOUS_ACTOR };
      c.set("actor", actor);
      return next();
    }

    // Check board API key
    const keyHash = sha256(token);
    const boardKey = db
      .prepare(
        "SELECT bk.id, bk.user_id FROM board_api_keys bk WHERE bk.key_hash = ? AND bk.revoked_at IS NULL"
      )
      .get(keyHash) as { id: string; user_id: string | null } | undefined;

    if (boardKey) {
      // Board key: access to all companies (or filtered by memberships if user_id exists)
      let companyIds: string[];
      if (boardKey.user_id) {
        const memberships = db
          .prepare("SELECT company_id FROM company_memberships WHERE user_id = ?")
          .all(boardKey.user_id) as { company_id: string }[];
        companyIds = memberships.map((m) => m.company_id);
      } else {
        const companies = db.prepare("SELECT id FROM companies").all() as { id: string }[];
        companyIds = companies.map((r) => r.id);
      }

      const actor: Actor = {
        type: "board",
        id: boardKey.user_id ?? "__api_key__",
        companyIds,
      };
      c.set("actor", actor);
      return next();
    }

    // Check session token
    const session = db
      .prepare(
        "SELECT s.user_id, s.expires_at FROM sessions s WHERE s.token = ? AND s.expires_at > unixepoch()"
      )
      .get(keyHash) as { user_id: string; expires_at: number } | undefined;

    if (session) {
      const memberships = db
        .prepare("SELECT company_id FROM company_memberships WHERE user_id = ?")
        .all(session.user_id) as { company_id: string }[];
      let companyIds = memberships.map((m) => m.company_id);

      // Instance admins get all companies
      const user = db
        .prepare("SELECT is_instance_admin FROM users WHERE id = ?")
        .get(session.user_id) as { is_instance_admin: number } | undefined;
      if (user?.is_instance_admin) {
        const allCompanies = db.prepare("SELECT id FROM companies").all() as { id: string }[];
        companyIds = allCompanies.map((r) => r.id);
      }

      const actor: Actor = {
        type: "board",
        id: session.user_id,
        companyIds,
      };
      c.set("actor", actor);
      return next();
    }

    // No valid credentials found
    const actor: Actor = { ...ANONYMOUS_ACTOR };
    c.set("actor", actor);
    return next();
  });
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
