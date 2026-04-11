/**
 * Agent CRUD routes.
 */

import { Hono, type Context } from "hono";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import type { ServerConfig } from "../../config.js";
import { getSqlite } from "../../domain/db/client.js";
import {
  toJson,
  enrichRow,
  httpError,
  paginate,
  nowEpoch,
  epochToIso,
  slugify,
  canActorAccessCompany,
} from "../helpers.js";
import { requireAuth, requireBoard, type Actor, workflowAuthFromActor } from "../middleware/auth.js";
import { requireCompanyPermission } from "../access-control.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import {
  publishActivityLogged,
  publishAgentStatus,
  publishRunQueued,
  publishRunStatus,
} from "../../events/live-events.js";
import { heartbeatRunIdFromWakeupRequest, wakeupDrainRunId } from "../../workflows/ids.js";
import { ensureHeartbeatRunQueued } from "../../workflows/run-finalizers.js";
import { startWorkflowRun } from "../../workflows/run-service.js";
import {
  AgentInstructionServiceError,
  agentInstructionService,
} from "../../domain/services/agent-instruction-service.js";
import {
  clearAgentMemory,
  listAgentMemoryFacts,
  searchAgentMemory,
  setAgentMemoryFact,
} from "../../agents/memory.js";
import { createLocalAgentJwt } from "../local-agent-jwt.js";

type HeartbeatSource = "timer" | "assignment" | "on_demand" | "automation";
const tableColumnCache = new Map<string, Set<string>>();

function tableColumns(table: string): Set<string> {
  const cached = tableColumnCache.get(table);
  if (cached) return cached;
  const rows = getSqlite().prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  const columns = new Set(rows.map((row) => row.name));
  tableColumnCache.set(table, columns);
  return columns;
}

function parseStringScopes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((scope): scope is string => typeof scope === "string" && scope.trim().length > 0)
    .map((scope) => scope.trim());
}

function deriveAgentScopes(agentPermissions: unknown): string[] {
  if (typeof agentPermissions !== "string" || agentPermissions.trim().length === 0) return [];
  try {
    const parsed = JSON.parse(agentPermissions) as Record<string, unknown>;
    const scopes = parseStringScopes(parsed.scopes);
    return [...new Set(scopes)];
  } catch {
    return [];
  }
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snapshotField(snapshot: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(snapshot, key)) return snapshot[key];
  }
  return undefined;
}

function insertAvailable(table: string, values: Record<string, unknown>) {
  const columns = tableColumns(table);
  const keys = Object.keys(values).filter((key) => columns.has(key));
  if (keys.length === 0) return;
  const placeholders = keys.map(() => "?").join(", ");
  const runValues = keys.map((key) => values[key] as any);
  getSqlite()
    .prepare(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${placeholders})`)
    .run(...runValues);
}

export function agentRoutes(config: ServerConfig) {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list agents
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const status = c.req.query("status");

    let rows: any[];
    if (status) {
      rows = db
        .prepare(
          "SELECT * FROM agents WHERE company_id = ? AND status = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
        )
        .all(companyId, status, limit, offset);
    } else {
      rows = db
        .prepare(
          "SELECT * FROM agents WHERE company_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
        )
        .all(companyId, limit, offset);
    }

    return c.json(rows.map((r) => toJson(enrichRow(r, "agent"))));
  });

  // POST / — create agent
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (actor.type !== "board") {
      const permissionError = requireCompanyPermission(c, actor, companyId, "agents:create", db);
      if (permissionError) return permissionError;
    }

    if (!body.name) {
      return httpError(c, 400, "VALIDATION", "name is required");
    }

    // Generate unique urlKey
    let urlKey = slugify(body.name);
    const existingKey = db
      .prepare("SELECT id FROM agents WHERE company_id = ? AND url_key = ?")
      .get(companyId, urlKey);
    if (existingKey) {
      urlKey = `${urlKey}-${randomUUID().slice(0, 6)}`;
    }

    // Validate reportsTo — no cycles
    if (body.reportsTo) {
      const parent = db
        .prepare("SELECT id, reports_to FROM agents WHERE id = ? AND company_id = ?")
        .get(body.reportsTo, companyId) as { id: string; reports_to: string | null } | undefined;
      if (!parent) {
        return httpError(c, 400, "VALIDATION", "reportsTo agent not found in this company");
      }
    }

    const id = randomUUID();
    const now = nowEpoch();
    const adapterType = body.adapterType ?? body.runtimeType ?? "claude_local";
    const adapterConfig = body.adapterConfig ?? body.runtimeConfig ?? {};
    const budgetMonthlyCents = body.budgetMonthlyCents ?? body.monthlyBudget ?? null;

    db.prepare(
      `INSERT INTO agents (id, company_id, name, url_key, role, title, icon, status, reports_to, capabilities, runtime_type, runtime_config, monthly_budget, current_month_spend, permissions, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
    ).run(
      id,
      companyId,
      body.name,
      urlKey,
      body.role ?? "general",
      body.title ?? null,
      body.icon ?? null,
      body.reportsTo ?? null,
      body.capabilities ? JSON.stringify(body.capabilities) : "[]",
      adapterType,
      JSON.stringify(adapterConfig),
      budgetMonthlyCents,
      body.permissions ? JSON.stringify(body.permissions) : "{}",
      body.metadata ? JSON.stringify(body.metadata) : "{}",
      now,
      now
    );

    agentInstructionService.ensureDefaultBundle(companyId, id, {
      instanceDir: config.instanceDir,
    });

    const row = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as any;
    publishAgentActivity(companyId, c.get("actor") as Actor, "agent.created", row);
    return c.json(toJson(enrichRow(row, "agent")), 201);
  });

  // GET /:id — get agent detail
  app.get("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }

    // Include runtime state: last run, active session
    const lastRun = db
      .prepare(
        "SELECT * FROM heartbeat_runs WHERE agent_id = ? AND company_id = ? ORDER BY created_at DESC LIMIT 1"
      )
      .get(id, companyId);

    const activeSessions = db
      .prepare(
        "SELECT * FROM agent_task_sessions WHERE agent_id = ? AND company_id = ? ORDER BY updated_at DESC LIMIT 5"
      )
      .all(id, companyId);

    const enriched = enrichRow(row, "agent") as any;
    enriched._lastRun = lastRun ? toJson(enrichRow(lastRun, "heartbeatRun")) : null;
    enriched._activeSessions = activeSessions.map((s) => toJson(enrichRow(s, "agentTaskSession")));

    return c.json(toJson(enriched));
  });

  // GET /:id/memory/search?q=... — semantic search agent memory
  app.get("/:id/memory/search", (c) => {
    return searchAgentMemoryRoute(c, c.req.param("companyId") as string);
  });

  // GET /:id/memory — list working memory facts
  app.get("/:id/memory", (c) => {
    return listAgentMemoryRoute(c, c.req.param("companyId") as string);
  });

  // POST /:id/memory — create/update working memory facts
  app.post("/:id/memory", (c) => {
    return saveAgentMemoryRoute(c, c.req.param("companyId") as string);
  });

  // DELETE /:id/memory — clear agent memory
  app.delete("/:id/memory", (c) => {
    return clearAgentMemoryRoute(c, c.req.param("companyId") as string);
  });

  // PATCH /:id — update agent
  app.patch("/:id", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }

    const allowedFields: Record<string, string> = {
      name: "name",
      role: "role",
      title: "title",
      icon: "icon",
      reportsTo: "reports_to",
      runtimeType: "runtime_type",
      monthlyBudget: "monthly_budget",
    };
    const jsonFields: Record<string, string> = {
      capabilities: "capabilities",
      runtimeConfig: "runtime_config",
      permissions: "permissions",
      metadata: "metadata",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    const patch = { ...body };
    if ("adapterType" in body && !("runtimeType" in patch)) {
      patch.runtimeType = body.adapterType;
    }
    if ("adapterConfig" in body && !("runtimeConfig" in patch)) {
      patch.runtimeConfig = body.adapterConfig;
    }
    if ("budgetMonthlyCents" in body && !("monthlyBudget" in patch)) {
      patch.monthlyBudget = body.budgetMonthlyCents;
    }
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in patch) {
        sets.push(`${snake} = ?`);
        vals.push(patch[camel]);
      }
    }
    for (const [camel, snake] of Object.entries(jsonFields)) {
      if (camel in patch) {
        sets.push(`${snake} = ?`);
        vals.push(JSON.stringify(patch[camel]));
      }
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    // Save config revision
    const currentAgent = existing as any;
    db.prepare(
      `INSERT INTO agent_config_revisions (id, agent_id, company_id, config, changed_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      randomUUID(),
      id,
      companyId,
      JSON.stringify({
        name: currentAgent.name,
        role: currentAgent.role,
        runtime_config: currentAgent.runtime_config,
        capabilities: currentAgent.capabilities,
        permissions: currentAgent.permissions,
      }),
      (c.get("actor") as Actor)?.id ?? null,
      nowEpoch()
    );

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);
    vals.push(companyId);

    db.prepare(
      `UPDATE agents SET ${sets.join(", ")} WHERE id = ? AND company_id = ?`
    ).run(...vals);

    const row = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as any;
    publishAgentActivity(companyId, c.get("actor") as Actor, "agent.updated", row, {
      fields: Object.keys(body),
    });
    return c.json(toJson(enrichRow(row, "agent")));
  });

  // POST /:id/pause — pause agent
  app.post("/:id/pause", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }
    if (existing.status === "terminated") {
      return httpError(c, 400, "INVALID_STATE", "Cannot pause a terminated agent");
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE agents SET status = 'paused', pause_reason = ?, paused_at = ?, updated_at = ? WHERE id = ?"
    ).run(body.reason ?? null, now, now, id);

    const row = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as any;
    publishAgentStatusChange(companyId, row, existing.status);
    publishAgentActivity(companyId, c.get("actor") as Actor, "agent.status_changed", row, {
      previousStatus: existing.status,
      reason: body.reason ?? null,
    });
    return c.json(toJson(enrichRow(row, "agent")));
  });

  // POST /:id/resume — resume agent
  app.post("/:id/resume", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }
    if (existing.status !== "paused") {
      return httpError(c, 400, "INVALID_STATE", "Agent is not paused");
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE agents SET status = 'active', pause_reason = NULL, paused_at = NULL, updated_at = ? WHERE id = ?"
    ).run(now, id);

    const row = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as any;
    publishAgentStatusChange(companyId, row, existing.status);
    publishAgentActivity(companyId, c.get("actor") as Actor, "agent.status_changed", row, {
      previousStatus: existing.status,
    });
    return c.json(toJson(enrichRow(row, "agent")));
  });

  // POST /:id/terminate — terminate agent (irreversible)
  app.post("/:id/terminate", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }
    if (existing.status === "terminated") {
      return httpError(c, 400, "INVALID_STATE", "Agent is already terminated");
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE agents SET status = 'terminated', updated_at = ? WHERE id = ?"
    ).run(now, id);

    // Revoke all API keys
    db.prepare(
      "UPDATE agent_api_keys SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL"
    ).run(now, id);

    const row = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as any;
    publishAgentStatusChange(companyId, row, existing.status);
    publishAgentActivity(companyId, c.get("actor") as Actor, "agent.status_changed", row, {
      previousStatus: existing.status,
      terminated: true,
    });
    return c.json(toJson(enrichRow(row, "agent")));
  });

  // DELETE /:id — delete agent
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }

    const now = nowEpoch();
    // Physical agent deletes break foreign keys from issues, runs, goals, and projects.
    const terminate = db.transaction(() => {
      db.prepare(
        "UPDATE agent_api_keys SET revoked_at = ? WHERE agent_id = ? AND company_id = ? AND revoked_at IS NULL",
      ).run(now, id, companyId);
      db.prepare("UPDATE agents SET status = 'terminated', updated_at = ? WHERE id = ? AND company_id = ?").run(
        now,
        id,
        companyId,
      );
    });
    terminate();
    publishAgentActivity(companyId, c.get("actor") as Actor, "agent.deleted", { id }, {
      deleted: true,
    });
    return c.body(null, 204);
  });

  // GET /:id/keys — list API keys for agent
  app.get("/:id/keys", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (actor.type !== "board") {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const agent = db
      .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!agent) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }

    const rows = tableColumns("agent_api_keys").has("scopes")
      ? db
        .prepare(
          "SELECT id, agent_id, company_id, name, key_prefix, scopes, created_at, revoked_at FROM agent_api_keys WHERE agent_id = ? ORDER BY created_at DESC",
        )
        .all(id)
      : db
        .prepare(
          "SELECT id, agent_id, company_id, name, key_prefix, created_at, revoked_at FROM agent_api_keys WHERE agent_id = ? ORDER BY created_at DESC",
        )
        .all(id);

    return c.json(rows.map((r) => toJson(r)));
  });

  // POST /:id/keys — create API key
  app.post("/:id/keys", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (actor.type !== "board") {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const agent = db
      .prepare("SELECT id, status, permissions FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!agent) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }
    if (agent.status === "terminated" || agent.status === "pending_approval") {
      return httpError(
        c,
        400,
        "INVALID_STATE",
        "Cannot create key for pending-approval or terminated agent",
      );
    }

    const keyId = randomUUID();
    const rawKey = `pcp_${randomBytes(32).toString("hex")}`;
    const keyHash = createHash("sha256").update(rawKey).digest("hex");
    const keyPrefix = rawKey.slice(0, 12);
    const now = nowEpoch();
    const requestedScopes = parseStringScopes(body.scopes);
    const defaultScopes = deriveAgentScopes(agent.permissions);
    const scopes = requestedScopes.length > 0
      ? requestedScopes
      : (defaultScopes.length > 0 ? defaultScopes : ["company:read"]);

    if (tableColumns("agent_api_keys").has("scopes")) {
      db.prepare(
        `INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, scopes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(keyId, id, companyId, body.name ?? "default", keyHash, keyPrefix, JSON.stringify(scopes), now);
    } else {
      db.prepare(
        `INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(keyId, id, companyId, body.name ?? "default", keyHash, keyPrefix, now);
    }

    return c.json(
      {
          id: keyId,
          agentId: id,
          companyId,
          name: body.name ?? "default",
          keyPrefix,
          scopes,
          key: rawKey, // Only returned on creation
          createdAt: epochToIso(now),
        },
      201
    );
  });

  // DELETE /:id/keys/:keyId — revoke API key
  app.delete("/:id/keys/:keyId", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const keyId = c.req.param("keyId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (actor.type !== "board") {
      return httpError(c, 401, "UNAUTHORIZED", "Board access required");
    }

    const key = db
      .prepare(
        "SELECT id FROM agent_api_keys WHERE id = ? AND agent_id = ? AND company_id = ?"
      )
      .get(keyId, id, companyId);
    if (!key) {
      return httpError(c, 404, "NOT_FOUND", "API key not found");
    }

    const now = nowEpoch();
    db.prepare("UPDATE agent_api_keys SET revoked_at = ? WHERE id = ?").run(now, keyId);
    return c.body(null, 204);
  });

  // POST /:id/local-jwt — issue a short-lived local agent JWT
  app.post("/:id/local-jwt", requireBoard(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();

    const agent = db
      .prepare("SELECT id, status FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as { id: string; status: string } | undefined;
    if (!agent) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }
    if (agent.status === "pending_approval" || agent.status === "terminated") {
      return httpError(c, 400, "INVALID_STATE", "Agent is not eligible for local JWT auth");
    }

    const scopes = parseStringScopes(body.scopes);
    const expiresInSec = Number.isFinite(Number(body.expiresInSec))
      ? Number(body.expiresInSec)
      : undefined;
    const jwt = createLocalAgentJwt(db, {
      agentId: id,
      companyId,
      scopes,
      expiresInSec,
    });

    return c.json({
      token: jwt.token,
      expiresAt: epochToIso(jwt.expiresAt),
      scopes: jwt.claims.scopes,
      agentId: id,
      companyId,
    });
  });

  // GET /:id/config-revisions — list config revisions
  app.get("/:id/config-revisions", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const rows = db
      .prepare(
        "SELECT * FROM agent_config_revisions WHERE agent_id = ? AND company_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(id, companyId, limit, offset);

    return c.json(rows.map((r) => toJson(enrichRow(r, "agent"))));
  });

  // GET /:id/instructions-bundle — bundle metadata and files
  app.get("/:id/instructions-bundle", (c) => {
    return getInstructionsBundle(c, config, c.req.param("companyId") as string);
  });

  // PATCH /:id/instructions-bundle — update mode/rootPath/entryFile
  app.patch("/:id/instructions-bundle", (c) => {
    return updateInstructionsBundle(c, config, c.req.param("companyId") as string);
  });

  // GET /:id/instructions-bundle/file?path=X — read instruction file
  app.get("/:id/instructions-bundle/file", (c) => {
    return getInstructionFile(c, config, c.req.param("companyId") as string);
  });

  // PUT /:id/instructions-bundle/file — create/update instruction file
  app.put("/:id/instructions-bundle/file", (c) => {
    return saveInstructionFile(c, config, c.req.param("companyId") as string);
  });

  // DELETE /:id/instructions-bundle/file?path=X — delete instruction file
  app.delete("/:id/instructions-bundle/file", (c) => {
    return deleteInstructionFile(c, config, c.req.param("companyId") as string);
  });

  // POST /:id/heartbeat/invoke — queue and start an agent heartbeat workflow
  app.post("/:id/heartbeat/invoke", (c) => {
    return invokeHeartbeat(c, config, c.req.param("companyId") as string);
  });

  // POST /:id/wakeup — manual wakeup request
  app.post("/:id/wakeup", async (c) => {
    return requestWakeup(c, config, c.req.param("companyId") as string);
  });

  return app;
}

export function agentTopLevelRoutes(config: ServerConfig) {
  const app = new Hono<AppEnv>();

  app.use("/agents/*", requireAuth());

  // GET /agents/:id/memory/search?q=...&companyId=... — semantic search agent memory
  app.get("/agents/:id/memory/search", (c) => {
    return searchAgentMemoryRoute(c);
  });

  // GET /agents/:id/memory?companyId=... — list working memory facts
  app.get("/agents/:id/memory", (c) => {
    return listAgentMemoryRoute(c);
  });

  // POST /agents/:id/memory?companyId=... — create/update working memory facts
  app.post("/agents/:id/memory", (c) => {
    return saveAgentMemoryRoute(c);
  });

  // DELETE /agents/:id/memory?companyId=... — clear agent memory
  app.delete("/agents/:id/memory", (c) => {
    return clearAgentMemoryRoute(c);
  });

  // GET /agents/:id/instructions-bundle?companyId=... — UI compatibility route
  app.get("/agents/:id/instructions-bundle", (c) => {
    return getInstructionsBundle(c, config);
  });

  // PATCH /agents/:id/instructions-bundle?companyId=... — UI compatibility route
  app.patch("/agents/:id/instructions-bundle", (c) => {
    return updateInstructionsBundle(c, config);
  });

  // GET /agents/:id/instructions-bundle/file?path=X&companyId=... — UI compatibility route
  app.get("/agents/:id/instructions-bundle/file", (c) => {
    return getInstructionFile(c, config);
  });

  // PUT /agents/:id/instructions-bundle/file?companyId=... — UI compatibility route
  app.put("/agents/:id/instructions-bundle/file", (c) => {
    return saveInstructionFile(c, config);
  });

  // DELETE /agents/:id/instructions-bundle/file?path=X&companyId=... — UI compatibility route
  app.delete("/agents/:id/instructions-bundle/file", (c) => {
    return deleteInstructionFile(c, config);
  });

  // POST /agents/:id/heartbeat/invoke?companyId=... — UI compatibility route
  app.post("/agents/:id/heartbeat/invoke", (c) => {
    return invokeHeartbeat(c, config);
  });

  // POST /agents/:id/wakeup?companyId=... — UI compatibility route
  app.post("/agents/:id/wakeup", (c) => {
    return requestWakeup(c, config);
  });

  // GET /agents/:id/config-revisions — top-level UI compatibility alias
  app.get("/agents/:id/config-revisions", (c) => {
    return listTopLevelConfigRevisions(c);
  });

  // GET /agents/:id/config-revisions/:revisionId — top-level UI compatibility alias
  app.get("/agents/:id/config-revisions/:revisionId", (c) => {
    return getTopLevelConfigRevision(c);
  });

  // POST /agents/:id/config-revisions/:revisionId/rollback — apply revision snapshot
  app.post("/agents/:id/config-revisions/:revisionId/rollback", (c) => {
    return rollbackTopLevelConfigRevision(c);
  });

  return app;
}

function listAgentMemoryRoute(
  c: Context<AppEnv>,
  routeCompanyId?: string,
) {
  const resolved = resolveMemoryRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  const facts = listAgentMemoryFacts(resolved.agent.company_id, resolved.agent.id);
  return c.json(facts);
}

async function saveAgentMemoryRoute(
  c: Context<AppEnv>,
  routeCompanyId?: string,
) {
  const resolved = resolveMemoryRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  const rawBody = await c.req.json().catch(() => ({}));
  const body = rawBody && typeof rawBody === "object" ? rawBody as any : {};
  const candidates = Array.isArray(body.facts)
    ? body.facts
    : [{ key: body.key, value: "value" in body ? body.value : body.content }];
  const facts: any[] = [];

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || typeof candidate.key !== "string" || !candidate.key.trim()) {
      continue;
    }
    const value = "value" in candidate ? candidate.value : candidate.content;
    facts.push(await setAgentMemoryFact(
      resolved.agent.company_id,
      resolved.agent.id,
      candidate.key.trim(),
      value ?? null,
    ));
  }

  if (!facts.length) {
    return httpError(c, 400, "VALIDATION", "key is required");
  }

  return c.json(facts.length === 1 ? facts[0] : { facts }, 201);
}

function clearAgentMemoryRoute(
  c: Context<AppEnv>,
  routeCompanyId?: string,
) {
  const resolved = resolveMemoryRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  clearAgentMemory(resolved.agent.company_id, resolved.agent.id);
  return c.body(null, 204);
}

async function searchAgentMemoryRoute(
  c: Context<AppEnv>,
  routeCompanyId?: string,
) {
  const resolved = resolveMemoryRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  const query = c.req.query("q") || c.req.query("query");
  if (!query?.trim()) {
    return httpError(c, 400, "VALIDATION", "q is required");
  }

  const topK = parseInt(c.req.query("topK") || "5", 10);
  const results = await searchAgentMemory(
    resolved.agent.company_id,
    resolved.agent.id,
    query.trim(),
    Number.isFinite(topK) && topK > 0 ? topK : 5,
  );
  return c.json({ query, results });
}

function resolveMemoryRouteAgent(
  c: Context<AppEnv>,
  routeCompanyId?: string,
): { response: Response } | { agent: any } {
  const id = c.req.param("id") as string;
  if (!id) {
    return { response: httpError(c, 400, "VALIDATION", "Agent id is required") as unknown as Response };
  }

  const requestedCompanyId = routeCompanyId || c.req.query("companyId");
  const db = getSqlite();
  const agent = resolveAgent(db, id, requestedCompanyId);
  if (!agent) {
    return { response: httpError(c, 404, "NOT_FOUND", "Agent not found") as unknown as Response };
  }

  const actor = c.get("actor") as Actor | undefined;
  if (!canActorAccessCompany(actor, agent.company_id)) {
    return { response: httpError(c, 403, "FORBIDDEN", "Access to this company is denied") as unknown as Response };
  }

  return { agent };
}

function getInstructionsBundle(
  c: Context<AppEnv>,
  config: ServerConfig,
  routeCompanyId?: string,
) {
  const resolved = resolveInstructionRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  try {
    const bundle = agentInstructionService.getBundle(resolved.agent.company_id, resolved.agent.id, {
      instanceDir: config.instanceDir,
    });
    if (!bundle) return httpError(c, 404, "NOT_FOUND", "Agent not found");
    return c.json(bundle);
  } catch (error) {
    return instructionServiceError(c, error);
  }
}

async function updateInstructionsBundle(
  c: Context<AppEnv>,
  config: ServerConfig,
  routeCompanyId?: string,
) {
  const resolved = resolveInstructionRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  const body = await c.req.json().catch(() => ({}));
  try {
    const bundle = agentInstructionService.updateBundle(
      resolved.agent.company_id,
      resolved.agent.id,
      body,
      { instanceDir: config.instanceDir },
    );
    return c.json(bundle);
  } catch (error) {
    return instructionServiceError(c, error);
  }
}

function getInstructionFile(
  c: Context<AppEnv>,
  config: ServerConfig,
  routeCompanyId?: string,
) {
  const resolved = resolveInstructionRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  const path = c.req.query("path");
  if (!path) return httpError(c, 400, "VALIDATION", "path is required");

  try {
    const file = agentInstructionService.getFile(
      resolved.agent.company_id,
      resolved.agent.id,
      path,
      { instanceDir: config.instanceDir },
    );
    return c.json(file);
  } catch (error) {
    return instructionServiceError(c, error);
  }
}

async function saveInstructionFile(
  c: Context<AppEnv>,
  config: ServerConfig,
  routeCompanyId?: string,
) {
  const resolved = resolveInstructionRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  const body = await c.req.json().catch(() => ({}));
  try {
    const file = agentInstructionService.saveFile(
      resolved.agent.company_id,
      resolved.agent.id,
      body,
      { instanceDir: config.instanceDir },
    );
    return c.json(file);
  } catch (error) {
    return instructionServiceError(c, error);
  }
}

function deleteInstructionFile(
  c: Context<AppEnv>,
  config: ServerConfig,
  routeCompanyId?: string,
) {
  const resolved = resolveInstructionRouteAgent(c, routeCompanyId);
  if ("response" in resolved) return resolved.response;

  const path = c.req.query("path");
  if (!path) return httpError(c, 400, "VALIDATION", "path is required");

  try {
    agentInstructionService.deleteFile(
      resolved.agent.company_id,
      resolved.agent.id,
      path,
      { instanceDir: config.instanceDir },
    );
    return c.body(null, 204);
  } catch (error) {
    return instructionServiceError(c, error);
  }
}

function resolveInstructionRouteAgent(
  c: Context<AppEnv>,
  routeCompanyId?: string,
): { response: Response } | { agent: any } {
  const id = c.req.param("id") as string;
  if (!id) {
    return { response: httpError(c, 400, "VALIDATION", "Agent id is required") as unknown as Response };
  }

  const requestedCompanyId = routeCompanyId || c.req.query("companyId");
  const db = getSqlite();
  const agent = resolveAgent(db, id, requestedCompanyId);
  if (!agent) {
    return { response: httpError(c, 404, "NOT_FOUND", "Agent not found") as unknown as Response };
  }

  const actor = c.get("actor") as Actor | undefined;
  if (!canActorAccessCompany(actor, agent.company_id)) {
    return { response: httpError(c, 403, "FORBIDDEN", "Access to this company is denied") as unknown as Response };
  }

  return { agent };
}

function instructionServiceError(c: Context<AppEnv>, error: unknown): Response {
  if (error instanceof AgentInstructionServiceError) {
    return httpError(c, error.status, error.code, error.message) as unknown as Response;
  }
  const message = error instanceof Error ? error.message : String(error);
  return httpError(c, 500, "INTERNAL", message) as unknown as Response;
}

async function invokeHeartbeat(
  c: Context<AppEnv>,
  config: ServerConfig,
  routeCompanyId?: string,
) {
  const id = c.req.param("id") as string;
  if (!id) {
    return httpError(c, 400, "VALIDATION", "Agent id is required");
  }
  const body = await c.req.json().catch(() => ({})) as Record<string, any>;
  const requestedCompanyId =
    routeCompanyId ||
    c.req.query("companyId") ||
    (typeof body.companyId === "string" ? body.companyId : undefined);
  const db = getSqlite();
  const agent = resolveAgent(db, id, requestedCompanyId);

  if (!agent) {
    return httpError(c, 404, "NOT_FOUND", "Agent not found");
  }

  const actor = c.get("actor") as Actor | undefined;
  if (!canActorAccessCompany(actor, agent.company_id)) {
    return httpError(c, 403, "FORBIDDEN", "Access to this company is denied");
  }

  const issueId = typeof body.issueId === "string"
    ? body.issueId
    : c.req.query("issueId") || null;
  const issue = issueId
    ? db.prepare("SELECT id, project_id FROM issues WHERE id = ? AND company_id = ?").get(issueId, agent.company_id) as any
    : null;
  if (issueId && !issue) {
    return httpError(c, 404, "NOT_FOUND", "Issue not found");
  }

  const source = normalizeHeartbeatSource(body.source);
  if (!source) {
    return httpError(c, 400, "VALIDATION", "Invalid heartbeat source");
  }

  const runId = randomUUID();
  const now = nowEpoch();
  db.prepare(`
    INSERT INTO heartbeat_runs
    (id, company_id, agent_id, issue_id, project_id, source, trigger_detail, reason, status, wakeup_request_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)
  `).run(
    runId,
    agent.company_id,
    agent.id,
    issueId,
    issue?.project_id || null,
    source,
    body.triggerDetail ?? "manual",
    body.reason ?? "Manual heartbeat",
    body.wakeupRequestId ?? null,
    now,
    now,
  );

  publishRunQueued(agent.company_id, {
    runId,
    agentId: agent.id,
    issueId,
    wakeupRequestId: body.wakeupRequestId ?? null,
    status: "queued",
    source,
    triggerDetail: body.triggerDetail ?? "manual",
    reason: body.reason ?? "Manual heartbeat",
  });

  try {
    await startWorkflowRun(config, {
      workflow: "agent.heartbeat",
      runId,
      auth: workflowAuthFromActor(actor),
      input: {
        companyId: agent.company_id,
        agentId: agent.id,
        issueId,
        source,
        triggerDetail: body.triggerDetail ?? "manual",
        reason: body.reason ?? "Manual heartbeat",
        wakeupRequestId: body.wakeupRequestId ?? null,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    db.prepare("UPDATE heartbeat_runs SET status = 'failed', error = ?, finished_at = ?, updated_at = ? WHERE id = ?")
      .run(message, now, now, runId);
    publishRunStatus(agent.company_id, {
      runId,
      agentId: agent.id,
      issueId,
      status: "failed",
      source,
      triggerDetail: body.triggerDetail ?? "manual",
      reason: body.reason ?? "Manual heartbeat",
      error: message,
      finishedAt: new Date(now * 1000).toISOString(),
    });
    return httpError(c, 502, "GATEWAY_ERROR", message);
  }

  publishAgentActivity(agent.company_id, actor, "heartbeat.invoked", agent, {
    runId,
    issueId,
    source,
  });

  const row = db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(runId);
  return c.json(toJson(enrichRow(row, "heartbeatRun")), 201);
}

async function requestWakeup(
  c: Context<AppEnv>,
  config: ServerConfig,
  routeCompanyId?: string,
) {
  const id = c.req.param("id") as string;
  if (!id) {
    return httpError(c, 400, "VALIDATION", "Agent id is required");
  }

  const body = await c.req.json().catch(() => ({})) as Record<string, any>;
  const requestedCompanyId =
    routeCompanyId ||
    c.req.query("companyId") ||
    (typeof body.companyId === "string" ? body.companyId : undefined);
  const db = getSqlite();
  const agent = resolveAgent(db, id, requestedCompanyId);
  if (!agent) {
    return httpError(c, 404, "NOT_FOUND", "Agent not found");
  }

  const actor = c.get("actor") as Actor | undefined;
  if (!canActorAccessCompany(actor, agent.company_id)) {
    return httpError(c, 403, "FORBIDDEN", "Access to this company is denied");
  }
  if (agent.status !== "active") {
    return httpError(c, 400, "INVALID_STATE", "Agent must be active to receive wakeup");
  }

  const source = normalizeHeartbeatSource(body.source);
  if (!source) {
    return httpError(c, 400, "VALIDATION", "Invalid wakeup source");
  }

  const triggerDetail = typeof body.triggerDetail === "string" ? body.triggerDetail : "manual";
  const reason = typeof body.reason === "string" ? body.reason : "Manual wakeup";
  const payload = body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
    ? body.payload as Record<string, unknown>
    : {};
  const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
    ? body.idempotencyKey.trim()
    : null;

  if (idempotencyKey) {
    const existingWakeup = db.prepare(
      `SELECT id, claimed_by_run_id, run_id
       FROM wakeup_requests
       WHERE company_id = ? AND agent_id = ? AND idempotency_key = ?
         AND status IN ('queued', 'pending', 'claimed', 'completed')
       ORDER BY created_at DESC
       LIMIT 1`,
    ).get(agent.company_id, agent.id, idempotencyKey) as { id: string; claimed_by_run_id: string | null; run_id: string | null } | undefined;
    if (existingWakeup) {
      const existingRunId =
        existingWakeup.claimed_by_run_id
        ?? existingWakeup.run_id
        ?? heartbeatRunIdFromWakeupRequest(existingWakeup.id);
      const existingRun = db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(existingRunId);
      if (existingRun) {
        return c.json(toJson(enrichRow(existingRun, "heartbeatRun")), 201);
      }
    }
  }

  const wakeupId = randomUUID();
  const runId = heartbeatRunIdFromWakeupRequest(wakeupId);
  const now = nowEpoch();
  const issueId = typeof payload.issueId === "string"
    ? payload.issueId
    : typeof body.issueId === "string"
      ? body.issueId
      : null;
  const issue = issueId
    ? db.prepare("SELECT id, project_id FROM issues WHERE id = ? AND company_id = ?").get(issueId, agent.company_id) as any
    : null;
  if (issueId && !issue) {
    return httpError(c, 404, "NOT_FOUND", "Issue not found");
  }
  const projectId = issue?.project_id ?? (typeof payload.projectId === "string" ? payload.projectId : null);

  db.prepare(
    `INSERT INTO wakeup_requests (id, company_id, agent_id, source, trigger_detail, reason, payload, requested_by_type, requested_by_id, idempotency_key, status, run_id, requested_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
  ).run(
    wakeupId,
    agent.company_id,
    agent.id,
    source,
    triggerDetail,
    reason,
    JSON.stringify(payload),
    actor?.type ?? "system",
    actor?.id ?? "system",
    idempotencyKey,
    runId,
    now,
    now,
    now,
  );

  ensureHeartbeatRunQueued(db, {
    runId,
    companyId: agent.company_id,
    agentId: agent.id,
    issueId,
    projectId,
    source,
    triggerDetail,
    reason,
    wakeupRequestId: wakeupId,
    now,
  });

  try {
    await startWorkflowRun(config, {
      workflow: "agent.wakeup-drain",
      runId: wakeupDrainRunId(agent.company_id, agent.id),
      auth: workflowAuthFromActor(actor),
      input: {
        companyId: agent.company_id,
        agentId: agent.id,
        wakeupRequestId: wakeupId,
        limit: 1,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    db.prepare(
      "UPDATE wakeup_requests SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
    ).run(message, now, wakeupId);
    db.prepare(
      "UPDATE heartbeat_runs SET status = 'failed', error = ?, finished_at = ?, updated_at = ? WHERE id = ?",
    ).run(message, now, now, runId);
    publishRunStatus(agent.company_id, {
      runId,
      agentId: agent.id,
      issueId,
      projectId,
      status: "failed",
      source,
      triggerDetail,
      error: message,
      finishedAt: new Date(now * 1000).toISOString(),
    });
    return httpError(c, 502, "GATEWAY_ERROR", message);
  }

  const runRow = db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(runId) as any;
  publishRunQueued(agent.company_id, {
    runId,
    agentId: agent.id,
    issueId,
    wakeupRequestId: wakeupId,
    status: "queued",
    source,
    triggerDetail,
    reason,
  });
  publishAgentActivity(agent.company_id, actor, "agent.wakeup_requested", agent, {
    wakeupRequestId: wakeupId,
    runId,
    triggerDetail,
    reason,
  });
  return c.json(toJson(enrichRow(runRow, "heartbeatRun")), 201);
}

function resolveTopLevelConfigAgent(
  c: Context<AppEnv>,
): { agent: any } | { response: Response } {
  const id = c.req.param("id") as string;
  const companyId = c.req.query("companyId") ?? null;
  const db = getSqlite();
  const agent = resolveAgent(db, id, companyId);
  if (!agent) {
    return { response: httpError(c, 404, "NOT_FOUND", "Agent not found") as unknown as Response };
  }

  const actor = c.get("actor") as Actor | undefined;
  if (!canActorAccessCompany(actor, agent.company_id)) {
    return {
      response: httpError(c, 403, "FORBIDDEN", "Access to this company is denied") as unknown as Response,
    };
  }

  return { agent };
}

function normalizeConfigRevisionRow(row: any) {
  const json = toJson(enrichRow(row));
  const legacyConfig = isRecord(json.config) ? json.config : {};
  const beforeConfig = isRecord(json.beforeConfig) ? json.beforeConfig : legacyConfig;
  const afterConfig = isRecord(json.afterConfig) ? json.afterConfig : legacyConfig;
  const changedKeys = Array.isArray(json.changedKeys)
    ? json.changedKeys.filter((value): value is string => typeof value === "string")
    : [...new Set([...Object.keys(beforeConfig), ...Object.keys(afterConfig)])];

  return {
    id: json.id,
    companyId: json.companyId,
    agentId: json.agentId,
    createdByAgentId: json.createdByAgentId ?? null,
    createdByUserId: json.createdByUserId ?? json.changedBy ?? null,
    source: typeof json.source === "string" ? json.source : "manual",
    rolledBackFromRevisionId: json.rolledBackFromRevisionId ?? null,
    changedKeys,
    beforeConfig,
    afterConfig,
    createdAt:
      typeof json.createdAt === "string"
        ? json.createdAt
        : epochToIso(Number(row.created_at ?? nowEpoch())),
  };
}

function findConfigRevisionRow(agentId: string, revisionId: string, companyId: string) {
  const db = getSqlite();
  const hasCompany = tableColumns("agent_config_revisions").has("company_id");
  if (hasCompany) {
    return db
      .prepare("SELECT * FROM agent_config_revisions WHERE agent_id = ? AND id = ? AND company_id = ?")
      .get(agentId, revisionId, companyId) as any;
  }
  return db
    .prepare("SELECT * FROM agent_config_revisions WHERE agent_id = ? AND id = ?")
    .get(agentId, revisionId) as any;
}

function listTopLevelConfigRevisions(c: Context<AppEnv>) {
  const resolved = resolveTopLevelConfigAgent(c);
  if ("response" in resolved) return resolved.response;

  const db = getSqlite();
  const { limit, offset } = paginate(c);
  const hasCompany = tableColumns("agent_config_revisions").has("company_id");
  const rows = hasCompany
    ? db
      .prepare(
        "SELECT * FROM agent_config_revisions WHERE agent_id = ? AND company_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
      )
      .all(resolved.agent.id, resolved.agent.company_id, limit, offset)
    : db
      .prepare(
        "SELECT * FROM agent_config_revisions WHERE agent_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
      )
      .all(resolved.agent.id, limit, offset);
  return c.json(rows.map((row) => normalizeConfigRevisionRow(row)));
}

function getTopLevelConfigRevision(c: Context<AppEnv>) {
  const resolved = resolveTopLevelConfigAgent(c);
  if ("response" in resolved) return resolved.response;

  const revision = findConfigRevisionRow(
    resolved.agent.id,
    c.req.param("revisionId") as string,
    resolved.agent.company_id,
  );
  if (!revision) {
    return httpError(c, 404, "NOT_FOUND", "Config revision not found");
  }
  return c.json(normalizeConfigRevisionRow(revision));
}

function buildAgentConfigSnapshot(agentRow: any): Record<string, unknown> {
  const runtimeConfig = parseMaybeJson(agentRow.runtime_config);
  const capabilities = parseMaybeJson(agentRow.capabilities);
  const permissions = parseMaybeJson(agentRow.permissions);
  const metadata = parseMaybeJson(agentRow.metadata);
  return {
    name: typeof agentRow.name === "string" ? agentRow.name : "",
    role: typeof agentRow.role === "string" ? agentRow.role : "general",
    title: typeof agentRow.title === "string" ? agentRow.title : null,
    reportsTo: typeof agentRow.reports_to === "string" ? agentRow.reports_to : null,
    capabilities: capabilities ?? null,
    adapterType: typeof agentRow.runtime_type === "string" ? agentRow.runtime_type : "claude_local",
    runtimeConfig: isRecord(runtimeConfig) ? runtimeConfig : {},
    budgetMonthlyCents:
      typeof agentRow.monthly_budget === "number" && Number.isFinite(agentRow.monthly_budget)
        ? agentRow.monthly_budget
        : 0,
    permissions: permissions ?? {},
    metadata: metadata ?? {},
  };
}

function extractRollbackSnapshot(revisionRow: any): Record<string, unknown> | null {
  const normalized = normalizeConfigRevisionRow(revisionRow);
  if (isRecord(normalized.afterConfig)) return normalized.afterConfig;
  if (isRecord(normalized.beforeConfig)) return normalized.beforeConfig;
  return null;
}

function serializeMaybeJson(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? null);
}

function applyRollbackSnapshot(agentRow: any, snapshot: Record<string, unknown>) {
  const db = getSqlite();
  const columns = tableColumns("agents");
  const sets: string[] = [];
  const values: any[] = [];
  const changedKeys = new Set<string>();

  const setField = (column: string, value: unknown, changedKey: string) => {
    if (!columns.has(column)) return;
    sets.push(`${column} = ?`);
    values.push(value);
    changedKeys.add(changedKey);
  };

  const name = snapshotField(snapshot, "name");
  if (typeof name === "string" && name.trim().length > 0) {
    setField("name", name.trim(), "name");
  }

  const role = snapshotField(snapshot, "role");
  if (typeof role === "string" && role.trim().length > 0) {
    setField("role", role.trim(), "role");
  }

  const title = snapshotField(snapshot, "title");
  if (title === null || typeof title === "string") {
    setField("title", title, "title");
  }

  const reportsTo = snapshotField(snapshot, "reportsTo", "reports_to");
  if (reportsTo === null || typeof reportsTo === "string") {
    setField("reports_to", reportsTo, "reportsTo");
  }

  const capabilities = snapshotField(snapshot, "capabilities");
  if (capabilities !== undefined) {
    setField("capabilities", serializeMaybeJson(capabilities), "capabilities");
  }

  const runtimeType = snapshotField(snapshot, "adapterType", "runtimeType", "runtime_type");
  if (typeof runtimeType === "string" && runtimeType.trim().length > 0) {
    setField("runtime_type", runtimeType.trim(), "adapterType");
  }

  const runtimeConfig = snapshotField(snapshot, "runtimeConfig", "runtime_config", "adapterConfig");
  if (runtimeConfig !== undefined) {
    setField("runtime_config", serializeMaybeJson(runtimeConfig), "runtimeConfig");
  }

  const budget = snapshotField(snapshot, "budgetMonthlyCents", "monthlyBudget", "monthly_budget");
  if (budget !== undefined && budget !== null && Number.isFinite(Number(budget))) {
    setField("monthly_budget", Number(budget), "budgetMonthlyCents");
  }

  const permissions = snapshotField(snapshot, "permissions");
  if (permissions !== undefined) {
    setField("permissions", serializeMaybeJson(permissions), "permissions");
  }

  const metadata = snapshotField(snapshot, "metadata");
  if (metadata !== undefined) {
    setField("metadata", serializeMaybeJson(metadata), "metadata");
  }

  if (columns.has("updated_at")) {
    sets.push("updated_at = ?");
    values.push(nowEpoch());
  }
  if (sets.length === 0) return null;

  values.push(agentRow.id, agentRow.company_id);
  db.prepare(`UPDATE agents SET ${sets.join(", ")} WHERE id = ? AND company_id = ?`).run(...values);

  return [...changedKeys];
}

function recordRollbackRevision(
  agentRow: any,
  beforeSnapshot: Record<string, unknown>,
  afterSnapshot: Record<string, unknown>,
  rolledBackFromRevisionId: string,
  changedKeys: string[],
  actor: Actor | undefined,
) {
  const columns = tableColumns("agent_config_revisions");
  const now = nowEpoch();
  const values: Record<string, unknown> = {
    id: randomUUID(),
    agent_id: agentRow.id,
    company_id: agentRow.company_id,
    created_at: now,
  };

  if (columns.has("config")) {
    values.config = JSON.stringify(beforeSnapshot);
    if (columns.has("changed_by")) {
      values.changed_by = actor?.id ?? null;
    }
    insertAvailable("agent_config_revisions", values);
    return;
  }

  values.created_by_agent_id = actor?.type === "agent" ? actor.id : null;
  values.created_by_user_id =
    actor?.type === "board" && actor.id && !actor.id.startsWith("__")
      ? actor.id
      : null;
  values.source = "rollback";
  values.rolled_back_from_revision_id = rolledBackFromRevisionId;
  values.changed_keys = JSON.stringify(changedKeys);
  values.before_config = JSON.stringify(beforeSnapshot);
  values.after_config = JSON.stringify(afterSnapshot);
  insertAvailable("agent_config_revisions", values);
}

function rollbackTopLevelConfigRevision(c: Context<AppEnv>) {
  const resolved = resolveTopLevelConfigAgent(c);
  if ("response" in resolved) return resolved.response;

  const revisionId = c.req.param("revisionId") as string;
  const revision = findConfigRevisionRow(resolved.agent.id, revisionId, resolved.agent.company_id);
  if (!revision) {
    return httpError(c, 404, "NOT_FOUND", "Config revision not found");
  }

  const snapshot = extractRollbackSnapshot(revision);
  if (!snapshot) {
    return httpError(c, 422, "UNPROCESSABLE", "Config revision snapshot is invalid");
  }

  const beforeSnapshot = buildAgentConfigSnapshot(resolved.agent);
  const changedKeys = applyRollbackSnapshot(resolved.agent, snapshot);
  if (!changedKeys) {
    return httpError(c, 422, "UNPROCESSABLE", "Config revision cannot be applied");
  }

  const updated = getSqlite()
    .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
    .get(resolved.agent.id, resolved.agent.company_id) as any;
  if (!updated) {
    return httpError(c, 404, "NOT_FOUND", "Agent not found");
  }

  recordRollbackRevision(
    updated,
    beforeSnapshot,
    buildAgentConfigSnapshot(updated),
    revisionId,
    changedKeys,
    c.get("actor") as Actor | undefined,
  );

  publishAgentActivity(
    updated.company_id,
    c.get("actor") as Actor | undefined,
    "agent.config_rolled_back",
    updated,
    { revisionId },
  );
  return c.json(toJson(enrichRow(updated, "agent")));
}

function resolveAgent(db: any, id: string, companyId?: string | null) {
  if (companyId) {
    return db.prepare("SELECT * FROM agents WHERE (id = ? OR url_key = ?) AND company_id = ?")
      .get(id, id, companyId) as any;
  }

  const byId = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as any;
  if (byId) return byId;

  const byKey = db.prepare("SELECT * FROM agents WHERE url_key = ? LIMIT 2").all(id) as any[];
  return byKey.length === 1 ? byKey[0] : null;
}

function normalizeHeartbeatSource(value: unknown): HeartbeatSource | null {
  if (value === undefined || value === null || value === "") return "on_demand";
  return value === "timer" ||
    value === "assignment" ||
    value === "on_demand" ||
    value === "automation"
    ? value
    : null;
}

function publishAgentActivity(
  companyId: string | undefined,
  actor: Actor | undefined,
  action: string,
  agent: any,
  details: Record<string, unknown> = {},
) {
  publishActivityLogged(companyId, {
    actorType: actor?.type ?? "system",
    actorId: actor?.id ?? null,
    action,
    entityType: "agent",
    entityId: agent?.id ?? null,
    details: {
      name: agent?.name ?? null,
      status: agent?.status ?? null,
      ...details,
    },
  });
}

function publishAgentStatusChange(companyId: string | undefined, agent: any, previousStatus?: string | null) {
  publishAgentStatus(companyId, {
    agentId: agent.id,
    status: agent.status,
    previousStatus: previousStatus ?? null,
    name: agent.name ?? null,
  });
}
