/**
 * Access control routes.
 *
 * Includes invites, join requests, permission grants, board claim, and CLI auth
 * challenge state transitions used by the compatibility UI and CLI flows.
 */

import { Hono } from "hono";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, httpError, nowEpoch, slugify } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import {
  actorHasCompanyPermission,
  isInstanceAdminUser,
  requireCompanyPermission,
  upsertUserCompanyMembership,
} from "../access-control.js";

const tableColumnCache = new Map<string, Set<string>>();

type InviteRecord = {
  id: string;
  company_id: string | null;
  token_hash: string;
  token_prefix: string;
  type: string;
  allowed_join_types: string;
  message: string | null;
  default_grants: string | null;
  created_by_id: string | null;
  created_at: number;
  expires_at: number;
  claimed_at: number | null;
  revoked_at: number | null;
};

type JoinRequestRecord = {
  id: string;
  company_id: string;
  status: string;
  user_id: string | null;
  request_type: string | null;
  agent_name: string | null;
  adapter_type: string | null;
  capabilities: string | null;
  agent_defaults_payload: string | null;
  api_key_claim_secret: string | null;
  api_key_claim_expires_at: number | null;
  claim_secret_consumed_at: number | null;
  created_agent_id: string | null;
  invite_id: string | null;
};

function tableColumns(table: string): Set<string> {
  const cached = tableColumnCache.get(table);
  if (cached) return cached;
  const rows = getSqlite().prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  const columns = new Set(rows.map((row) => row.name));
  tableColumnCache.set(table, columns);
  return columns;
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (!value) return null;
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function actorIsBoardWithUser(actor: Actor | undefined): actor is Actor {
  return !!actor && actor.type === "board" && !!actor.id && !actor.id.startsWith("__");
}

function findInviteByToken(token: string): InviteRecord | null {
  const invite = getSqlite()
    .prepare("SELECT * FROM invites WHERE token_hash = ?")
    .get(sha256(token)) as InviteRecord | undefined;
  return invite ?? null;
}

function inviteError(c: any, invite: InviteRecord | null) {
  if (!invite) return httpError(c, 404, "NOT_FOUND", "Invite not found");
  if (invite.revoked_at) return httpError(c, 410, "REVOKED", "This invite has been revoked");
  if (invite.claimed_at) return httpError(c, 410, "CLAIMED", "This invite has already been used");
  if (invite.expires_at < nowEpoch()) return httpError(c, 410, "EXPIRED", "This invite has expired");
  return null;
}

function allowJoinType(invite: InviteRecord, requestType: "human" | "agent"): boolean {
  if (invite.allowed_join_types === "both") return true;
  return invite.allowed_join_types === requestType;
}

function inviteSummary(invite: InviteRecord) {
  const company = invite.company_id
    ? getSqlite().prepare("SELECT id, name FROM companies WHERE id = ?").get(invite.company_id) as
      | { id: string; name: string }
      | undefined
    : undefined;
  return {
    id: invite.id,
    companyId: invite.company_id,
    companyName: company?.name ?? null,
    inviteType: invite.type ?? "company_join",
    allowedJoinTypes: invite.allowed_join_types ?? "both",
    inviteMessage: invite.message ?? null,
    expiresAt: invite.expires_at,
  };
}

function actorIp(c: any): string {
  return (
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
    ?? c.req.header("x-real-ip")
    ?? "unknown"
  );
}

function normalizeJoinRequest(row: any) {
  const response = toJson(row);
  if (!("requestType" in response)) {
    response.requestType = response.requestType ?? (response.userId ? "human" : "agent");
  }
  if (!("status" in response) || response.status === "pending") {
    response.status = "pending_approval";
  }
  return response;
}

function createAgentForJoinRequest(companyId: string, request: JoinRequestRecord, approvedBy: string | null) {
  const db = getSqlite();
  const id = randomUUID();
  const now = nowEpoch();
  const name = request.agent_name?.trim() || "Invited Agent";
  const baseKey = slugify(name) || "invited-agent";
  let urlKey = baseKey;
  let attempt = 0;
  while (attempt < 50) {
    const exists = db
      .prepare("SELECT id FROM agents WHERE company_id = ? AND url_key = ?")
      .get(companyId, urlKey) as { id: string } | undefined;
    if (!exists) break;
    attempt += 1;
    urlKey = `${baseKey}-${attempt}`;
  }

  db.prepare(
    `INSERT INTO agents (id, company_id, name, url_key, role, status, capabilities, runtime_type, runtime_config, permissions, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'general', 'active', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    companyId,
    name,
    urlKey,
    request.capabilities ?? "[]",
    request.adapter_type ?? "claude_local",
    JSON.stringify(parseJsonObject(request.agent_defaults_payload) ?? {}),
    JSON.stringify({ scopes: ["company:write"] }),
    JSON.stringify({ invitedBy: approvedBy }),
    now,
    now,
  );

  return id;
}

function parseClaimSecret(raw: unknown): string | null {
  return typeof raw === "string" && raw.trim().length >= 16 ? raw.trim() : null;
}

function hashMatches(stored: string | null, provided: string): boolean {
  if (!stored) return false;
  const providedHash = sha256(provided);
  return stored === provided || stored === providedHash;
}

function challengeStatus(rawStatus: string, expiresAt: number): "pending" | "approved" | "cancelled" | "expired" {
  if (rawStatus === "approved") return "approved";
  if (rawStatus === "denied" || rawStatus === "cancelled") return "cancelled";
  return expiresAt < nowEpoch() ? "expired" : "pending";
}

function challengeById(id: string) {
  return getSqlite()
    .prepare("SELECT * FROM cli_auth_challenges WHERE id = ?")
    .get(id) as Record<string, any> | undefined;
}

function challengeTokenValid(challenge: Record<string, any> | undefined, token: string): boolean {
  if (!challenge || !token) return false;
  return challenge.code === token || challenge.code === sha256(token);
}

function challengeCanApprove(challenge: Record<string, any>, actor: Actor | undefined): boolean {
  if (!actor || actor.type !== "board") return false;
  if (challengeStatus(challenge.status ?? "pending", Number(challenge.expires_at ?? 0)) !== "pending") {
    return false;
  }
  if (challenge.requested_access === "instance_admin_required") {
    if (actor.id === "__local_board__") return true;
    return !!(actor.id && !actor.id.startsWith("__") && isInstanceAdminUser(actor.id));
  }
  return true;
}

function normalizeRequestedAccess(value: unknown): "board" | "instance_admin_required" {
  return value === "instance_admin_required" ? "instance_admin_required" : "board";
}

function createInvite(
  companyId: string,
  actorId: string | null,
  body: Record<string, unknown>,
  defaults: Partial<{ allowedJoinTypes: string; type: string }> = {},
) {
  const db = getSqlite();
  const id = randomUUID();
  const token = randomBytes(32).toString("hex");
  const tokenHash = sha256(token);
  const now = nowEpoch();
  const expiresAt = Number(body.expiresAt) > now ? Number(body.expiresAt) : now + 7 * 24 * 60 * 60;
  const inviteType = typeof body.type === "string" ? body.type : (defaults.type ?? "company_join");
  const allowedJoinTypes = typeof body.allowedJoinTypes === "string"
    ? body.allowedJoinTypes
    : (defaults.allowedJoinTypes ?? "both");
  const message = typeof body.message === "string"
    ? body.message
    : (typeof body.agentMessage === "string" ? body.agentMessage : null);
  const defaultGrants = body.defaultGrants ?? body.defaultsPayload ?? null;

  db.prepare(
    `INSERT INTO invites (id, company_id, token_hash, token_prefix, type, allowed_join_types, message, default_grants, created_by_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    companyId,
    tokenHash,
    token.slice(0, 8),
    inviteType,
    allowedJoinTypes,
    message,
    defaultGrants ? JSON.stringify(defaultGrants) : null,
    actorId,
    now,
    expiresAt,
  );

  return {
    id,
    token,
    tokenPrefix: token.slice(0, 8),
    inviteUrl: `/invite/${token}`,
    companyId,
    inviteType,
    allowedJoinTypes,
    inviteMessage: message,
    expiresAt,
    createdAt: now,
  };
}

export function accessRoutes() {
  const app = new Hono<AppEnv>();

  // POST /companies/:companyId/invites — create invite
  app.post("/companies/:companyId/invites", companyScopeMiddleware(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const actor = c.get("actor") as Actor;
    const permissionError = requireCompanyPermission(c, actor, companyId, "users:invite");
    if (permissionError) return permissionError;

    const invite = createInvite(companyId, actor.id, await c.req.json().catch(() => ({})));
    return c.json(invite, 201);
  });

  // POST /companies/:companyId/openclaw/invite-prompt — compatibility alias
  app.post("/companies/:companyId/openclaw/invite-prompt", companyScopeMiddleware(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const actor = c.get("actor") as Actor;
    const permissionError = requireCompanyPermission(c, actor, companyId, "users:invite");
    if (permissionError) return permissionError;

    const invite = createInvite(
      companyId,
      actor.id,
      await c.req.json().catch(() => ({})),
      { allowedJoinTypes: "agent", type: "company_join" },
    );
    return c.json(invite, 201);
  });

  // GET /invites/:token — get invite info
  app.get("/invites/:token", (c) => {
    const token = c.req.param("token") as string;
    const invite = findInviteByToken(token);
    const error = inviteError(c, invite);
    if (error) return error;
    return c.json(inviteSummary(invite!));
  });

  // GET /invites/:token/onboarding — onboarding payload for invite landing
  app.get("/invites/:token/onboarding", (c) => {
    const token = c.req.param("token") as string;
    const invite = findInviteByToken(token);
    const error = inviteError(c, invite);
    if (error) return error;

    const summary = inviteSummary(invite!);
    return c.json({
      invite: summary,
      onboarding: {
        inviteMessage: summary.inviteMessage,
        connectivity: {
          guidance: "Use the generated claim secret from the join request response to claim the agent API key after approval.",
          connectionCandidates: [],
        },
        textInstructions: {},
      },
    });
  });

  // POST /invites/:token/accept — accept invite and create join request transition
  app.post("/invites/:token/accept", async (c) => {
    const token = c.req.param("token") as string;
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const actor = c.get("actor") as Actor | undefined;
    const db = getSqlite();
    const invite = findInviteByToken(token);
    const error = inviteError(c, invite);
    if (error) return error;

    const requestType = body.requestType === "agent"
      ? "agent"
      : body.requestType === "human"
        ? "human"
        : (actor && actor.type !== "none" ? "human" : "agent");

    if (!allowJoinType(invite!, requestType)) {
      return httpError(c, 400, "VALIDATION", "Invite does not allow this join type");
    }

    const now = nowEpoch();
    const markClaimed = db.prepare("UPDATE invites SET claimed_at = ? WHERE id = ?");

    if (invite!.type === "bootstrap_ceo") {
      if (!actorIsBoardWithUser(actor)) {
        return httpError(c, 401, "UNAUTHORIZED", "Authentication required");
      }
      const tx = db.transaction(() => {
        markClaimed.run(now, invite!.id);
        db.prepare("UPDATE users SET is_instance_admin = 1, updated_at = ? WHERE id = ?").run(now, actor.id);
      });
      tx();
      return c.json({ bootstrapAccepted: true, userId: actor.id });
    }

    if (requestType === "human" && !actorIsBoardWithUser(actor)) {
      return httpError(c, 401, "UNAUTHORIZED", "Authentication required");
    }

    const joinRequestId = randomUUID();
    const claimSecret = requestType === "agent" ? randomBytes(24).toString("hex") : null;
    const claimSecretHash = claimSecret ? sha256(claimSecret) : null;
    const claimExpiresAt = claimSecret ? now + 7 * 24 * 60 * 60 : null;
    const requestIp = actorIp(c);
    const requestingUserId = requestType === "human" ? actor?.id ?? null : null;
    const requestEmail = actorIsBoardWithUser(actor)
      ? (
        db.prepare("SELECT email FROM users WHERE id = ?").get(actor.id) as { email: string } | undefined
      )?.email ?? null
      : null;

    const tx = db.transaction(() => {
      markClaimed.run(now, invite!.id);
      db.prepare(
        `INSERT INTO join_requests
        (id, company_id, invite_id, request_type, status, request_ip, user_id, request_email_snapshot, agent_name, adapter_type, capabilities, agent_defaults_payload, api_key_claim_secret, api_key_claim_expires_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'pending_approval', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        joinRequestId,
        invite!.company_id,
        invite!.id,
        requestType,
        requestIp,
        requestingUserId,
        requestEmail,
        requestType === "agent" ? (typeof body.agentName === "string" ? body.agentName : null) : null,
        requestType === "agent" ? (typeof body.adapterType === "string" ? body.adapterType : null) : null,
        requestType === "agent" && typeof body.capabilities === "string" ? body.capabilities : null,
        requestType === "agent" && body.agentDefaultsPayload ? JSON.stringify(body.agentDefaultsPayload) : null,
        claimSecretHash,
        claimExpiresAt,
        now,
        now,
      );
    });
    tx();

    const created = db
      .prepare("SELECT * FROM join_requests WHERE id = ?")
      .get(joinRequestId);
    const payload = normalizeJoinRequest(created);
    if (requestType === "agent" && claimSecret) {
      payload.claimSecret = claimSecret;
      payload.claimApiKeyPath = `/join-requests/${joinRequestId}/claim-api-key`;
    }
    return c.json(payload);
  });

  // GET /companies/:companyId/join-requests — list join requests
  app.get("/companies/:companyId/join-requests", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const actor = c.get("actor") as Actor;
    const permissionError = requireCompanyPermission(c, actor, companyId, "joins:approve");
    if (permissionError) return permissionError;

    const status = c.req.query("status");
    const requestType = c.req.query("requestType");

    const clauses = ["company_id = ?"];
    const params: any[] = [companyId];
    if (status) {
      clauses.push("(status = ? OR (? = 'pending_approval' AND status = 'pending'))");
      params.push(status, status);
    }
    if (requestType) {
      clauses.push("(request_type = ? OR (? = 'human' AND request_type IS NULL AND user_id IS NOT NULL))");
      params.push(requestType, requestType);
    }
    const rows = getSqlite()
      .prepare(`SELECT * FROM join_requests WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC`)
      .all(...params);
    return c.json(rows.map((row) => normalizeJoinRequest(row)));
  });

  // POST /companies/:companyId/join-requests/:id/approve — approve join request
  app.post("/companies/:companyId/join-requests/:id/approve", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const actor = c.get("actor") as Actor;
    const permissionError = requireCompanyPermission(c, actor, companyId, "joins:approve");
    if (permissionError) return permissionError;

    const db = getSqlite();
    const request = db
      .prepare("SELECT * FROM join_requests WHERE id = ? AND company_id = ?")
      .get(id, companyId) as JoinRequestRecord | undefined;
    if (!request) {
      return httpError(c, 404, "NOT_FOUND", "Join request not found");
    }

    const normalizedStatus = request.status === "pending" ? "pending_approval" : request.status;
    if (normalizedStatus !== "pending_approval") {
      return httpError(c, 400, "INVALID_STATE", `Cannot approve request in '${request.status}' status`);
    }

    const now = nowEpoch();
    const tx = db.transaction(() => {
      let createdAgentId = request.created_agent_id;
      const requestType = request.request_type ?? (request.user_id ? "human" : "agent");

      if (request.user_id) {
        upsertUserCompanyMembership(companyId, request.user_id, "member", db);
      } else if (requestType === "agent") {
        createdAgentId = createAgentForJoinRequest(companyId, request, actor.id);
      }

      db.prepare(
        `UPDATE join_requests
         SET status = 'approved',
             created_agent_id = COALESCE(created_agent_id, ?),
             approved_by_user_id = ?,
             approved_at = ?,
             decided_by_id = ?,
             decided_at = ?,
             updated_at = ?
         WHERE id = ?`,
      ).run(createdAgentId, actor.id, now, actor.id, now, now, id);
    });
    tx();

    const updated = db
      .prepare("SELECT * FROM join_requests WHERE id = ?")
      .get(id);
    return c.json(normalizeJoinRequest(updated));
  });

  // POST /companies/:companyId/join-requests/:id/reject — reject join request
  app.post("/companies/:companyId/join-requests/:id/reject", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const actor = c.get("actor") as Actor;
    const permissionError = requireCompanyPermission(c, actor, companyId, "joins:approve");
    if (permissionError) return permissionError;

    const db = getSqlite();
    const request = db
      .prepare("SELECT * FROM join_requests WHERE id = ? AND company_id = ?")
      .get(id, companyId) as JoinRequestRecord | undefined;
    if (!request) {
      return httpError(c, 404, "NOT_FOUND", "Join request not found");
    }

    const normalizedStatus = request.status === "pending" ? "pending_approval" : request.status;
    if (normalizedStatus !== "pending_approval") {
      return httpError(c, 400, "INVALID_STATE", `Cannot reject request in '${request.status}' status`);
    }

    const now = nowEpoch();
    db.prepare(
      `UPDATE join_requests
       SET status = 'rejected', rejected_by_user_id = ?, rejected_at = ?, decided_by_id = ?, decided_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(actor.id, now, actor.id, now, now, id);

    const updated = db
      .prepare("SELECT * FROM join_requests WHERE id = ?")
      .get(id);
    return c.json(normalizeJoinRequest(updated));
  });

  // POST /join-requests/:id/claim-api-key — one-time API key claim for approved agent join requests
  app.post("/join-requests/:id/claim-api-key", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const claimSecret = parseClaimSecret(body.claimSecret);
    if (!claimSecret) return httpError(c, 400, "VALIDATION", "claimSecret is required");

    const db = getSqlite();
    const request = db
      .prepare("SELECT * FROM join_requests WHERE id = ?")
      .get(id) as JoinRequestRecord | undefined;
    if (!request) return httpError(c, 404, "NOT_FOUND", "Join request not found");
    if (request.status !== "approved") {
      return httpError(c, 409, "INVALID_STATE", "Join request is not approved");
    }
    if (!request.created_agent_id) {
      return httpError(c, 409, "NOT_READY", "No agent key is available for this request");
    }
    if (request.claim_secret_consumed_at) {
      return httpError(c, 410, "CLAIMED", "Claim secret has already been used");
    }
    if (request.api_key_claim_expires_at && request.api_key_claim_expires_at < nowEpoch()) {
      return httpError(c, 410, "EXPIRED", "Claim secret has expired");
    }
    if (!hashMatches(request.api_key_claim_secret, claimSecret)) {
      return httpError(c, 401, "INVALID_SECRET", "Invalid claim secret");
    }

    const agent = db
      .prepare("SELECT id, status FROM agents WHERE id = ? AND company_id = ?")
      .get(request.created_agent_id, request.company_id) as { id: string; status: string } | undefined;
    if (!agent) {
      return httpError(c, 409, "NOT_READY", "No agent key is available for this request");
    }
    if (agent.status === "pending_approval" || agent.status === "terminated") {
      return httpError(c, 409, "INVALID_STATE", "Agent is not eligible for API key authentication");
    }

    const keyId = randomUUID();
    const token = `pcp_${randomBytes(32).toString("hex")}`;
    const keyHash = sha256(token);
    const now = nowEpoch();
    const scopes = JSON.stringify(["company:write"]);

    const tx = db.transaction(() => {
      if (tableColumns("agent_api_keys").has("scopes")) {
        db.prepare(
          "INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(keyId, agent.id, request.company_id, "join-claim", keyHash, token.slice(0, 12), scopes, now);
      } else {
        db.prepare(
          "INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).run(keyId, agent.id, request.company_id, "join-claim", keyHash, token.slice(0, 12), now);
      }
      db.prepare(
        "UPDATE join_requests SET claim_secret_consumed_at = ?, updated_at = ? WHERE id = ?",
      ).run(now, now, id);
    });
    tx();

    return c.json({
      keyId,
      token,
      agentId: agent.id,
      createdAt: now,
    });
  });

  // GET /companies/:companyId/permissions/:principalType/:principalId — list permission grants
  app.get("/companies/:companyId/permissions/:principalType/:principalId", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const principalType = c.req.param("principalType");
    const principalId = c.req.param("principalId");
    if (principalType !== "user" && principalType !== "agent") {
      return httpError(c, 400, "VALIDATION", "principalType must be user or agent");
    }

    const actor = c.get("actor") as Actor;
    if (
      actor.type !== "board"
      && !actorHasCompanyPermission(actor, companyId, "users:manage_permissions")
    ) {
      return httpError(c, 403, "FORBIDDEN", "Permission management requires board access");
    }

    const rows = getSqlite()
      .prepare(
        "SELECT id, company_id, principal_type, principal_id, permission_key, scope, granted_by_user_id, created_at, updated_at FROM permission_grants WHERE company_id = ? AND principal_type = ? AND principal_id = ? ORDER BY created_at DESC",
      )
      .all(companyId, principalType, principalId);
    return c.json(rows.map((row) => toJson(row)));
  });

  // POST /companies/:companyId/permissions/:principalType/:principalId — add or replace a permission grant
  app.post("/companies/:companyId/permissions/:principalType/:principalId", companyScopeMiddleware(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const principalType = c.req.param("principalType");
    const principalId = c.req.param("principalId");
    if (principalType !== "user" && principalType !== "agent") {
      return httpError(c, 400, "VALIDATION", "principalType must be user or agent");
    }

    const actor = c.get("actor") as Actor;
    if (
      actor.type !== "board"
      && !actorHasCompanyPermission(actor, companyId, "users:manage_permissions")
    ) {
      return httpError(c, 403, "FORBIDDEN", "Permission management requires board access");
    }

    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const permissionKey = typeof body.permissionKey === "string" ? body.permissionKey.trim() : "";
    if (!permissionKey) {
      return httpError(c, 400, "VALIDATION", "permissionKey is required");
    }

    const now = nowEpoch();
    const db = getSqlite();
    const existing = db
      .prepare(
        "SELECT id FROM permission_grants WHERE company_id = ? AND principal_type = ? AND principal_id = ? AND permission_key = ?",
      )
      .get(companyId, principalType, principalId, permissionKey) as { id: string } | undefined;

    if (existing) {
      db.prepare(
        "UPDATE permission_grants SET scope = ?, granted_by_user_id = ?, updated_at = ? WHERE id = ?",
      ).run(body.scope ? JSON.stringify(body.scope) : null, actor.id, now, existing.id);
    } else {
      db.prepare(
        "INSERT INTO permission_grants (id, company_id, principal_type, principal_id, permission_key, scope, granted_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        randomUUID(),
        companyId,
        principalType,
        principalId,
        permissionKey,
        body.scope ? JSON.stringify(body.scope) : null,
        actor.id,
        now,
        now,
      );
    }

    const rows = db
      .prepare(
        "SELECT id, company_id, principal_type, principal_id, permission_key, scope, granted_by_user_id, created_at, updated_at FROM permission_grants WHERE company_id = ? AND principal_type = ? AND principal_id = ? AND permission_key = ? LIMIT 1",
      )
      .all(companyId, principalType, principalId, permissionKey);
    return c.json(rows.map((row) => toJson(row))[0] ?? null, 201);
  });

  // POST /board-claim — create a board claim challenge
  app.post("/board-claim", async (c) => {
    const actor = c.get("actor") as Actor | undefined;
    if (!actor || actor.type !== "board") {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const expiresInSec = Number.isFinite(Number(body.expiresInSec))
      ? Math.max(60, Math.min(24 * 60 * 60, Number(body.expiresInSec)))
      : 15 * 60;
    const now = nowEpoch();
    const token = randomBytes(32).toString("hex");
    const code = randomBytes(8).toString("hex");
    const id = randomUUID();

    getSqlite().prepare(
      "INSERT INTO board_claim_challenges (id, token_hash, code_hash, status, created_at, expires_at) VALUES (?, ?, ?, 'available', ?, ?)",
    ).run(id, sha256(token), sha256(code), now, now + expiresInSec);

    return c.json(
      {
        id,
        token,
        code,
        status: "available",
        expiresAt: now + expiresInSec,
        claimUrl: `/board-claim/${token}?code=${encodeURIComponent(code)}`,
      },
      201,
    );
  });

  // GET /board-claim/:token — read board claim challenge status
  app.get("/board-claim/:token", (c) => {
    const token = c.req.param("token") as string;
    const code = c.req.query("code") ?? "";
    const actor = c.get("actor") as Actor | undefined;
    const row = getSqlite()
      .prepare("SELECT * FROM board_claim_challenges WHERE token_hash = ?")
      .get(sha256(token)) as Record<string, any> | undefined;
    if (!row) return httpError(c, 404, "NOT_FOUND", "Board claim challenge not found");

    if (!code || row.code_hash !== sha256(code)) {
      return httpError(c, 404, "NOT_FOUND", "Board claim challenge not found");
    }

    const status = row.status === "claimed"
      ? "claimed"
      : Number(row.expires_at) < nowEpoch()
        ? "expired"
        : "available";
    return c.json({
      status,
      requiresSignIn: !actor || actor.type === "none",
      expiresAt: row.expires_at ?? null,
      claimedByUserId: row.claimed_by_user_id ?? null,
    });
  });

  // POST /board-claim/:token/claim — claim board ownership
  app.post("/board-claim/:token/claim", async (c) => {
    const token = c.req.param("token") as string;
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const code = typeof body.code === "string" && body.code.trim().length > 0
      ? body.code.trim()
      : (c.req.query("code") ?? "").trim();
    if (!code) return httpError(c, 400, "VALIDATION", "code is required");

    const actor = c.get("actor") as Actor | undefined;
    if (!actorIsBoardWithUser(actor)) {
      return httpError(c, 401, "UNAUTHORIZED", "Sign in required");
    }

    const db = getSqlite();
    const row = db
      .prepare("SELECT * FROM board_claim_challenges WHERE token_hash = ?")
      .get(sha256(token)) as Record<string, any> | undefined;
    if (!row || row.code_hash !== sha256(code)) {
      return httpError(c, 404, "NOT_FOUND", "Board claim challenge not found");
    }
    if (row.status === "claimed") {
      return c.json({ claimed: true, userId: row.claimed_by_user_id });
    }
    if (Number(row.expires_at) < nowEpoch()) {
      return httpError(c, 410, "EXPIRED", "Board claim challenge has expired");
    }

    const now = nowEpoch();
    const tx = db.transaction(() => {
      db.prepare(
        "UPDATE board_claim_challenges SET status = 'claimed', claimed_by_user_id = ?, claimed_at = ? WHERE id = ?",
      ).run(actor.id, now, row.id);
      db.prepare("UPDATE users SET is_instance_admin = 1, updated_at = ? WHERE id = ?").run(now, actor.id);
    });
    tx();

    return c.json({ claimed: true, userId: actor.id });
  });

  // POST /cli-auth/challenges — create a CLI auth challenge
  app.post("/cli-auth/challenges", async (c) => {
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const command = typeof body.command === "string" && body.command.trim().length > 0
      ? body.command.trim()
      : "paperclip auth";
    const clientName = typeof body.clientName === "string" ? body.clientName : null;
    const requestedAccess = normalizeRequestedAccess(body.requestedAccess);
    const requestedCompanyId = typeof body.requestedCompanyId === "string" ? body.requestedCompanyId : null;
    const id = randomUUID();
    const token = randomBytes(24).toString("hex");
    const now = nowEpoch();
    const expiresAt = now + 10 * 60;

    getSqlite().prepare(
      `INSERT INTO cli_auth_challenges
       (id, code, status, user_id, created_at, expires_at, command, client_name, requested_access, requested_company_id)
       VALUES (?, ?, 'pending', NULL, ?, ?, ?, ?, ?, ?)`,
    ).run(id, sha256(token), now, expiresAt, command, clientName, requestedAccess, requestedCompanyId);

    return c.json(
      {
        id,
        token,
        status: "pending",
        expiresAt,
        url: `/cli-auth/${id}?token=${encodeURIComponent(token)}`,
      },
      201,
    );
  });

  // GET /cli-auth/challenges/:id — challenge status for browser approval view
  app.get("/cli-auth/challenges/:id", (c) => {
    const id = c.req.param("id") as string;
    const token = (c.req.query("token") ?? "").trim();
    const challenge = challengeById(id);
    if (!challenge || !challengeTokenValid(challenge, token)) {
      return httpError(c, 404, "NOT_FOUND", "CLI auth challenge not found");
    }

    const actor = c.get("actor") as Actor | undefined;
    const status = challengeStatus(challenge.status ?? "pending", Number(challenge.expires_at ?? 0));
    const company = challenge.requested_company_id
      ? getSqlite().prepare("SELECT name FROM companies WHERE id = ?").get(challenge.requested_company_id) as
        | { name: string }
        | undefined
      : undefined;
    const approvedByUser = challenge.user_id
      ? getSqlite().prepare("SELECT id, name, email FROM users WHERE id = ?").get(challenge.user_id) as
        | { id: string; name: string; email: string }
        | undefined
      : undefined;

    return c.json({
      id,
      status,
      command: challenge.command ?? "paperclip auth",
      clientName: challenge.client_name ?? null,
      requestedAccess: challenge.requested_access ?? "board",
      requestedCompanyId: challenge.requested_company_id ?? null,
      requestedCompanyName: company?.name ?? null,
      approvedAt: challenge.approved_at ?? null,
      cancelledAt: challenge.cancelled_at ?? null,
      expiresAt: challenge.expires_at,
      approvedByUser: approvedByUser ?? null,
      requiresSignIn: !actor || actor.type === "none",
      canApprove: challengeCanApprove(challenge, actor),
      currentUserId: actor?.id ?? null,
    });
  });

  // POST /cli-auth/challenges/:id/approve — approve challenge
  app.post("/cli-auth/challenges/:id/approve", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const token = typeof body.token === "string" ? body.token : "";
    const challenge = challengeById(id);
    if (!challenge || !challengeTokenValid(challenge, token)) {
      return httpError(c, 404, "NOT_FOUND", "CLI auth challenge not found");
    }

    const actor = c.get("actor") as Actor | undefined;
    if (!challengeCanApprove(challenge, actor)) {
      return httpError(c, 403, "FORBIDDEN", "Challenge cannot be approved by this actor");
    }

    const status = challengeStatus(challenge.status ?? "pending", Number(challenge.expires_at ?? 0));
    if (status !== "pending") {
      return httpError(c, 409, "INVALID_STATE", `Challenge is ${status}`);
    }

    const now = nowEpoch();
    getSqlite().prepare(
      "UPDATE cli_auth_challenges SET status = 'approved', user_id = ?, approved_at = ? WHERE id = ?",
    ).run(actor?.id ?? null, now, id);

    return c.json({
      approved: true,
      status: "approved",
      userId: actor?.id ?? null,
      keyId: null,
      expiresAt: challenge.expires_at,
    });
  });

  // POST /cli-auth/challenges/:id/cancel — cancel challenge
  app.post("/cli-auth/challenges/:id/cancel", async (c) => {
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const token = typeof body.token === "string" ? body.token : "";
    const challenge = challengeById(id);
    if (!challenge || !challengeTokenValid(challenge, token)) {
      return httpError(c, 404, "NOT_FOUND", "CLI auth challenge not found");
    }

    const now = nowEpoch();
    getSqlite().prepare(
      "UPDATE cli_auth_challenges SET status = 'denied', cancelled_at = ? WHERE id = ?",
    ).run(now, id);
    return c.json({ cancelled: true, status: "cancelled" });
  });

  return app;
}
