/**
 * Access control routes — invites and join requests.
 */

import { Hono } from "hono";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, httpError, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function accessRoutes() {
  const app = new Hono<AppEnv>();

  // POST /companies/:companyId/invites — create invite
  app.post(
    "/companies/:companyId/invites",
    companyScopeMiddleware(),
    async (c) => {
      const companyId = c.req.param("companyId") as string;
      const body = await c.req.json();
      const db = getSqlite();
      const actor = c.get("actor") as Actor;

      const id = randomUUID();
      const rawToken = randomBytes(32).toString("hex");
      const tokenHash = createHash("sha256").update(rawToken).digest("hex");
      const tokenPrefix = rawToken.slice(0, 8);
      const now = nowEpoch();
      const expiresAt = body.expiresAt ?? now + 7 * 24 * 60 * 60; // 7 days default

      db.prepare(
        `INSERT INTO invites (id, company_id, token_hash, token_prefix, type, allowed_join_types, message, default_grants, created_by_id, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        companyId,
        tokenHash,
        tokenPrefix,
        body.type ?? "company_join",
        body.allowedJoinTypes ?? "both",
        body.message ?? null,
        body.defaultGrants ? JSON.stringify(body.defaultGrants) : null,
        actor.id,
        now,
        expiresAt
      );

      return c.json(
        {
            id,
            companyId,
            token: rawToken,
            tokenPrefix,
            type: body.type ?? "company_join",
            allowedJoinTypes: body.allowedJoinTypes ?? "both",
            expiresAt,
            createdAt: now,
          },
        201
      );
    }
  );

  // GET /invites/:token — get invite info
  app.get("/invites/:token", (c) => {
    const token = c.req.param("token") as string;
    const db = getSqlite();

    const tokenHash = createHash("sha256").update(token).digest("hex");
    const invite = db
      .prepare("SELECT * FROM invites WHERE token_hash = ?")
      .get(tokenHash) as any;
    if (!invite) {
      return httpError(c, 404, "NOT_FOUND", "Invite not found");
    }

    if (invite.revoked_at) {
      return httpError(c, 410, "REVOKED", "This invite has been revoked");
    }
    if (invite.claimed_at) {
      return httpError(c, 410, "CLAIMED", "This invite has already been used");
    }
    if (invite.expires_at < nowEpoch()) {
      return httpError(c, 410, "EXPIRED", "This invite has expired");
    }

    // Get company info
    const company = db
      .prepare("SELECT id, name FROM companies WHERE id = ?")
      .get(invite.company_id) as any;

    return c.json({
        id: invite.id,
        companyId: invite.company_id,
        companyName: company?.name ?? null,
        type: invite.type,
        allowedJoinTypes: invite.allowed_join_types,
        message: invite.message,
        expiresAt: invite.expires_at,
      });
  });

  // POST /invites/:token/accept — accept invite
  app.post("/invites/:token/accept", (c) => {
    const token = c.req.param("token") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    if (!actor || actor.type === "none") {
      // Anonymous invite acceptance used to burn tokens without creating membership.
      return httpError(c, 401, "UNAUTHORIZED", "Authentication required");
    }

    const tokenHash = createHash("sha256").update(token).digest("hex");
    const invite = db
      .prepare("SELECT * FROM invites WHERE token_hash = ?")
      .get(tokenHash) as any;
    if (!invite) {
      return httpError(c, 404, "NOT_FOUND", "Invite not found");
    }

    if (invite.revoked_at) {
      return httpError(c, 410, "REVOKED", "This invite has been revoked");
    }
    if (invite.claimed_at) {
      return httpError(c, 410, "CLAIMED", "This invite has already been used");
    }
    if (invite.expires_at < nowEpoch()) {
      return httpError(c, 410, "EXPIRED", "This invite has expired");
    }

    const now = nowEpoch();

    const accept = db.transaction(() => {
      // Mark invite as claimed
      db.prepare("UPDATE invites SET claimed_at = ? WHERE id = ?").run(now, invite.id);

      // Create company membership
      if (actor.id && actor.id !== "__local_board__") {
        const existingMembership = db
          .prepare(
            "SELECT id FROM company_memberships WHERE company_id = ? AND user_id = ?"
          )
          .get(invite.company_id, actor.id);

        if (!existingMembership) {
          db.prepare(
            "INSERT INTO company_memberships (id, company_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)"
          ).run(randomUUID(), invite.company_id, actor.id, "member", now);
        }
      }
    });

    accept();

    return c.json({
        accepted: true,
        companyId: invite.company_id,
        inviteId: invite.id,
      });
  });

  // GET /companies/:companyId/join-requests — list
  app.get(
    "/companies/:companyId/join-requests",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const db = getSqlite();
      const status = c.req.query("status");

      let query = "SELECT * FROM join_requests WHERE company_id = ?";
      const params: any[] = [companyId];

      if (status) {
        query += " AND status = ?";
        params.push(status);
      }

      query += " ORDER BY created_at DESC";

      const rows = db.prepare(query).all(...params);
      return c.json(rows.map((r) => toJson(r)));
    }
  );

  // POST /companies/:companyId/join-requests/:id/approve — approve
  app.post(
    "/companies/:companyId/join-requests/:id/approve",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const id = c.req.param("id") as string;
      const db = getSqlite();
      const actor = c.get("actor") as Actor;

      const request = db
        .prepare(
          "SELECT * FROM join_requests WHERE id = ? AND company_id = ?"
        )
        .get(id, companyId) as any;
      if (!request) {
        return httpError(c, 404, "NOT_FOUND", "Join request not found");
      }

      if (request.status !== "pending") {
        return httpError(
          c,
          400,
          "INVALID_STATE",
          `Cannot approve request in '${request.status}' status`
        );
      }

      const now = nowEpoch();

      const approve = db.transaction(() => {
        db.prepare(
          "UPDATE join_requests SET status = 'approved', decided_by_id = ?, decided_at = ? WHERE id = ?"
        ).run(actor.id, now, id);

        // Create membership if user_id present
        if (request.user_id) {
          const existingMembership = db
            .prepare(
              "SELECT id FROM company_memberships WHERE company_id = ? AND user_id = ?"
            )
            .get(companyId, request.user_id);

          if (!existingMembership) {
            db.prepare(
              "INSERT INTO company_memberships (id, company_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)"
            ).run(randomUUID(), companyId, request.user_id, "member", now);
          }
        }
      });

      approve();

      const updated = db
        .prepare("SELECT * FROM join_requests WHERE id = ?")
        .get(id);
      return c.json(toJson(updated));
    }
  );

  // POST /companies/:companyId/join-requests/:id/reject — reject
  app.post(
    "/companies/:companyId/join-requests/:id/reject",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const id = c.req.param("id") as string;
      const db = getSqlite();
      const actor = c.get("actor") as Actor;

      const request = db
        .prepare(
          "SELECT * FROM join_requests WHERE id = ? AND company_id = ?"
        )
        .get(id, companyId) as any;
      if (!request) {
        return httpError(c, 404, "NOT_FOUND", "Join request not found");
      }

      if (request.status !== "pending") {
        return httpError(
          c,
          400,
          "INVALID_STATE",
          `Cannot reject request in '${request.status}' status`
        );
      }

      const now = nowEpoch();
      db.prepare(
        "UPDATE join_requests SET status = 'rejected', decided_by_id = ?, decided_at = ? WHERE id = ?"
      ).run(actor.id, now, id);

      const updated = db
        .prepare("SELECT * FROM join_requests WHERE id = ?")
        .get(id);
      return c.json(toJson(updated));
    }
  );

  return app;
}
