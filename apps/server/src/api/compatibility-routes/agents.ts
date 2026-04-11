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
} from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import {
  publishActivityLogged,
  publishAgentStatus,
  publishRunQueued,
  publishRunStatus,
} from "../../events/live-events.js";
import { invokeWorkflowRun } from "../../workflows/gateway.js";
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

type HeartbeatSource = "timer" | "assignment" | "on_demand" | "automation";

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

    const agent = db
      .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!agent) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }

    const rows = db
      .prepare(
        "SELECT id, agent_id, company_id, name, key_prefix, created_at, revoked_at FROM agent_api_keys WHERE agent_id = ? ORDER BY created_at DESC"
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

    const agent = db
      .prepare("SELECT id, status FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!agent) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }
    if (agent.status === "terminated") {
      return httpError(c, 400, "INVALID_STATE", "Cannot create key for terminated agent");
    }

    const keyId = randomUUID();
    const rawKey = `pcp_${randomBytes(32).toString("hex")}`;
    const keyHash = createHash("sha256").update(rawKey).digest("hex");
    const keyPrefix = rawKey.slice(0, 12);
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(keyId, id, companyId, body.name ?? "default", keyHash, keyPrefix, now);

    return c.json(
      {
          id: keyId,
          agentId: id,
          companyId,
          name: body.name ?? "default",
          keyPrefix,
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
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();

    const agent = db
      .prepare("SELECT id, status FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!agent) {
      return httpError(c, 404, "NOT_FOUND", "Agent not found");
    }
    if (agent.status !== "active") {
      return httpError(c, 400, "INVALID_STATE", "Agent must be active to receive wakeup");
    }

    const actor = c.get("actor") as Actor;
    const wakeupId = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO wakeup_requests (id, company_id, agent_id, source, trigger_detail, reason, payload, requested_by_type, requested_by_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'manual', ?, ?, ?, ?, ?, 'pending', ?, ?)`
    ).run(
      wakeupId,
      companyId,
      id,
      body.triggerDetail ?? null,
      body.reason ?? "Manual wakeup",
      body.payload ? JSON.stringify(body.payload) : "{}",
      actor.type,
      actor.id,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM wakeup_requests WHERE id = ?").get(wakeupId) as any;
    publishRunQueued(companyId, {
      agentId: id,
      wakeupRequestId: wakeupId,
      status: "queued",
      source: "manual",
      triggerDetail: body.triggerDetail ?? null,
      reason: body.reason ?? "Manual wakeup",
    });
    publishAgentActivity(companyId, actor, "agent.wakeup_requested", agent, {
      wakeupRequestId: wakeupId,
      triggerDetail: body.triggerDetail ?? null,
      reason: body.reason ?? "Manual wakeup",
    });
    return c.json(toJson(enrichRow(row, "agent")), 201);
  });

  return app;
}

export function agentTopLevelRoutes(config: ServerConfig) {
  const app = new Hono<AppEnv>();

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
  if (actor && actor.type !== "none" && !actor.companyIds.includes(agent.company_id)) {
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
  if (actor && actor.type !== "none" && !actor.companyIds.includes(agent.company_id)) {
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
  if (actor && actor.type !== "none" && !actor.companyIds.includes(agent.company_id)) {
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
    await invokeWorkflowRun(config, {
      workflow: "paperclip.unified",
      runId,
      input: {
        route: "agent.heartbeat",
        trigger: {
          kind: source === "timer" ? "timer" : source === "assignment" ? "assignment" : "manual",
          source,
          detail: body.triggerDetail ?? "manual",
          idempotencyKey: body.wakeupRequestId ?? null,
        },
        payload: {
          companyId: agent.company_id,
          agentId: agent.id,
          issueId,
          source,
          triggerDetail: body.triggerDetail ?? "manual",
          reason: body.reason ?? "Manual heartbeat",
          wakeupRequestId: body.wakeupRequestId ?? null,
        },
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
