/**
 * Auth routes.
 */

import { Hono } from "hono";
import { randomUUID, createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { httpError, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import type { AppEnv } from "../types.js";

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

    return c.json({ signedOut: true });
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
