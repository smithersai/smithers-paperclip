/**
 * Auth routes.
 */

import { Hono } from "hono";
import { randomUUID, createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { httpError, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";

const SESSION_COOKIE_NAME = "paperclip_session";
const BOARD_API_KEY_PREFIX = "pcp_board_";
const tableColumnCache = new Map<string, Set<string>>();

function tableColumns(table: string): Set<string> {
  const cached = tableColumnCache.get(table);
  if (cached) return cached;
  const rows = getSqlite().prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  const columns = new Set(rows.map((row) => row.name));
  tableColumnCache.set(table, columns);
  return columns;
}

function setSessionCookie(c: any, token: string, expiresAt: number) {
  const expires = new Date(expiresAt * 1000).toUTCString();
  c.header(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires}`,
  );
}

function clearSessionCookie(c: any) {
  c.header(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
  );
}

function requireBoardActor(c: any): Actor | null {
  const actor = c.get("actor") as Actor | undefined;
  if (!actor || actor.type !== "board") return null;
  return actor;
}

export function authRoutes() {
  const app = new Hono<AppEnv>();

  // GET /auth/get-session — get current session
  app.get("/auth/get-session", (c) => {
    const actor = c.get("actor") as Actor;

    if (!actor || actor.type === "none") {
      return c.json(null, 401);
    }

    const db = getSqlite();

    if (actor.type === "board" && actor.id === "__local_board__") {
      return c.json({
        session: {
          id: "__local_session__",
          userId: "__local_board__",
        },
        user: {
          id: "__local_board__",
          email: "local@localhost",
          name: "Local Board",
        },
        companyIds: actor.companyIds,
      });
    }

    if (actor.type === "board" && actor.id === "__api_key__") {
      return c.json({
        session: {
          id: "__board_key_session__",
          userId: "__api_key__",
        },
        user: {
          id: "__api_key__",
          email: null,
          name: "Board API Key",
        },
        companyIds: actor.companyIds,
      });
    }

    if (actor.id) {
      const user = db
        .prepare("SELECT id, email, name, is_instance_admin FROM users WHERE id = ?")
        .get(actor.id) as any;
      if (user) {
        const session = db
          .prepare("SELECT id, user_id FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1")
          .get(actor.id) as { id: string; user_id: string } | undefined;

        return c.json({
          session: {
            id: session?.id ?? actor.id,
            userId: session?.user_id ?? user.id,
          },
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
          },
          companyIds: actor.companyIds,
        });
      }
    }

    return c.json(null, 401);
  });

  // POST /auth/sign-in/email — sign in
  app.post("/auth/sign-in/email", async (c) => {
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.email || !body.password) {
      return httpError(c, 400, "VALIDATION", "email and password are required");
    }

    const user = db
      .prepare("SELECT * FROM users WHERE email = ?")
      .get(body.email) as any;
    if (!user) {
      return httpError(c, 401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    // Passwords were stored as unsalted SHA-256; verify legacy hashes and upgrade on login.
    if (!verifyPassword(body.password, user.password_hash)) {
      return httpError(c, 401, "INVALID_CREDENTIALS", "Invalid email or password");
    }
    if (!String(user.password_hash ?? "").startsWith("scrypt:")) {
      db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(
        hashPassword(body.password),
        nowEpoch(),
        user.id,
      );
    }

    // Create session
    const sessionId = randomUUID();
    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const now = nowEpoch();
    const expiresAt = now + 30 * 24 * 60 * 60; // 30 days

    db.prepare(
      "INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(sessionId, user.id, tokenHash, expiresAt, now);

    // Get company memberships
    const memberships = db
      .prepare("SELECT company_id FROM company_memberships WHERE user_id = ?")
      .all(user.id) as { company_id: string }[];
    let companyIds = memberships.map((m) => m.company_id);

    if (user.is_instance_admin) {
      const allCompanies = db
        .prepare("SELECT id FROM companies")
        .all() as { id: string }[];
      companyIds = allCompanies.map((r) => r.id);
    }

    setSessionCookie(c, token, expiresAt);

    return c.json({
        token,
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          isInstanceAdmin: !!user.is_instance_admin,
        },
        companyIds,
        expiresAt,
      });
  });

  // POST /auth/sign-up/email — sign up
  app.post("/auth/sign-up/email", async (c) => {
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.email || !body.password) {
      return httpError(c, 400, "VALIDATION", "email and password are required");
    }
    if (!body.name) {
      return httpError(c, 400, "VALIDATION", "name is required");
    }

    // Check for existing user
    const existing = db
      .prepare("SELECT id FROM users WHERE email = ?")
      .get(body.email);
    if (existing) {
      return httpError(c, 409, "DUPLICATE", "A user with this email already exists");
    }

    const userId = randomUUID();
    const passwordHash = hashPassword(body.password);
    const now = nowEpoch();

    // First user becomes instance admin
    const userCount = (
      db.prepare("SELECT COUNT(*) as cnt FROM users").get() as { cnt: number }
    ).cnt;
    const isAdmin = userCount === 0 ? 1 : 0;

    db.prepare(
      "INSERT INTO users (id, email, name, password_hash, is_instance_admin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(userId, body.email, body.name, passwordHash, isAdmin, now, now);

    // Create session
    const sessionId = randomUUID();
    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const expiresAt = now + 30 * 24 * 60 * 60;

    db.prepare(
      "INSERT INTO sessions (id, user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(sessionId, userId, tokenHash, expiresAt, now);

    setSessionCookie(c, token, expiresAt);

    return c.json(
      {
          token,
          user: {
            id: userId,
            email: body.email,
            name: body.name,
            isInstanceAdmin: !!isAdmin,
          },
          companyIds: [],
          expiresAt,
        },
      201
    );
  });

  // POST /auth/sign-out — sign out
  app.post("/auth/sign-out", (c) => {
    const db = getSqlite();

    // Try to extract token from Authorization header
    const authHeader = c.req.header("Authorization");
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      const tokenHash = createHash("sha256").update(token).digest("hex");
      db.prepare("DELETE FROM sessions WHERE token = ?").run(tokenHash);
    }

    const cookies = c.req.header("Cookie") ?? "";
    const tokenMatch = cookies
      .split(";")
      .map((part: string) => part.trim())
      .find((part: string) => part.startsWith(`${SESSION_COOKIE_NAME}=`));
    if (tokenMatch) {
      const token = decodeURIComponent(tokenMatch.slice(`${SESSION_COOKIE_NAME}=`.length));
      const tokenHash = createHash("sha256").update(token).digest("hex");
      db.prepare("DELETE FROM sessions WHERE token = ?").run(tokenHash);
    }
    clearSessionCookie(c);

    return c.json({ signedOut: true });
  });

  // GET /auth/board-api-keys — list board API keys for the current actor
  app.get("/auth/board-api-keys", (c) => {
    const actor = requireBoardActor(c);
    if (!actor) {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const db = getSqlite();
    const hasUserId = tableColumns("board_api_keys").has("user_id");
    const isLocal = actor.id === "__local_board__";
    const userId = actor.userId ?? actor.id;
    let rows: any[] = [];

    if (!hasUserId || isLocal || !userId || userId.startsWith("__")) {
      rows = db
        .prepare(
          "SELECT id, name, key_prefix, created_at, revoked_at, NULL as user_id FROM board_api_keys ORDER BY created_at DESC",
        )
        .all() as any[];
    } else {
      rows = db
        .prepare(
          "SELECT id, name, key_prefix, created_at, revoked_at, user_id FROM board_api_keys WHERE user_id = ? OR user_id IS NULL ORDER BY created_at DESC",
        )
        .all(userId) as any[];
    }

    return c.json(rows.map((row) => ({
      id: row.id,
      name: row.name,
      keyPrefix: row.key_prefix,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
      userId: row.user_id ?? null,
    })));
  });

  // POST /auth/board-api-keys — create a board API key
  app.post("/auth/board-api-keys", async (c) => {
    const actor = requireBoardActor(c);
    if (!actor) {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const id = randomUUID();
    const token = `${BOARD_API_KEY_PREFIX}${randomBytes(32).toString("hex")}`;
    const keyHash = createHash("sha256").update(token).digest("hex");
    const keyPrefix = token.slice(0, 12);
    const now = nowEpoch();
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : "board-api-key";
    const hasUserId = tableColumns("board_api_keys").has("user_id");
    const userId = actor.userId ?? actor.id;
    const safeUserId =
      userId && !userId.startsWith("__")
        ? userId
        : null;

    if (hasUserId) {
      db.prepare(
        "INSERT INTO board_api_keys (id, name, key_hash, key_prefix, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(id, name, keyHash, keyPrefix, safeUserId, now);
    } else {
      db.prepare(
        "INSERT INTO board_api_keys (id, name, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(id, name, keyHash, keyPrefix, now);
    }

    return c.json(
      {
        id,
        name,
        keyPrefix,
        key: token,
        userId: safeUserId,
        createdAt: now,
      },
      201,
    );
  });

  // GET /auth/sessions — list active sessions for the current user
  app.get("/auth/sessions", (c) => {
    const actor = requireBoardActor(c);
    if (!actor) {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const userId = actor.userId ?? actor.id;
    if (!userId || userId.startsWith("__")) {
      return c.json([]);
    }

    const db = getSqlite();
    const now = nowEpoch();
    const rows = db
      .prepare(
        "SELECT id, user_id, created_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC",
      )
      .all(userId, now) as { id: string; user_id: string; created_at: number; expires_at: number }[];

    return c.json(rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    })));
  });

  // DELETE /auth/sessions/:id — revoke a specific session
  app.delete("/auth/sessions/:id", (c) => {
    const actor = requireBoardActor(c);
    if (!actor) {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const sessionId = c.req.param("id") as string;
    const userId = actor.userId ?? actor.id;
    const db = getSqlite();

    if (!userId || userId.startsWith("__")) {
      return httpError(c, 404, "NOT_FOUND", "Session not found");
    }

    const session = db
      .prepare("SELECT id FROM sessions WHERE id = ? AND user_id = ?")
      .get(sessionId, userId) as { id: string } | undefined;
    if (!session) {
      return httpError(c, 404, "NOT_FOUND", "Session not found");
    }

    db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    return c.body(null, 204);
  });

  // DELETE /auth/board-api-keys/:id — revoke a board API key
  app.delete("/auth/board-api-keys/:id", (c) => {
    const actor = requireBoardActor(c);
    if (!actor) {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const id = c.req.param("id") as string;
    const db = getSqlite();
    const key = db
      .prepare("SELECT id FROM board_api_keys WHERE id = ?")
      .get(id) as { id: string } | undefined;
    if (!key) {
      return httpError(c, 404, "NOT_FOUND", "Board API key not found");
    }

    db.prepare("UPDATE board_api_keys SET revoked_at = ? WHERE id = ?").run(nowEpoch(), id);
    return c.body(null, 204);
  });

  return app;
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  if (stored.startsWith("scrypt:")) {
    const [, salt, hashHex] = stored.split(":");
    if (!salt || !hashHex) return false;
    const expected = Buffer.from(hashHex, "hex");
    const actual = scryptSync(password, salt, expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
  const legacy = createHash("sha256").update(password).digest("hex");
  return legacy === stored;
}
