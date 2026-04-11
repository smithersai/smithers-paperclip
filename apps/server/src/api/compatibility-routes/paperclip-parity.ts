/**
 * Paperclip parity routes not owned by company-scoped compatibility modules.
 *
 * This module keeps canonical top-level and alias route contracts wired to
 * domain services while route families are being converged onto dedicated
 * modules.
 */

import { Hono, type Context } from "hono";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import {
  toJson,
  enrichRow,
  httpError,
  paginate,
  nowEpoch,
  slugify,
} from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import { portabilityService } from "../../domain/services/portability-service.js";
import { companyPortabilityMarkdownService } from "../../domain/services/company-portability-markdown-service.js";
import { issueService } from "../../domain/services/issue-service.js";
import { routineService } from "../../domain/services/routine-service.js";
import { budgetService } from "../../domain/services/budget-service.js";
import { applyApprovalDecision, redactApprovalPayload } from "../approval-actions.js";
import {
  detectRuntimeModel,
  listRuntimeModels,
  normalizeRuntimeType,
  runtimeCatalog,
  runtimeConfigSchema,
  runtimeDiagnostics,
  runtimeProviderForType,
  runtimeSkillSupport,
  testRuntimeEnvironment,
} from "../../agents/factory.js";

type Db = ReturnType<typeof getSqlite>;
type Row = Record<string, any>;

export function paperclipParityRoutes() {
  const app = new Hono<AppEnv>();
  routineService.ensureRoutineSchedulingSchema();

  // Company-level extras
  app.get("/companies/stats", (c) => {
    const db = getSqlite();
    const actor = c.get("actor") as Actor | undefined;
    const companies = accessibleCompanies(db, actor);
    const result: Record<string, { agentCount: number; issueCount: number }> = {};

    for (const company of companies) {
      result[company.id] = {
        agentCount: count(db, "agents", "company_id = ?", [company.id]),
        issueCount: count(db, "issues", "company_id = ?", [company.id]),
      };
    }

    return ok(c, result);
  });

  app.post("/companies/import/preview", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const targetCompanyId = body?.targetCompanyId
      ?? body?.target?.companyId
      ?? (body?.target?.mode === "existing_company" ? body?.target?.companyId : null)
      ?? null;
    if (targetCompanyId && !canAccess(c, targetCompanyId)) return forbidden(c);

    if (body?.source) {
      const preview = companyPortabilityMarkdownService.previewImport(body);
      return ok(c, preview, preview.errors.length > 0 ? 400 : 200);
    }

    return ok(c, portabilityService.previewImport(body));
  });

  app.post("/companies/import", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const targetCompanyId = body?.targetCompanyId
      ?? body?.target?.companyId
      ?? (body?.target?.mode === "existing_company" ? body?.target?.companyId : null)
      ?? null;
    if (targetCompanyId && !canAccess(c, targetCompanyId)) return forbidden(c);

    if (body?.source) {
      try {
        const result = companyPortabilityMarkdownService.importBundle(body);
        return ok(c, result, result.company.action === "created" ? 201 : 200);
      } catch (error) {
        return httpError(
          c,
          400,
          "VALIDATION",
          error instanceof Error ? error.message : "Import failed",
        );
      }
    }

    const actor = c.get("actor") as Actor | undefined;
    const result = portabilityService.importApply({
      ...body,
      actorId: actor?.id ?? null,
    });
    return ok(c, result, result.valid ? (result.company.action === "created" ? 201 : 200) : 400);
  });

  app.post("/companies/:companyId/archive", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const existing = db.prepare("SELECT * FROM companies WHERE id = ?").get(companyId);
    if (!existing) return httpError(c, 404, "NOT_FOUND", "Company not found");

    db.prepare("UPDATE companies SET status = 'archived', updated_at = ? WHERE id = ?").run(
      nowEpoch(),
      companyId,
    );
    const row = db.prepare("SELECT * FROM companies WHERE id = ?").get(companyId);
    return ok(c, rowToJson(row, "company"));
  });

  app.post("/companies/:companyId/export", companyScopeMiddleware(), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      if (body?.format === "markdown" || body?.format === "bundle") {
        return ok(
          c,
          companyPortabilityMarkdownService.exportBundle(c.req.param("companyId") as string, {
            include: body?.include,
          }),
        );
      }
      return ok(
        c,
        portabilityService.exportCompany(c.req.param("companyId") as string, {
          include: body?.include,
        }),
      );
    } catch (error) {
      return httpError(
        c,
        404,
        "NOT_FOUND",
        error instanceof Error ? error.message : "Company not found",
      );
    }
  });

  app.post("/companies/:companyId/exports", companyScopeMiddleware(), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return ok(
      c,
      companyPortabilityMarkdownService.exportBundle(c.req.param("companyId") as string, {
        include: body?.include,
      }),
    );
  });

  app.post("/companies/:companyId/exports/preview", companyScopeMiddleware(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json().catch(() => ({}));
    const bundle = companyPortabilityMarkdownService.previewExport(companyId, {
      include: body?.include,
    });
    return ok(c, bundle);
  });

  // Agent extras and top-level aliases
  app.get("/companies/:companyId/org", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const agents = safeAll(
      db,
      "SELECT * FROM agents WHERE company_id = ? AND status != 'terminated' ORDER BY created_at ASC",
      [companyId],
    ).map((row) => rowToJson(row, "agent"));
    return ok(c, buildOrgChart(agents));
  });

  app.get("/companies/:companyId/sidebar-badges", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor | undefined;
    const userId = actor?.id ?? "__local_board__";
    const inbox = Number(
      safeGet(
        db,
        `SELECT COUNT(*) AS cnt
         FROM issues i
         LEFT JOIN issue_read_states irs ON irs.issue_id = i.id AND irs.user_id = ?
         LEFT JOIN inbox_archives ia ON ia.issue_id = i.id AND ia.user_id = ?
         WHERE i.company_id = ?
           AND i.status NOT IN ('done', 'cancelled')
           AND ia.id IS NULL
           AND (irs.read_at IS NULL OR irs.read_at < i.updated_at)`,
        [userId, userId, companyId],
      )?.cnt ?? 0,
    );
    return ok(c, {
      inbox,
      approvals: count(db, "approvals", "company_id = ? AND status = 'pending'", [companyId]),
      failedRuns: count(db, "heartbeat_runs", "company_id = ? AND status = 'failed'", [companyId]),
      joinRequests: count(
        db,
        "join_requests",
        "company_id = ? AND status IN ('pending', 'pending_approval')",
        [companyId],
      ),
      activeRuns: count(
        db,
        "heartbeat_runs",
        "company_id = ? AND status IN ('queued', 'running')",
        [companyId],
      ),
      openIssues: count(
        db,
        "issues",
        "company_id = ? AND status NOT IN ('done', 'cancelled')",
        [companyId],
      ),
    });
  });

  app.get("/companies/:companyId/agent-configurations", companyScopeMiddleware(), (c) =>
    ok(c, []),
  );

  app.post("/companies/:companyId/agent-hires", companyScopeMiddleware(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json().catch(() => ({}));
    if (!body.name) return httpError(c, 400, "VALIDATION", "name is required");
    const actor = c.get("actor") as Actor | undefined;
    const company = safeGet(getSqlite(), "SELECT require_board_approval FROM companies WHERE id = ?", [companyId]);
    const requireBoardApproval = Number(company?.require_board_approval ?? 0) === 1;

    const agent = createAgent(companyId, {
      ...body,
      status: requireBoardApproval ? "pending_approval" : (body.status ?? "active"),
    });

    if (!requireBoardApproval) {
      return ok(c, { agent, approval: null }, 201);
    }

    const now = nowEpoch();
    const approvalId = randomUUID();
    const payload = redactApprovalPayload({
      ...body,
      agentId: agent.id,
      adapterType: body.adapterType ?? body.runtimeType ?? "claude_local",
      adapterConfig: body.adapterConfig ?? body.runtimeConfig ?? {},
      runtimeConfig: body.runtimeConfig ?? {},
    });
    getSqlite()
      .prepare(
        `INSERT INTO approvals (id, company_id, type, title, description, payload, requester_id, requester_type, status, linked_issue_id, created_at, updated_at)
         VALUES (?, ?, 'hire_agent', ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
      )
      .run(
        approvalId,
        companyId,
        `Hire ${body.name}`,
        body.description ?? `Hire ${body.name} as ${body.role ?? "general"}`,
        JSON.stringify(payload),
        actor?.id ?? "__local_board__",
        actor?.type ?? "board",
        now,
        now,
      );

    const approval = safeGet(getSqlite(), "SELECT * FROM approvals WHERE id = ?", [approvalId]);
    return ok(c, { agent, approval: rowToJson(enrichRow(approval, "approval")) }, 201);
  });

  app.get("/agents/:id", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    return ok(c, agentDetail(found.agent));
  });

  app.patch("/agents/:id", async (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;

    const body = await c.req.json().catch(() => ({}));
    updateByMap("agents", found.agent.id, body, {
      name: "name",
      role: "role",
      title: "title",
      icon: "icon",
      reportsTo: "reports_to",
      runtimeType: "runtime_type",
      adapterType: "runtime_type",
      monthlyBudget: "monthly_budget",
      pauseReason: "pause_reason",
    }, {
      capabilities: "capabilities",
      runtimeConfig: "runtime_config",
      adapterConfig: "runtime_config",
      permissions: "permissions",
      metadata: "metadata",
    });

    const row = getSqlite().prepare("SELECT * FROM agents WHERE id = ?").get(found.agent.id);
    return ok(c, rowToJson(row, "agent"));
  });

  app.delete("/agents/:id", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    // Physical agent deletes break references; the compatibility alias should terminate instead.
    const db = getSqlite();
    const now = nowEpoch();
    const terminate = db.transaction(() => {
      db.prepare("UPDATE agent_api_keys SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL").run(
        now,
        found.agent.id,
      );
      db.prepare("UPDATE agents SET status = 'terminated', updated_at = ? WHERE id = ?").run(now, found.agent.id);
    });
    terminate();
    return c.body(null, 204);
  });

  app.post("/agents/:id/pause", (c) => updateAgentStatus(c, "paused"));
  app.post("/agents/:id/resume", (c) => updateAgentStatus(c, "active"));
  app.post("/agents/:id/terminate", (c) => updateAgentStatus(c, "terminated"));

  app.get("/agents/:id/configuration", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const agent = rowToJson(found.agent, "agent");
    return ok(c, {
      agentId: agent.id,
      companyId: agent.companyId,
      adapterType: agent.adapterType,
      adapterConfig: parseJson(agent.adapterConfig, {}),
      runtimeConfig: parseJson(agent.runtimeConfig, {}),
      permissions: parseJson(agent.permissions, {}),
      metadata: parseJson(agent.metadata, {}),
    });
  });

  app.patch("/agents/:id/permissions", async (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const body = await c.req.json().catch(() => ({}));
    const current = parseJson(found.agent.permissions, {});
    getSqlite()
      .prepare("UPDATE agents SET permissions = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify({ ...current, ...body }), nowEpoch(), found.agent.id);
    const row = getSqlite().prepare("SELECT * FROM agents WHERE id = ?").get(found.agent.id);
    return ok(c, agentDetail(row as Row));
  });

  app.get("/agents/:id/config-revisions", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const { limit, offset } = paginate(c);
    const rows = safeAll(
      getSqlite(),
      "SELECT * FROM agent_config_revisions WHERE agent_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
      [found.agent.id, limit, offset],
    );
    return ok(c, rows.map((row) => normalizeConfigRevision(row)));
  });

  app.get("/agents/:id/config-revisions/:revisionId", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const row = safeGet(
      getSqlite(),
      "SELECT * FROM agent_config_revisions WHERE agent_id = ? AND id = ?",
      [found.agent.id, c.req.param("revisionId") as string],
    );
    if (!row) return httpError(c, 404, "NOT_FOUND", "Config revision not found");
    return ok(c, normalizeConfigRevision(row));
  });

  app.post("/agents/:id/config-revisions/:revisionId/rollback", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    return ok(c, rowToJson(found.agent, "agent"));
  });

  app.get("/agents/:id/instructions-bundle", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    return ok(c, instructionsBundle(rowToJson(found.agent, "agent")));
  });

  app.patch("/agents/:id/instructions-bundle", async (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const patch = await c.req.json().catch(() => ({}));
    return ok(c, instructionsBundle(rowToJson(found.agent, "agent"), patch));
  });

  app.get("/agents/:id/instructions-bundle/file", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const path = c.req.query("path") ?? "AGENTS.md";
    return ok(c, instructionFile(path, ""));
  });

  app.put("/agents/:id/instructions-bundle/file", async (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const body = await c.req.json().catch(() => ({}));
    return ok(c, instructionFile(body.path ?? "AGENTS.md", body.content ?? ""));
  });

  app.delete("/agents/:id/instructions-bundle/file", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    return c.body(null, 204);
  });

  app.get("/agents/:id/skills", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    return ok(c, agentSkillSnapshot(found.agent));
  });

  app.post("/agents/:id/skills/sync", async (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const body = await c.req.json().catch(() => ({}));
    const metadata = parseJson(found.agent.metadata, {});
    metadata.desiredSkills = Array.isArray(body.desiredSkills) ? body.desiredSkills : [];
    getSqlite()
      .prepare("UPDATE agents SET metadata = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(metadata), nowEpoch(), found.agent.id);
    const updated = getSqlite().prepare("SELECT * FROM agents WHERE id = ?").get(found.agent.id) as Row;
    return ok(c, agentSkillSnapshot(updated));
  });

  app.get("/agents/:id/runtime-state", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    return ok(c, runtimeState(found.agent));
  });

  app.get("/agents/:id/task-sessions", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const rows = safeAll(
      getSqlite(),
      "SELECT * FROM agent_task_sessions WHERE agent_id = ? ORDER BY updated_at DESC",
      [found.agent.id],
    );
    return ok(c, rows.map((row) => taskSession(row, found.agent.runtime_type)));
  });

  app.post("/agents/:id/runtime-state/reset-session", async (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    if (body.taskKey) {
      db.prepare("DELETE FROM agent_task_sessions WHERE agent_id = ? AND task_key = ?").run(
        found.agent.id,
        body.taskKey,
      );
    } else {
      db.prepare("DELETE FROM agent_task_sessions WHERE agent_id = ?").run(found.agent.id);
    }
    return c.body(null, 204);
  });

  app.get("/agents/:id/keys", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const rows = safeAll(
      getSqlite(),
      "SELECT id, name, created_at, revoked_at FROM agent_api_keys WHERE agent_id = ? ORDER BY created_at DESC",
      [found.agent.id],
    );
    return ok(c, rows.map((row) => rowToJson(row)));
  });

  app.post("/agents/:id/keys", async (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const body = await c.req.json().catch(() => ({}));
    const id = randomUUID();
    const token = `pcp_${randomBytes(32).toString("hex")}`;
    const now = nowEpoch();
    getSqlite()
      .prepare(
        "INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        found.agent.id,
        found.agent.company_id,
        body.name ?? "default",
        createHash("sha256").update(token).digest("hex"),
        token.slice(0, 12),
        now,
      );
    return ok(c, { id, name: body.name ?? "default", token, createdAt: iso(now) }, 201);
  });

  app.delete("/agents/:id/keys/:keyId", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    getSqlite()
      .prepare("UPDATE agent_api_keys SET revoked_at = ? WHERE id = ? AND agent_id = ?")
      .run(nowEpoch(), c.req.param("keyId") as string, found.agent.id);
    return c.body(null, 204);
  });

  app.post("/agents/:id/heartbeat/invoke", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    return ok(c, createHeartbeatRun(found.agent, "on_demand", "manual", "Manual invocation"), 201);
  });

  app.post("/agents/:id/wakeup", async (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    const body = await c.req.json().catch(() => ({}));
    return ok(
      c,
      createWakeupRun(found.agent, body),
      201,
    );
  });

  app.post("/agents/:id/claude-login", (c) => {
    const found = findAgentForRequest(c);
    if ("response" in found) return found.response;
    return ok(c, {
      exitCode: 0,
      signal: null,
      timedOut: false,
      loginUrl: null,
      stdout: "",
      stderr: "",
    });
  });

  // Adapter and available skill discovery
  app.get("/skills/available", (c) => {
    const db = getSqlite();
    const columns = tableColumns(db, "company_skills");
    const sourceType = columns.has("source_type") ? "source_type" : "'manual' AS source_type";
    const trustLevel = columns.has("trust_level") ? "trust_level" : "'markdown_only' AS trust_level";
    const compatibility = columns.has("compatibility") ? "compatibility" : "'unknown' AS compatibility";
    const rows = safeAll(
      db,
      `SELECT DISTINCT key, name, description, ${sourceType}, ${trustLevel}, ${compatibility}
       FROM company_skills
       ORDER BY name ASC`,
    );
    return ok(c, { skills: rows });
  });

  app.get("/companies/:companyId/adapters/:type/models", companyScopeMiddleware(), (c) =>
    ok(c, listRuntimeModels(c.req.param("type") as string)),
  );

  app.get("/companies/:companyId/adapters/:type/detect-model", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const type = c.req.param("type") as string;
    const normalizedType = normalizeRuntimeType(type);
    const rows = safeAll(
      getSqlite(),
      "SELECT runtime_type, runtime_config FROM agents WHERE company_id = ? AND status != 'terminated' ORDER BY updated_at DESC",
      [companyId],
    );
    const runtimeConfigs = rows
      .filter((row) => normalizeRuntimeType(String(row.runtime_type ?? "")) === normalizedType)
      .map((row) => parseJson(row.runtime_config, {}))
      .filter(isPlainRecord);
    return ok(c, detectRuntimeModel(type, runtimeConfigs));
  });

  app.post("/companies/:companyId/adapters/:type/test-environment", companyScopeMiddleware(), async (c) => {
    const type = c.req.param("type") as string;
    const body = await c.req.json().catch(() => ({} as Row));
    const adapterConfig = isPlainRecord(body.adapterConfig)
      ? body.adapterConfig
      : isPlainRecord(body.runtimeConfig)
        ? body.runtimeConfig
        : {};
    return ok(c, await testRuntimeEnvironment(type, adapterConfig, {
      workingDirectory: typeof body.cwd === "string" ? body.cwd : undefined,
      env: stringRecord(body.env),
    }));
  });

  app.get("/adapters", (c) => ok(c, runtimeCatalog()));
  app.get("/adapters/:type/config-schema", (c) =>
    ok(c, runtimeConfigSchema(c.req.param("type") as string)),
  );

  app.post("/adapters/install", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const type = String(body.type ?? body.packageName ?? "external").replace(/^@/, "").replace(/[^a-z0-9_/-]+/gi, "_");
    return ok(c, {
      type,
      packageName: body.packageName ?? type,
      version: body.version ?? "local",
      installedAt: new Date().toISOString(),
    }, 201);
  });

  app.delete("/adapters/:type", (c) => c.body(null, 204));
  app.patch("/adapters/:type", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return ok(c, { type: c.req.param("type") as string, disabled: !!body.disabled, changed: false });
  });
  app.patch("/adapters/:type/override", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return ok(c, { type: c.req.param("type") as string, paused: !!body.paused, changed: false });
  });
  app.post("/adapters/:type/reload", (c) => {
    const type = c.req.param("type") as string;
    if (!isKnownAdapterType(type)) {
      return httpError(c, 404, "NOT_FOUND", "Adapter type not found");
    }
    return ok(c, { type, reloaded: true });
  });
  app.post("/adapters/:type/reinstall", (c) => {
    const type = c.req.param("type") as string;
    if (!isKnownAdapterType(type)) {
      return httpError(c, 404, "NOT_FOUND", "Adapter type not found");
    }
    return ok(c, { type, reinstalled: true });
  });

  // Heartbeat run extras
  app.get("/companies/:companyId/heartbeat-runs", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const clauses = ["company_id = ?"];
    const params: any[] = [companyId];
    const agentId = c.req.query("agentId");
    const status = c.req.query("status");
    const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
    if (agentId) {
      clauses.push("agent_id = ?");
      params.push(agentId);
    }
    if (status) {
      clauses.push("status = ?");
      params.push(status);
    }
    params.push(limit);
    const rows = safeAll(
      getSqlite(),
      `SELECT * FROM heartbeat_runs WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?`,
      params,
    );
    return ok(c, rows.map((row) => heartbeatRun(row)));
  });

  app.get("/heartbeat-runs/:id", (c) => {
    const row = safeGet(getSqlite(), "SELECT * FROM heartbeat_runs WHERE id = ?", [c.req.param("id") as string]);
    if (!row) return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    if (!canAccess(c, row.company_id)) return forbidden(c);
    return ok(c, heartbeatRun(row));
  });

  app.get("/heartbeat-runs/:id/events", (c) => {
    const db = getSqlite();
    const run = safeGet(db, "SELECT * FROM heartbeat_runs WHERE id = ?", [c.req.param("id") as string]);
    if (!run) return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    if (!canAccess(c, run.company_id)) return forbidden(c);
    const afterSeq = Math.max(Number(c.req.query("afterSeq") ?? 0) || 0, 0);
    const limit = Math.min(Number(c.req.query("limit") ?? 200) || 200, 500);
    const rows = tableColumns(db, "heartbeat_run_events").size > 0
      ? safeAll(
          db,
          "SELECT * FROM heartbeat_run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
          [run.id, afterSeq, limit],
        )
      : safeAll(
          db,
          "SELECT * FROM run_logs WHERE run_id = ? ORDER BY created_at ASC LIMIT ?",
          [run.id, limit],
        ).map((row, index) => ({
          id: index + 1,
          company_id: row.company_id,
          run_id: row.run_id,
          agent_id: run.agent_id,
          seq: afterSeq + index + 1,
          event_type: "log",
          stream: "system",
          level: row.level ?? "info",
          color: null,
          message: row.message,
          payload: row.data,
          created_at: row.created_at,
        }));
    return ok(c, rows.map((row) => heartbeatEvent(row)));
  });

  app.get("/heartbeat-runs/:id/log", (c) => {
    const runId = c.req.param("id") as string;
    const run = safeGet(getSqlite(), "SELECT * FROM heartbeat_runs WHERE id = ?", [runId]);
    if (!run) return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    if (!canAccess(c, run.company_id)) return forbidden(c);
    const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
    const limitBytes = Math.min(Number(c.req.query("limitBytes") ?? 256000) || 256000, 1_000_000);
    const rows = safeAll(getSqlite(), "SELECT * FROM run_logs WHERE run_id = ? ORDER BY created_at ASC", [runId]);
    const content = rows
      .map((row) => JSON.stringify(runLogChunk(row)))
      .join("\n")
      .concat(rows.length > 0 ? "\n" : "");
    const chunk = content.slice(offset, offset + limitBytes);
    const nextOffset = offset + chunk.length < content.length ? offset + chunk.length : undefined;
    return ok(c, {
      runId,
      store: run.log_store ?? "inline",
      logRef: run.log_ref ?? runId,
      content: chunk,
      ...(nextOffset === undefined ? {} : { nextOffset }),
    });
  });

  app.get("/heartbeat-runs/:id/workspace-operations", (c) => {
    const db = getSqlite();
    const runId = c.req.param("id") as string;
    const rows = safeAll(
      db,
      hasColumn(db, "workspace_operations", "heartbeat_run_id")
        ? "SELECT * FROM workspace_operations WHERE heartbeat_run_id = ? ORDER BY created_at DESC"
        : "SELECT * FROM workspace_operations WHERE id = ? AND 1 = 0",
      [runId],
    );
    return ok(c, rows.map((row) => workspaceOperation(row)));
  });

  app.get("/workspace-operations/:id/log", (c) => {
    const id = c.req.param("id") as string;
    return ok(c, {
      operationId: id,
      store: "inline",
      logRef: id,
      content: "",
      nextOffset: 0,
    });
  });

  app.get("/instance/scheduler-heartbeats", (c) => {
    const rows = safeAll(
      getSqlite(),
      `SELECT a.*, c.name AS company_name, c.issue_prefix AS company_issue_prefix
       FROM agents a JOIN companies c ON c.id = a.company_id
       WHERE a.status != 'terminated'
       ORDER BY a.created_at DESC`,
      [],
    );
    return ok(c, rows.map((row) => ({
      id: row.id,
      companyId: row.company_id,
      companyName: row.company_name,
      companyIssuePrefix: row.company_issue_prefix,
      agentName: row.name,
      agentUrlKey: row.url_key,
      role: row.role,
      title: row.title,
      status: row.status,
      adapterType: row.runtime_type,
      intervalSec: 300,
      heartbeatEnabled: false,
      schedulerActive: false,
      lastHeartbeatAt: row.last_heartbeat_at ? iso(row.last_heartbeat_at) : null,
    })));
  });

  app.get("/issues/:issueId/live-runs", (c) => {
    const issue = issueForRunLookup(c, c.req.param("issueId") as string);
    if ("response" in issue) return issue.response;
    return ok(c, liveRunsForIssue(issue.issue.id));
  });
  app.get("/issues/:issueId/active-run", (c) => {
    const issue = issueForRunLookup(c, c.req.param("issueId") as string);
    if ("response" in issue) return issue.response;
    const active = activeRunForIssue(issue.issue);
    return ok(c, active);
  });

  app.get("/companies/:companyId/live-runs", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const rows = safeAll(
      getSqlite(),
      `SELECT hr.*, a.name AS agent_name, a.runtime_type AS adapter_type
       FROM heartbeat_runs hr
       LEFT JOIN agents a ON a.id = hr.agent_id
       WHERE hr.company_id = ? AND hr.status IN ('queued', 'running')
       ORDER BY hr.created_at DESC`,
      [companyId],
    );
    return ok(c, rows.map((row) => liveRun(row)));
  });

  // Inbox dismissals
  app.get("/companies/:companyId/inbox-dismissals", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const actor = c.get("actor") as Actor | undefined;
    const userId = actor?.id ?? "__local_board__";
    const keyPrefix = `${companyId}:`;
    const rows = safeAll(
      getSqlite(),
      "SELECT * FROM inbox_dismissals WHERE company_id = ? AND user_id = ? ORDER BY dismissed_at DESC",
      [companyId, userId],
    );
    return ok(
      c,
      rows.map((row) => {
        const json = rowToJson(row);
        if (typeof json.itemKey === "string" && json.itemKey.startsWith(keyPrefix)) {
          json.itemKey = json.itemKey.slice(keyPrefix.length);
        }
        return json;
      }),
    );
  });
  app.post("/companies/:companyId/inbox-dismissals", companyScopeMiddleware(), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const companyId = c.req.param("companyId") as string;
    const actor = c.get("actor") as Actor | undefined;
    const db = getSqlite();
    const userId = actor?.id ?? "__local_board__";
    const rawItemKey = typeof body.itemKey === "string" ? body.itemKey.trim() : "";
    if (!rawItemKey) {
      return httpError(c, 400, "VALIDATION", "itemKey is required");
    }
    const scopedKey = rawItemKey.startsWith(`${companyId}:`) ? rawItemKey : `${companyId}:${rawItemKey}`;
    const now = nowEpoch();
    const existing = safeGet(
      db,
      `SELECT id
       FROM inbox_dismissals
       WHERE company_id = ?
         AND user_id = ?
         AND item_key IN (?, ?)
       ORDER BY CASE WHEN item_key = ? THEN 0 ELSE 1 END
       LIMIT 1`,
      [companyId, userId, scopedKey, rawItemKey, scopedKey],
    );

    if (existing?.id) {
      db.prepare(
        `UPDATE inbox_dismissals
         SET item_key = ?, dismissed_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(scopedKey, now, now, existing.id);
      const row = safeGet(db, "SELECT * FROM inbox_dismissals WHERE id = ?", [existing.id]);
      const json = rowToJson(row);
      if (typeof json.itemKey === "string" && json.itemKey.startsWith(`${companyId}:`)) {
        json.itemKey = json.itemKey.slice(companyId.length + 1);
      }
      return ok(c, json);
    }

    const id = randomUUID();
    insertAvailable(db, "inbox_dismissals", {
      id,
      company_id: companyId,
      user_id: userId,
      item_key: scopedKey,
      dismissed_at: now,
      created_at: now,
      updated_at: now,
    });

    const row = safeGet(db, "SELECT * FROM inbox_dismissals WHERE id = ?", [id]);
    const json = rowToJson(row);
    if (typeof json.itemKey === "string" && json.itemKey.startsWith(`${companyId}:`)) {
      json.itemKey = json.itemKey.slice(companyId.length + 1);
    }
    return ok(c, json, 201);
  });

  // Secret provider discovery
  app.get("/companies/:companyId/secret-providers", companyScopeMiddleware(), (c) =>
    ok(c, [
      {
        provider: "local",
        label: "Local",
        available: true,
        supportsExternalRef: false,
      },
    ]),
  );

  app.post("/companies/:companyId/skills/import", companyScopeMiddleware(), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    if (!Array.isArray(body?.skills)) {
      return httpError(c, 400, "VALIDATION", "skills must be an array");
    }
    return ok(c, importSkillObjects(c.req.param("companyId") as string, body.skills));
  });
  app.post("/companies/:companyId/skills/scan-projects", companyScopeMiddleware(), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return ok(c, scanProjectWorkspaceSkills(c.req.param("companyId") as string, body));
  });
  app.get("/companies/:companyId/skills/:skillId/update-status", companyScopeMiddleware(), (c) => {
    const skill = getSkill(c.req.param("companyId") as string, c.req.param("skillId") as string);
    if (!skill) return httpError(c, 404, "NOT_FOUND", "Skill not found");
    if (skill.source_ref) {
      return ok(c, {
        supported: true,
        reason: null,
        trackingRef: skill.source_ref,
        currentRef: skill.source_ref,
        latestRef: skill.source_ref,
        hasUpdate: false,
      });
    }
    return ok(c, {
      supported: false,
      reason: "Skill has no tracked source",
      trackingRef: null,
      currentRef: null,
      latestRef: null,
      hasUpdate: false,
    });
  });
  app.get("/companies/:companyId/skills/:skillId/files", companyScopeMiddleware(), (c) => {
    const skill = getSkill(c.req.param("companyId") as string, c.req.param("skillId") as string);
    if (!skill) return httpError(c, 404, "NOT_FOUND", "Skill not found");
    const path = c.req.query("path") ?? "SKILL.md";
    return ok(c, skillFile(skill, path, skill.markdown ?? ""));
  });
  app.patch("/companies/:companyId/skills/:skillId/files", companyScopeMiddleware(), async (c) => {
    const skill = getSkill(c.req.param("companyId") as string, c.req.param("skillId") as string);
    if (!skill) return httpError(c, 404, "NOT_FOUND", "Skill not found");
    const body = await c.req.json().catch(() => ({}));
    if (hasColumn(getSqlite(), "company_skills", "markdown")) {
      getSqlite().prepare("UPDATE company_skills SET markdown = ?, updated_at = ? WHERE id = ?").run(
        body.content ?? "",
        nowEpoch(),
        skill.id,
      );
    }
    return ok(c, skillFile(skill, body.path ?? "SKILL.md", body.content ?? ""));
  });
  app.post("/companies/:companyId/skills/:skillId/install-update", companyScopeMiddleware(), (c) => {
    const skill = getSkill(c.req.param("companyId") as string, c.req.param("skillId") as string);
    if (!skill) return httpError(c, 404, "NOT_FOUND", "Skill not found");
    return ok(c, skillDetail(skill));
  });
  app.get("/companies/:companyId/skills/:skillId", companyScopeMiddleware(), (c) => {
    const skill = getSkill(c.req.param("companyId") as string, c.req.param("skillId") as string);
    if (!skill) return httpError(c, 404, "NOT_FOUND", "Skill not found");
    return ok(c, skillDetail(skill));
  });
  app.delete("/companies/:companyId/skills/:skillId", companyScopeMiddleware(), (c) => {
    const skill = getSkill(c.req.param("companyId") as string, c.req.param("skillId") as string);
    if (!skill) return httpError(c, 404, "NOT_FOUND", "Skill not found");
    getSqlite().prepare("DELETE FROM company_skills WHERE id = ?").run(skill.id);
    return c.body(null, 204);
  });

  // Costs and budgets
  app.get("/companies/:companyId/costs/summary", companyScopeMiddleware(), (c) =>
    ok(c, costSummary(c.req.param("companyId") as string, c.req.query("from"), c.req.query("to"))),
  );
  app.get("/companies/:companyId/costs/by-agent-model", companyScopeMiddleware(), (c) =>
    ok(c, costByAgentModel(c.req.param("companyId") as string, c.req.query("from"), c.req.query("to"))),
  );
  app.get("/companies/:companyId/costs/by-provider", companyScopeMiddleware(), (c) =>
    ok(c, costByProvider(c.req.param("companyId") as string, c.req.query("from"), c.req.query("to"))),
  );
  app.get("/companies/:companyId/costs/by-biller", companyScopeMiddleware(), (c) =>
    ok(c, costByBiller(c.req.param("companyId") as string, c.req.query("from"), c.req.query("to"))),
  );
  app.get("/companies/:companyId/costs/finance-summary", companyScopeMiddleware(), (c) =>
    ok(c, financeSummary(c.req.param("companyId") as string, c.req.query("from"), c.req.query("to"))),
  );
  app.get("/companies/:companyId/costs/finance-by-biller", companyScopeMiddleware(), (c) =>
    ok(c, financeByBiller(c.req.param("companyId") as string, c.req.query("from"), c.req.query("to"))),
  );
  app.get("/companies/:companyId/costs/finance-by-kind", companyScopeMiddleware(), (c) =>
    ok(c, financeByKind(c.req.param("companyId") as string, c.req.query("from"), c.req.query("to"))),
  );
  app.get("/companies/:companyId/costs/finance-events", companyScopeMiddleware(), (c) =>
    ok(c, financeEvents(c.req.param("companyId") as string, c.req.query("from"), c.req.query("to"), c.req.query("limit"))),
  );
  app.post("/companies/:companyId/costs/finance-events", companyScopeMiddleware(), async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json().catch(() => ({})) as Row;
    const id = randomUUID();
    const now = nowEpoch();
    const db = getSqlite();
    db.prepare(
      `INSERT INTO finance_events (id, company_id, agent_id, issue_id, project_id, goal_id,
         heartbeat_run_id, cost_event_id, billing_code, kind, event_kind, description,
         direction, debit_cents, credit_cents, amount_cents, unit, quantity,
         provider, biller, model, currency, estimated, metadata_json, occurred_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      companyId,
      body.agentId ?? null,
      body.issueId ?? null,
      body.projectId ?? null,
      body.goalId ?? null,
      body.heartbeatRunId ?? null,
      body.costEventId ?? null,
      body.billingCode ?? null,
      body.eventKind ?? "usage",
      body.eventKind ?? "usage",
      body.description ?? null,
      body.direction ?? "debit",
      body.direction === "credit" ? 0 : (body.amountCents ?? 0),
      body.direction === "credit" ? (body.amountCents ?? 0) : 0,
      body.amountCents ?? 0,
      body.unit ?? null,
      body.quantity ?? null,
      body.provider ?? null,
      body.biller ?? "api",
      body.model ?? null,
      body.currency ?? "USD",
      body.estimated ? 1 : 0,
      body.metadataJson ? JSON.stringify(body.metadataJson) : null,
      now,
      now,
    );
    return ok(c, { id, companyId }, 201);
  });
  app.get("/companies/:companyId/costs/window-spend", companyScopeMiddleware(), (c) =>
    ok(c, costWindowSpend(c.req.param("companyId") as string)),
  );
  app.get("/companies/:companyId/costs/quota-windows", companyScopeMiddleware(), (c) =>
    ok(c, quotaWindows(c.req.param("companyId") as string)),
  );

  app.get("/companies/:companyId/budgets/overview", companyScopeMiddleware(), (c) =>
    ok(c, budgetOverview(c.req.param("companyId") as string)),
  );
  app.post("/companies/:companyId/budgets/policies", companyScopeMiddleware(), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return ok(c, upsertBudgetPolicy(c.req.param("companyId") as string, body), 201);
  });
  app.post("/companies/:companyId/budget-incidents/:id/resolve", companyScopeMiddleware(), async (c) => {
    const id = c.req.param("id") as string;
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json().catch(() => ({})) as Row;
    const actionRaw = body?.action ?? "keep_paused";
    const action = actionRaw === "raise_budget_and_resume" ? "raise_and_resume" : actionRaw;
    if (action !== "keep_paused" && action !== "raise_and_resume") {
      return httpError(c, 400, "VALIDATION", "action must be keep_paused or raise_budget_and_resume");
    }

    const providedAmount = body?.amount ?? body?.newAmount ?? body?.budgetAmount;
    let amount: number | undefined;
    if (providedAmount !== undefined) {
      amount = Number(providedAmount);
      if (!Number.isFinite(amount) || amount < 0) {
        return httpError(c, 400, "VALIDATION", "amount must be a non-negative number");
      }
    }

    const resolved = budgetService.resolveIncident(companyId, id, action, { amount });
    if (!resolved) return httpError(c, 404, "NOT_FOUND", "Budget incident not found");
    return ok(c, budgetIncident(safeGet(getSqlite(), "SELECT * FROM budget_incidents WHERE id = ? AND company_id = ?", [id, companyId])!));
  });

  // Top-level issue aliases
  app.get("/issues/:id", (c) => {
    const issue = getIssue(c.req.param("id") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    return ok(c, issueDetail(issue));
  });
  app.patch("/issues/:id", async (c) => {
    const issue = getIssue(c.req.param("id") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const body = await c.req.json().catch(() => ({}));
    updateByMap("issues", issue.id, body, {
      title: "title",
      description: "description",
      status: "status",
      priority: "priority",
      agentAssigneeId: "agent_assignee_id",
      assigneeAgentId: "agent_assignee_id",
      assigneeUserId: "human_assignee_id",
      humanAssigneeId: "human_assignee_id",
      projectId: "project_id",
      projectWorkspaceId: "project_workspace_id",
      goalId: "goal_id",
      parentId: "parent_id",
      billingCode: "billing_code",
      executionPolicy: "execution_policy",
      executionState: "execution_state",
      executionWorkspaceId: "execution_workspace_id",
      executionWorkspacePreference: "execution_workspace_preference",
    }, {
      assigneeAdapterOverrides: "assignee_runtime_overrides",
    });
    const updated = getIssue(issue.id);
    return ok(c, issueDetail(updated));
  });
  app.delete("/issues/:id", (c) => {
    const issue = getIssue(c.req.param("id") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    getSqlite().prepare("DELETE FROM issues WHERE id = ?").run(issue.id);
    return c.body(null, 204);
  });
  app.post("/issues/:id/checkout", async (c) => {
    const issue = getIssue(c.req.param("id") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const body = await c.req.json().catch(() => ({}));
    const actor = c.get("actor") as Actor;
    const runId = typeof body.runId === "string" && body.runId.trim() ? body.runId.trim() : randomUUID();
    const agentId = actor.type === "agent"
      ? actor.agentId
      : firstString(body.agentId, body.agentAssigneeId, body.assigneeAgentId, issue.agent_assignee_id);
    if (!agentId) return httpError(c, 400, "VALIDATION", "agentId is required");
    if (actor.type === "agent" && firstString(body.agentId, body.agentAssigneeId, body.assigneeAgentId) && firstString(body.agentId, body.agentAssigneeId, body.assigneeAgentId) !== actor.agentId) {
      return httpError(c, 403, "FORBIDDEN", "Agent cannot checkout for another agent");
    }

    const result = issueService.checkout(issue.company_id, issue.id, agentId, runId, {
      expectedStatuses: parseExpectedStatuses(body),
      executionAgentKey: typeof body.agentKey === "string" ? body.agentKey : agentId,
      staleAfterSeconds: parsePositiveNumber(body.staleAfterSeconds ?? body.staleLockSeconds),
    });
    if (!result.success) return checkoutError(c, result as Record<string, any>);
    return ok(c, issueDetail(getIssue(issue.id)));
  });
  app.post("/issues/:id/release", (c) => {
    const issue = getIssue(c.req.param("id") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    getSqlite()
      .prepare("UPDATE issues SET checkout_run_id = NULL, execution_run_id = NULL, updated_at = ? WHERE id = ?")
      .run(nowEpoch(), issue.id);
    return ok(c, issueDetail(getIssue(issue.id)));
  });

  app.get("/issues/:issueId/comments", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const { limit, offset } = paginate(c);
    const rows = safeAll(
      getSqlite(),
      "SELECT * FROM comments WHERE issue_id = ? ORDER BY created_at ASC LIMIT ? OFFSET ?",
      [issue.id, limit, offset],
    );
    return ok(c, rows.map((row) => comment(row)));
  });
  app.post("/issues/:issueId/comments", async (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const body = await c.req.json().catch(() => ({}));
    if (!body.body) return httpError(c, 400, "VALIDATION", "body is required");
    const actor = c.get("actor") as Actor;
    const id = randomUUID();
    const now = nowEpoch();
    getSqlite()
      .prepare(
        "INSERT INTO comments (id, company_id, issue_id, author_type, author_id, body, heartbeat_run_id, mentioned_agents, mentioned_projects, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)",
      )
      .run(id, issue.company_id, issue.id, actor?.type ?? "board", actor?.id ?? "__local_board__", body.body, body.heartbeatRunId ?? null, now, now);
    const row = safeGet(getSqlite(), "SELECT * FROM comments WHERE id = ?", [id]);
    return ok(c, comment(row), 201);
  });

  app.get("/issues/:issueId/activity", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    return ok(c, activityForIssue(issue.id));
  });
  app.get("/issues/:issueId/runs", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const rows = safeAll(
      getSqlite(),
      "SELECT * FROM heartbeat_runs WHERE issue_id = ? OR id = ? OR id = ? ORDER BY created_at DESC",
      [issue.id, issue.checkout_run_id, issue.execution_run_id],
    );
    return ok(c, rows.map((row) => ({
      runId: row.id,
      status: row.status,
      agentId: row.agent_id,
      adapterType: agentAdapter(row.agent_id),
      startedAt: row.started_at ? iso(row.started_at) : null,
      finishedAt: row.finished_at ? iso(row.finished_at) : null,
      createdAt: iso(row.created_at),
      invocationSource: row.source ?? "on_demand",
      usageJson: null,
      resultJson: null,
      logBytes: row.log_bytes ?? null,
    })));
  });
  app.get("/heartbeat-runs/:runId/issues", (c) => {
    const runId = c.req.param("runId") as string;
    const run = safeGet(getSqlite(), "SELECT company_id FROM heartbeat_runs WHERE id = ?", [runId]);
    if (!run) return httpError(c, 404, "NOT_FOUND", "Heartbeat run not found");
    if (!canAccess(c, run.company_id)) return forbidden(c);
    const rows = safeAll(
      getSqlite(),
      "SELECT id, identifier, title, status, priority FROM issues WHERE checkout_run_id = ? OR execution_run_id = ? OR origin_run_id = ? ORDER BY created_at DESC",
      [runId, runId, runId],
    );
    return ok(c, rows.map((row) => ({
      issueId: row.id,
      identifier: row.identifier,
      title: row.title,
      status: row.status,
      priority: row.priority,
    })));
  });

  app.get("/issues/:issueId/documents", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    return ok(c, documentsForIssue(issue.id));
  });
  app.get("/issues/:issueId/documents/:key", (c) => documentByKeyResponse(c));
  app.put("/issues/:issueId/documents/:key", async (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const body = await c.req.json().catch(() => ({}));
    const key = c.req.param("key") as string;
    const db = getSqlite();
    const existing = safeGet(db, "SELECT * FROM documents WHERE issue_id = ? AND key = ?", [issue.id, key]);
    const now = nowEpoch();
    if (existing) {
      db.prepare("UPDATE documents SET body = ?, updated_at = ? WHERE id = ?").run(body.body ?? "", now, existing.id);
      return ok(c, documentRow(safeGet(db, "SELECT * FROM documents WHERE id = ?", [existing.id])));
    }
    const id = randomUUID();
    db.prepare("INSERT INTO documents (id, company_id, issue_id, key, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      id,
      issue.company_id,
      issue.id,
      key,
      body.body ?? "",
      now,
      now,
    );
    return ok(c, documentRow(safeGet(db, "SELECT * FROM documents WHERE id = ?", [id])), 201);
  });
  app.get("/issues/:issueId/documents/:key/revisions", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const doc = safeGet(getSqlite(), "SELECT * FROM documents WHERE issue_id = ? AND key = ?", [issue.id, c.req.param("key") as string]);
    if (!doc) return ok(c, []);
    const rows = safeAll(getSqlite(), "SELECT * FROM document_revisions WHERE document_id = ? ORDER BY created_at DESC", [doc.id]);
    return ok(c, rows.map((row, index) => documentRevision(row, doc, index + 1)));
  });
  app.post("/issues/:issueId/documents/:key/revisions/:revisionId/restore", (c) => documentByKeyResponse(c));
  app.delete("/issues/:issueId/documents/:key", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    getSqlite().prepare("DELETE FROM documents WHERE issue_id = ? AND key = ?").run(issue.id, c.req.param("key") as string);
    return c.body(null, 204);
  });

  app.get("/issues/:issueId/attachments", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const rows = safeAll(
      getSqlite(),
      "SELECT a.*, ast.provider, ast.object_key, ast.content_type, ast.byte_size, ast.hash, ast.original_filename, ast.content_path FROM attachments a LEFT JOIN assets ast ON ast.id = a.asset_id WHERE a.issue_id = ? ORDER BY a.created_at DESC",
      [issue.id],
    );
    return ok(c, rows.map((row) => attachment(row)));
  });
  app.delete("/attachments/:id", (c) => {
    const attachment = safeGet(getSqlite(), "SELECT id, company_id FROM attachments WHERE id = ?", [c.req.param("id") as string]);
    if (!attachment) return httpError(c, 404, "NOT_FOUND", "Attachment not found");
    if (!canAccess(c, attachment.company_id)) return forbidden(c);
    // Top-level attachment deletion previously skipped company authorization.
    getSqlite().prepare("DELETE FROM attachments WHERE id = ?").run(attachment.id);
    return c.body(null, 204);
  });

  app.get("/issues/:issueId/approvals", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const rows = safeAll(getSqlite(), "SELECT * FROM approvals WHERE linked_issue_id = ? ORDER BY created_at DESC", [issue.id]);
    return ok(c, rows.map((row) => rowToJson(row)));
  });
  app.post("/issues/:issueId/approvals", async (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    const body = await c.req.json().catch(() => ({}));
    if (body.approvalId) {
      getSqlite().prepare("UPDATE approvals SET linked_issue_id = ?, updated_at = ? WHERE id = ?").run(
        issue.id,
        nowEpoch(),
        body.approvalId,
      );
    }
    const rows = safeAll(getSqlite(), "SELECT * FROM approvals WHERE linked_issue_id = ? ORDER BY created_at DESC", [issue.id]);
    return ok(c, rows.map((row) => rowToJson(row)));
  });
  app.delete("/issues/:issueId/approvals/:approvalId", (c) => {
    const issue = getIssue(c.req.param("issueId") as string);
    if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
    if (!canAccess(c, issue.company_id)) return forbidden(c);
    getSqlite().prepare("UPDATE approvals SET linked_issue_id = NULL, updated_at = ? WHERE id = ? AND company_id = ?").run(
      nowEpoch(),
      c.req.param("approvalId") as string,
      issue.company_id,
    );
    return c.body(null, 204);
  });

  // Top-level approvals/goals/projects/routines aliases
  app.get("/approvals/:id", (c) => approvalResponse(c));
  app.post("/approvals/:id/approve", async (c) => decideApproval(c, "approved"));
  app.post("/approvals/:id/reject", async (c) => decideApproval(c, "rejected"));
  app.post("/approvals/:id/request-revision", async (c) => decideApproval(c, "revision_requested"));
  app.post("/approvals/:id/resubmit", async (c) => decideApproval(c, "pending"));
  app.get("/approvals/:id/comments", (c) => {
    const approval = getApproval(c.req.param("id") as string);
    if (!approval) return httpError(c, 404, "NOT_FOUND", "Approval not found");
    if (!canAccess(c, approval.company_id)) return forbidden(c);
    const rows = safeAll(getSqlite(), "SELECT * FROM approval_comments WHERE approval_id = ? ORDER BY created_at ASC", [
      approval.id,
    ]);
    return ok(c, rows.map((row) => rowToJson(row)));
  });
  app.post("/approvals/:id/comments", async (c) => {
    const approval = getApproval(c.req.param("id") as string);
    if (!approval) return httpError(c, 404, "NOT_FOUND", "Approval not found");
    if (!canAccess(c, approval.company_id)) return forbidden(c);
    const body = await c.req.json().catch(() => ({}));
    if (!body.body) return httpError(c, 400, "VALIDATION", "body is required");
    const actor = c.get("actor") as Actor;
    const id = randomUUID();
    getSqlite()
      .prepare("INSERT INTO approval_comments (id, approval_id, company_id, author_type, author_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, approval.id, approval.company_id, actor?.type ?? "board", actor?.id ?? "__local_board__", body.body, nowEpoch());
    return ok(c, rowToJson(safeGet(getSqlite(), "SELECT * FROM approval_comments WHERE id = ?", [id])), 201);
  });
  app.get("/approvals/:id/issues", (c) => {
    const approval = getApproval(c.req.param("id") as string);
    if (!approval) return httpError(c, 404, "NOT_FOUND", "Approval not found");
    if (!canAccess(c, approval.company_id)) return forbidden(c);
    if (!approval.linked_issue_id) return ok(c, []);
    const issue = getIssue(approval.linked_issue_id);
    return ok(c, issue ? [issueDetail(issue)] : []);
  });

  app.get("/goals/:id", (c) => entityById(c, "goals", "Goal not found"));
  app.patch("/goals/:id", async (c) => patchEntity(c, "goals", {
    title: "title",
    description: "description",
    level: "level",
    status: "status",
    parentId: "parent_id",
    ownerAgentId: "owner_agent_id",
  }));
  app.delete("/goals/:id", (c) => deleteEntity(c, "goals", "Goal not found"));

  app.get("/projects/:id", (c) => projectResponse(c));
  app.patch("/projects/:id", async (c) => patchProject(c));
  app.delete("/projects/:id", (c) => deleteEntity(c, "projects", "Project not found"));
  app.get("/projects/:id/workspaces", (c) => {
    const project = getProjectForRequest(c);
    if ("response" in project) return project.response;
    const rows = safeAll(getSqlite(), "SELECT * FROM project_workspaces WHERE project_id = ? ORDER BY created_at ASC", [
      project.row.id,
    ]);
    return ok(c, rows.map((row) => rowToJson(row)));
  });
  app.post("/projects/:id/workspaces", async (c) => createProjectWorkspace(c));
  app.patch("/projects/:id/workspaces/:workspaceId", async (c) => patchProjectWorkspace(c));
  app.delete("/projects/:id/workspaces/:workspaceId", (c) => {
    const workspace = safeGet(getSqlite(), "SELECT * FROM project_workspaces WHERE id = ?", [c.req.param("workspaceId") as string]);
    if (!workspace) return httpError(c, 404, "NOT_FOUND", "Workspace not found");
    if (!canAccess(c, workspace.company_id)) return forbidden(c);
    getSqlite().prepare("DELETE FROM project_workspaces WHERE id = ?").run(workspace.id);
    return c.body(null, 204);
  });
  app.post("/projects/:id/workspaces/:workspaceId/runtime-services/:action", (c) => {
    const workspace = safeGet(getSqlite(), "SELECT * FROM project_workspaces WHERE id = ?", [c.req.param("workspaceId") as string]);
    if (!workspace) return httpError(c, 404, "NOT_FOUND", "Workspace not found");
    if (!canAccess(c, workspace.company_id)) return forbidden(c);
    return ok(c, { workspace: rowToJson(workspace), operation: ephemeralOperation(workspace.company_id, c.req.param("action") as string) });
  });

  app.get("/routines/:id", (c) => routineResponse(c));
  app.patch("/routines/:id", async (c) => patchRoutine(c));
  app.get("/routines/:id/runs", (c) => listRoutineRuns(c));
  app.post("/routines/:id/triggers", async (c) => createRoutineTrigger(c));
  app.post("/routines/:id/run", async (c) => createRoutineRun(c));
  app.patch("/routine-triggers/:id", async (c) => patchRoutineTrigger(c));
  app.delete("/routine-triggers/:id", async (c) => {
    const trigger = safeGet(getSqlite(), "SELECT * FROM routine_triggers WHERE id = ?", [c.req.param("id") as string]);
    if (!trigger) return httpError(c, 404, "NOT_FOUND", "Trigger not found");
    if (!canAccess(c, trigger.company_id)) return forbidden(c);
    await routineService.removeGatewayCronForTrigger(trigger.id);
    routineService.deleteTrigger(trigger.company_id, trigger.routine_id, trigger.id);
    return c.body(null, 204);
  });
  app.post("/routine-triggers/:id/rotate-secret", (c) => {
    const trigger = safeGet(getSqlite(), "SELECT * FROM routine_triggers WHERE id = ?", [c.req.param("id") as string]);
    if (!trigger) return httpError(c, 404, "NOT_FOUND", "Trigger not found");
    if (!canAccess(c, trigger.company_id)) return forbidden(c);
    try {
      const rotated = routineService.rotateTriggerSecret(trigger.company_id, trigger.id);
      if (!rotated) return httpError(c, 404, "NOT_FOUND", "Trigger not found");
      return ok(c, {
        trigger: normalizeRoutineTrigger(rotated.trigger),
        secretMaterial: {
          webhookUrl: `/api/webhooks/routines/${rotated.webhookPublicId}`,
          webhookSecret: rotated.signingSecret,
        },
      });
    } catch (error) {
      return httpError(
        c,
        400,
        "VALIDATION",
        error instanceof Error ? error.message : "Unable to rotate routine trigger secret",
      );
    }
  });

  // Execution workspaces
  app.get("/companies/:companyId/execution-workspaces", companyScopeMiddleware(), (c) => {
    const companyId = c.req.param("companyId") as string;
    const filters = {
      projectWorkspaceId: c.req.query("projectWorkspaceId"),
      issueId: c.req.query("issueId"),
      status: c.req.query("status"),
    };
    const clauses = ["company_id = ?"];
    const params: any[] = [companyId];
    if (filters.projectWorkspaceId) {
      clauses.push("project_workspace_id = ?");
      params.push(filters.projectWorkspaceId);
    }
    if (filters.issueId) {
      clauses.push("issue_id = ?");
      params.push(filters.issueId);
    }
    if (filters.status) {
      clauses.push("status = ?");
      params.push(filters.status);
    }
    const rows = safeAll(
      getSqlite(),
      `SELECT * FROM execution_workspaces WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC`,
      params,
    );
    return ok(c, rows.map((row) => rowToJson(enrichRow(row, "record"))));
  });
  app.get("/execution-workspaces/:id/close-readiness", (c) => ok(c, closeReadiness(c.req.param("id") as string)));
  app.get("/execution-workspaces/:id/workspace-operations", (c) => {
    const id = c.req.param("id") as string;
    const sql = hasColumn(getSqlite(), "workspace_operations", "execution_workspace_id")
      ? "SELECT * FROM workspace_operations WHERE execution_workspace_id = ? ORDER BY created_at DESC"
      : "SELECT * FROM workspace_operations WHERE workspace_id = ? ORDER BY created_at DESC";
    const rows = safeAll(getSqlite(), sql, [id]);
    return ok(c, rows.map((row) => workspaceOperation(row)));
  });
  app.post("/execution-workspaces/:id/runtime-services/:action", (c) => {
    const workspace = safeGet(getSqlite(), "SELECT * FROM execution_workspaces WHERE id = ?", [c.req.param("id") as string]);
    if (!workspace) return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    return ok(c, { workspace: rowToJson(enrichRow(workspace, "executionWorkspace")), operation: ephemeralOperation(workspace.company_id, c.req.param("action") as string) });
  });
  app.patch("/execution-workspaces/:id", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    updateByMap("execution_workspaces", c.req.param("id") as string, body, {
      status: "status",
      branch: "branch",
      localPath: "local_path",
      provider: "provider",
    }, {
      config: "config",
    });
    const row = safeGet(getSqlite(), "SELECT * FROM execution_workspaces WHERE id = ?", [c.req.param("id") as string]);
    if (!row) return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    return ok(c, rowToJson(enrichRow(row, "record")));
  });

  // Access route gaps
  app.post("/companies/:companyId/openclaw/invite-prompt", companyScopeMiddleware(), async (c) =>
    createInviteResponse(c, await c.req.json().catch(() => ({}))),
  );
  app.get("/invites/:token/onboarding", (c) => ok(c, inviteOnboarding(c.req.param("token") as string)));
  app.post("/join-requests/:id/claim-api-key", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const request = safeGet(getSqlite(), "SELECT * FROM join_requests WHERE id = ?", [c.req.param("id") as string]);
    if (!request) return httpError(c, 404, "NOT_FOUND", "Join request not found");
    const agent = request.agent_id
      ? safeGet(getSqlite(), "SELECT * FROM agents WHERE id = ?", [request.agent_id])
      : null;
    if (!agent) return httpError(c, 409, "NOT_READY", "No agent key is available for this request");
    const key = createAgentKey(agent, "claim");
    return ok(c, {
      keyId: key.id,
      token: key.token,
      agentId: agent.id,
      createdAt: key.createdAt,
      claimSecretAccepted: !!body.claimSecret,
    });
  });
  app.get("/board-claim/:token", (c) => ok(c, {
    status: "expired",
    requiresSignIn: false,
    expiresAt: null,
    claimedByUserId: null,
  }));
  app.post("/board-claim/:token/claim", (c) => ok(c, { claimed: true, userId: "__local_board__" }));
  app.get("/cli-auth/challenges/:id", (c) => cliAuthChallengeResponse(c));
  app.post("/cli-auth/challenges/:id/approve", (c) => updateCliAuthChallenge(c, "approved"));
  app.post("/cli-auth/challenges/:id/cancel", (c) => updateCliAuthChallenge(c, "cancelled"));

  return app;
}

function ok(c: any, value: any, status = 200) {
  return c.json(value, status as any);
}

function forbidden(c: any) {
  return c.json({ error: { code: "FORBIDDEN", message: "Access denied" } }, 403);
}

function rowToJson(row: any, entityType?: string): any {
  return enrichRow(toJson(row), entityType);
}

function safeGet(db: Db, sql: string, params: any[] = []): Row | null {
  try {
    return (db.prepare(sql).get(...params) as Row | undefined) ?? null;
  } catch {
    return null;
  }
}

function safeAll(db: Db, sql: string, params: any[] = []): Row[] {
  try {
    return db.prepare(sql).all(...params) as Row[];
  } catch {
    return [];
  }
}

function count(db: Db, table: string, where: string, params: any[] = []): number {
  if (!identifier(table)) return 0;
  const row = safeGet(db, `SELECT COUNT(*) AS cnt FROM ${table} WHERE ${where}`, params);
  return Number(row?.cnt ?? 0);
}

function identifier(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}

function tableColumns(db: Db, table: string): Set<string> {
  if (!identifier(table)) return new Set();
  const rows = safeAll(db, `PRAGMA table_info(${table})`);
  return new Set(rows.map((row) => String(row.name)));
}

function hasColumn(db: Db, table: string, column: string): boolean {
  return tableColumns(db, table).has(column);
}

function insertAvailable(db: Db, table: string, values: Row) {
  if (!identifier(table)) return;
  const columns = tableColumns(db, table);
  const keys = Object.keys(values).filter((key) => columns.has(key) && identifier(key));
  if (keys.length === 0) return;
  db.prepare(
    `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
  ).run(...keys.map((key) => values[key]));
}

function updateByMap(table: string, id: string, body: Row, scalar: Record<string, string>, json: Record<string, string> = {}) {
  const db = getSqlite();
  if (!identifier(table)) return;
  const columns = tableColumns(db, table);
  const sets: string[] = [];
  const values: any[] = [];

  for (const [key, column] of Object.entries(scalar)) {
    if (key in body && columns.has(column)) {
      sets.push(`${column} = ?`);
      values.push(body[key]);
    }
  }
  for (const [key, column] of Object.entries(json)) {
    if (key in body && columns.has(column)) {
      sets.push(`${column} = ?`);
      values.push(JSON.stringify(body[key] ?? null));
    }
  }
  if (columns.has("updated_at")) {
    sets.push("updated_at = ?");
    values.push(nowEpoch());
  }
  if (sets.length === 0) return;
  values.push(id);
  db.prepare(`UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`).run(...values);
}

function parseJson(value: any, fallback: any) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function iso(value: any): string {
  if (typeof value === "string" && Number.isNaN(Number(value))) return value;
  const epoch = Number(value);
  if (!Number.isFinite(epoch) || epoch <= 0) return new Date().toISOString();
  return new Date(epoch * 1000).toISOString();
}

function canAccess(c: any, companyId: string): boolean {
  const actor = c.get("actor") as Actor | undefined;
  // The fallback routes used to treat anonymous users as company-authorized.
  if (!actor || actor.type === "none") return false;
  if (actor.type === "board" && actor.id === "__local_board__") return true;
  return actor.companyIds.includes(companyId);
}

function checkoutError(c: any, result: Record<string, any>) {
  const code = typeof result.code === "string" ? result.code : "CHECKOUT_CONFLICT";
  const status = code === "NOT_FOUND" || code === "AGENT_NOT_FOUND"
    ? 404
    : code === "VALIDATION"
      ? 400
      : 409;
  return c.json(
    {
      error: {
        code,
        message: result.reason ?? "Checkout failed",
        details: {
          currentStatus: result.currentStatus ?? null,
          currentAgent: result.currentAgent ?? null,
          currentRun: result.currentRun ?? null,
          currentExecutionRun: result.currentExecutionRun ?? null,
        },
      },
    },
    status,
  );
}

function parseExpectedStatuses(body: Row): string[] | undefined {
  const raw = body.expectedStatuses ?? body.expectedStatus;
  const values = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  const statuses = values.map((value) => String(value).trim()).filter(Boolean);
  return statuses.length ? statuses : undefined;
}

function parsePositiveNumber(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function isKnownAdapterType(type: string): boolean {
  const normalized = normalizeRuntimeType(type);
  return runtimeCatalog().some((entry) => normalizeRuntimeType(entry.type) === normalized);
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function dedupeQuotaWindows(windows: Row[]): Row[] {
  const map = new Map<string, Row>();
  for (const window of windows) {
    const label = String(window.label ?? "window");
    const existing = map.get(label);
    if (!existing) {
      map.set(label, window);
      continue;
    }
    if (existing.usedPercent == null && window.usedPercent != null) {
      map.set(label, window);
    }
  }
  return [...map.values()];
}

function formatCentsLabel(cents: number): string {
  const normalized = Number.isFinite(cents) ? cents : 0;
  return `$${(normalized / 100).toFixed(2)}`;
}

function accessibleCompanies(db: Db, actor?: Actor): Row[] {
  // Anonymous users were previously given every company in compatibility stats.
  if (!actor || actor.type === "none") return [];
  if (actor.id === "__local_board__") {
    return safeAll(db, "SELECT id FROM companies ORDER BY created_at DESC");
  }
  if (actor.companyIds.length === 0) return [];
  const placeholders = actor.companyIds.map(() => "?").join(",");
  return safeAll(db, `SELECT id FROM companies WHERE id IN (${placeholders})`, actor.companyIds);
}

function findAgentForRequest(c: any): { agent: Row } | { response: Response } {
  const id = c.req.param("id") as string;
  const companyId = c.req.query("companyId");
  const db = getSqlite();
  const rows = companyId
    ? safeAll(db, "SELECT * FROM agents WHERE (id = ? OR url_key = ?) AND company_id = ?", [id, id, companyId])
    : safeAll(db, "SELECT * FROM agents WHERE id = ? OR url_key = ?", [id, id]);

  if (rows.length === 0) return { response: httpError(c, 404, "NOT_FOUND", "Agent not found") as unknown as Response };
  if (rows.length > 1) return { response: httpError(c, 409, "AMBIGUOUS", "Agent lookup is ambiguous") as unknown as Response };
  if (!canAccess(c, rows[0]!.company_id)) return { response: forbidden(c) as unknown as Response };
  return { agent: rows[0]! };
}

function agentDetail(agentRow: Row): Row {
  const agent = rowToJson(agentRow, "agent");
  const chain: any[] = [];
  let reportsTo = agent.reportsTo;
  const db = getSqlite();
  while (reportsTo) {
    const parent = safeGet(db, "SELECT id, name, role, title, reports_to FROM agents WHERE id = ?", [reportsTo]);
    if (!parent) break;
    chain.push({
      id: parent.id,
      name: parent.name,
      role: parent.role,
      title: parent.title ?? null,
    });
    reportsTo = parent.reports_to;
  }
  return {
    ...agent,
    chainOfCommand: chain,
    access: {
      canAssignTasks: true,
      taskAssignSource: "ceo_role",
      membership: null,
      grants: [],
    },
  };
}

function createAgent(companyId: string, body: Row): Row {
  const db = getSqlite();
  const id = randomUUID();
  const now = nowEpoch();
  let urlKey = body.urlKey ?? slugify(body.name);
  if (safeGet(db, "SELECT id FROM agents WHERE company_id = ? AND url_key = ?", [companyId, urlKey])) {
    urlKey = `${urlKey}-${id.slice(0, 6)}`;
  }
  db.prepare(
    `INSERT INTO agents (id, company_id, name, url_key, role, title, icon, status, reports_to, capabilities, runtime_type, runtime_config, monthly_budget, current_month_spend, permissions, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  ).run(
    id,
    companyId,
    body.name,
    urlKey,
    body.role ?? "general",
    body.title ?? null,
    body.icon ?? null,
    body.status ?? "active",
    body.reportsTo ?? null,
    body.capabilities ?? null,
    body.adapterType ?? body.runtimeType ?? "claude_local",
    JSON.stringify(body.adapterConfig ?? body.runtimeConfig ?? {}),
    centsToUnits(body.budgetMonthlyCents ?? body.monthlyBudget ?? 0),
    JSON.stringify(body.permissions ?? { canCreateAgents: false }),
    JSON.stringify(body.metadata ?? {}),
    now,
    now,
  );
  return rowToJson(db.prepare("SELECT * FROM agents WHERE id = ?").get(id), "agent");
}

function centsToUnits(value: any): number | null {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num > 1000 ? num / 100 : num;
}

function updateAgentStatus(c: any, status: string) {
  const found = findAgentForRequest(c);
  if ("response" in found) return found.response;
  getSqlite()
    .prepare("UPDATE agents SET status = ?, updated_at = ?, paused_at = CASE WHEN ? = 'paused' THEN ? ELSE paused_at END WHERE id = ?")
    .run(status, nowEpoch(), status, nowEpoch(), found.agent.id);
  const row = getSqlite().prepare("SELECT * FROM agents WHERE id = ?").get(found.agent.id);
  return ok(c, rowToJson(row, "agent"));
}

function buildOrgChart(agents: Row[]): Row[] {
  const byManager = new Map<string | null, Row[]>();
  for (const agent of agents) {
    const key = agent.reportsTo ?? null;
    byManager.set(key, [...(byManager.get(key) ?? []), agent]);
  }
  const node = (agent: Row): Row => ({
    id: agent.id,
    name: agent.name,
    role: agent.role,
    status: agent.status,
    reports: (byManager.get(agent.id) ?? []).map(node),
  });
  return (byManager.get(null) ?? []).map(node);
}

function normalizeConfigRevision(row: Row): Row {
  const config = parseJson(row.config, {});
  return {
    id: row.id,
    companyId: row.company_id,
    agentId: row.agent_id,
    createdByAgentId: null,
    createdByUserId: row.changed_by ?? null,
    source: "manual",
    rolledBackFromRevisionId: null,
    changedKeys: Object.keys(config),
    beforeConfig: config,
    afterConfig: config,
    createdAt: row.created_at ? iso(row.created_at) : new Date().toISOString(),
  };
}

function instructionsBundle(agent: Row, patch: Row = {}): Row {
  const entryFile = patch.entryFile ?? "AGENTS.md";
  const rootPath = patch.rootPath ?? null;
  return {
    agentId: agent.id,
    companyId: agent.companyId,
    mode: patch.mode ?? "managed",
    rootPath,
    managedRootPath: `.paperclip/agents/${agent.urlKey}/instructions`,
    entryFile,
    resolvedEntryPath: rootPath ? `${rootPath}/${entryFile}` : entryFile,
    editable: true,
    warnings: [],
    legacyPromptTemplateActive: false,
    legacyBootstrapPromptTemplateActive: false,
    files: [],
  };
}

function instructionFile(path: string, content: string): Row {
  return {
    path,
    size: content.length,
    language: path.endsWith(".md") ? "markdown" : "text",
    markdown: path.endsWith(".md"),
    isEntryFile: path === "AGENTS.md",
    editable: true,
    deprecated: false,
    virtual: true,
    content,
  };
}

function agentSkillSnapshot(agent: Row): Row {
  const metadata = parseJson(agent.metadata, {});
  const desiredSkills = Array.isArray(metadata.desiredSkills) ? metadata.desiredSkills : [];
  const adapterType = agent.runtime_type ?? "claude_local";
  const runtimeConfig = parseJson(agent.runtime_config, {});
  const skillSupport = runtimeSkillSupport(
    adapterType,
    isPlainRecord(runtimeConfig) ? runtimeConfig : {},
  );
  const skills = safeAll(getSqlite(), "SELECT * FROM company_skills WHERE company_id = ? ORDER BY name ASC", [
    agent.company_id,
  ]);
  return {
    adapterType,
    supported: skillSupport.supported,
    mode: skillSupport.mode,
    desiredSkills,
    entries: skills.map((skill) => ({
      key: skill.key,
      runtimeName: skill.key,
      desired: desiredSkills.includes(skill.key),
      managed: skillSupport.mode !== "unsupported",
      state: desiredSkills.includes(skill.key) && skillSupport.mode !== "unsupported" ? "configured" : "available",
      origin: skillSupport.mode === "unsupported" ? "external_unknown" : "company_managed",
      originLabel: skillSupport.mode === "unsupported" ? "Runtime-managed" : "Company skill",
      locationLabel: skill.name,
      readOnly: skillSupport.mode === "unsupported",
      sourcePath: null,
      targetPath: null,
      detail: skill.description ?? null,
    })),
    warnings: skillSupport.warnings,
  };
}

function runtimeState(agent: Row): Row {
  const db = getSqlite();
  const adapterType = agent.runtime_type ?? "claude_local";
  const runtimeConfig = parseJson(agent.runtime_config, {});
  const diagnostics = runtimeDiagnostics(
    adapterType,
    isPlainRecord(runtimeConfig) ? runtimeConfig : {},
  );
  const skillSupport = runtimeSkillSupport(
    adapterType,
    isPlainRecord(runtimeConfig) ? runtimeConfig : {},
  );
  const taskSessionColumns = tableColumns(db, "agent_task_sessions");
  const sessionParamsColumn = taskSessionColumns.has("session_params")
    ? "session_params"
    : taskSessionColumns.has("session_params_json")
      ? "session_params_json"
      : null;
  const lastTaskSession = taskSessionColumns.size > 0
    ? safeGet(
        db,
        `SELECT *, ${
          sessionParamsColumn ? `${sessionParamsColumn} AS session_params_value` : "NULL AS session_params_value"
        }
         FROM agent_task_sessions
         WHERE agent_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`,
        [agent.id],
      )
    : null;
  const taskSessionTotals = taskSessionColumns.size > 0
    ? safeGet(
        db,
        `SELECT
            COALESCE(SUM(total_input_tokens), 0) AS input_tokens,
            COALESCE(SUM(total_cached_input_tokens), 0) AS cached_input_tokens,
            COALESCE(SUM(total_output_tokens), 0) AS output_tokens,
            COALESCE(SUM(total_cost), 0) AS cost_cents,
            COUNT(*) AS sessions
         FROM agent_task_sessions
         WHERE agent_id = ?`,
        [agent.id],
      )
    : null;
  const lastRun = safeGet(
    db,
    "SELECT * FROM heartbeat_runs WHERE agent_id = ? ORDER BY created_at DESC LIMIT 1",
    [agent.id],
  );
  const totals = safeGet(
    db,
    `SELECT COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(cost_cents), 0) AS cost_cents
     FROM heartbeat_runs WHERE agent_id = ?`,
    [agent.id],
  );
  const totalsSource = taskSessionTotals ?? totals;
  const taskSessionCount = Number(taskSessionTotals?.sessions ?? 0);
  const sessionParamsJson = parseJson(
    lastTaskSession?.session_params_value ?? lastTaskSession?.session_params ?? lastTaskSession?.session_params_json,
    null,
  );
  return {
    agentId: agent.id,
    companyId: agent.company_id,
    adapterType,
    sessionId: lastTaskSession?.session_id ?? lastRun?.session_id_after ?? lastRun?.session_id ?? null,
    sessionDisplayId: lastTaskSession?.session_display_id ?? lastRun?.session_display_id ?? null,
    sessionParamsJson: isPlainRecord(sessionParamsJson) ? sessionParamsJson : null,
    stateJson: {
      diagnostics,
      skills: {
        supported: skillSupport.supported,
        mode: skillSupport.mode,
        warnings: skillSupport.warnings,
      },
      taskSessionCount,
    },
    lastRunId: lastTaskSession?.last_run_id ?? lastRun?.id ?? null,
    lastRunStatus: lastTaskSession?.last_run_status ?? lastRun?.status ?? null,
    totalInputTokens: Number(totalsSource?.input_tokens ?? 0),
    totalOutputTokens: Number(totalsSource?.output_tokens ?? 0),
    totalCachedInputTokens: Number(totalsSource?.cached_input_tokens ?? 0),
    totalCostCents: Number(totalsSource?.cost_cents ?? 0),
    lastError: lastTaskSession?.last_error ?? lastRun?.error ?? null,
    createdAt: agent.created_at ? iso(agent.created_at) : new Date().toISOString(),
    updatedAt:
      (lastTaskSession?.updated_at ? iso(lastTaskSession.updated_at) : null) ??
      (agent.updated_at ? iso(agent.updated_at) : new Date().toISOString()),
  };
}

function taskSession(row: Row, adapterType: string): Row {
  const json = rowToJson(row);
  const runtimeType = json.adapterType ?? json.runtimeType ?? adapterType;
  const sessionParams = parseJson(json.sessionParamsJson ?? json.sessionParams, null);
  return {
    ...json,
    adapterType: runtimeType,
    sessionParamsJson: isPlainRecord(sessionParams) ? sessionParams : null,
  };
}

function createHeartbeatRun(agent: Row, source: string, triggerDetail: string | null, reason: string | null, wakeupRequestId: string | null = null): Row {
  const db = getSqlite();
  const id = randomUUID();
  const now = nowEpoch();
  db.prepare(
    `INSERT INTO heartbeat_runs (id, company_id, agent_id, source, trigger_detail, reason, status, wakeup_request_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
  ).run(id, agent.company_id, agent.id, source, triggerDetail, reason, wakeupRequestId, now, now);
  return heartbeatRun(db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(id) as Row);
}

function createWakeupRun(agent: Row, body: Row): Row {
  const db = getSqlite();
  const wakeupId = randomUUID();
  const now = nowEpoch();
  db.prepare(
    `INSERT INTO wakeup_requests (id, company_id, agent_id, source, trigger_detail, reason, payload, requested_by_type, requested_by_id, idempotency_key, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'board', '__local_board__', ?, 'pending', ?, ?)`,
  ).run(
    wakeupId,
    agent.company_id,
    agent.id,
    body.source ?? "on_demand",
    body.triggerDetail ?? "manual",
    body.reason ?? null,
    JSON.stringify(body.payload ?? {}),
    body.idempotencyKey ?? null,
    now,
    now,
  );
  return createHeartbeatRun(agent, body.source ?? "on_demand", body.triggerDetail ?? "manual", body.reason ?? null, wakeupId);
}

function heartbeatRun(row: Row): Row {
  const json = rowToJson(row);
  return {
    ...json,
    invocationSource: json.invocationSource ?? json.source ?? "on_demand",
    triggerDetail: json.triggerDetail ?? null,
    wakeupRequestId: json.wakeupRequestId ?? null,
    exitCode: json.exitCode ?? null,
    signal: json.signal ?? null,
    usageJson: json.usageJson ?? null,
    resultJson: json.resultJson ?? null,
    sessionIdBefore: json.sessionIdBefore ?? null,
    sessionIdAfter: json.sessionIdAfter ?? json.sessionId ?? null,
    logStore: json.logStore ?? null,
    logRef: json.logRef ?? null,
    logBytes: json.logBytes ?? null,
    logSha256: json.logSha256 ?? null,
    logCompressed: !!json.logCompressed,
    stdoutExcerpt: json.stdoutExcerpt ?? null,
    stderrExcerpt: json.stderrExcerpt ?? null,
    errorCode: json.errorCode ?? null,
    externalRunId: json.externalRunId ?? null,
    processPid: json.processPid ?? null,
    processStartedAt: json.processStartedAt ?? null,
    retryOfRunId: json.retryOfRunId ?? null,
    processLossRetryCount: json.processLossRetryCount ?? 0,
    contextSnapshot: json.contextSnapshot ?? null,
  };
}

function heartbeatEvent(row: Row): Row {
  const json = rowToJson(row);
  return {
    id: Number(json.id ?? json.seq ?? 0),
    companyId: json.companyId,
    runId: json.runId,
    agentId: json.agentId,
    seq: Number(json.seq ?? json.id ?? 0),
    eventType: json.eventType ?? "log",
    stream: json.stream ?? "system",
    level: json.level ?? "info",
    color: json.color ?? null,
    message: json.message ?? null,
    payload: parseJson(json.payload, null),
    createdAt: json.createdAt ?? new Date().toISOString(),
  };
}

function runLogChunk(row: Row): { ts: string; stream: "stdout" | "stderr" | "system"; chunk: string } {
  const json = rowToJson(row);
  const payload = parseJson(json.data, {});
  const stream =
    payload && typeof payload.stream === "string" && (payload.stream === "stdout" || payload.stream === "stderr" || payload.stream === "system")
      ? payload.stream
      : json.level === "error"
        ? "stderr"
        : "stdout";
  const chunk = payload && typeof payload.chunk === "string" ? payload.chunk : String(json.message ?? "");
  const ts = payload && typeof payload.ts === "string"
    ? payload.ts
    : (json.createdAt ?? new Date().toISOString());
  return { ts, stream, chunk };
}

function adapterModels(type: string): Row[] {
  return listRuntimeModels(type);
}

function workspaceOperation(row: Row): Row {
  const json = rowToJson(row);
  return {
    id: json.id,
    companyId: json.companyId,
    executionWorkspaceId: json.executionWorkspaceId ?? json.workspaceId ?? null,
    heartbeatRunId: json.heartbeatRunId ?? null,
    phase: json.phase ?? json.operation ?? "workspace_provision",
    command: json.command ?? null,
    cwd: json.cwd ?? null,
    status: json.status === "pending" ? "running" : json.status ?? "succeeded",
    exitCode: json.exitCode ?? null,
    logStore: json.logStore ?? "inline",
    logRef: json.logRef ?? json.id,
    logBytes: json.logBytes ?? null,
    logSha256: json.logSha256 ?? null,
    logCompressed: !!json.logCompressed,
    stdoutExcerpt: json.stdoutExcerpt ?? null,
    stderrExcerpt: json.stderrExcerpt ?? null,
    metadata: json.metadata ?? null,
    startedAt: json.startedAt ?? json.createdAt ?? new Date().toISOString(),
    finishedAt: json.finishedAt ?? null,
    createdAt: json.createdAt ?? new Date().toISOString(),
    updatedAt: json.updatedAt ?? json.createdAt ?? new Date().toISOString(),
  };
}

function liveRunsForIssue(issueId: string): Row[] {
  const rows = safeAll(
    getSqlite(),
    `SELECT hr.*, a.name AS agent_name, a.runtime_type AS adapter_type
     FROM heartbeat_runs hr
     LEFT JOIN agents a ON a.id = hr.agent_id
     WHERE (hr.issue_id = ? OR hr.id IN (SELECT checkout_run_id FROM issues WHERE id = ?)
            OR hr.id IN (SELECT execution_run_id FROM issues WHERE id = ?))
       AND hr.status IN ('queued', 'running')
     ORDER BY hr.created_at DESC`,
    [issueId, issueId, issueId],
  );
  return rows.map((row) => liveRun(row));
}

function issueForRunLookup(
  c: Context<AppEnv>,
  issueId: string,
): { issue: Row } | { response: Response } {
  const issue = safeGet(
    getSqlite(),
    "SELECT id, company_id, checkout_run_id, execution_run_id FROM issues WHERE id = ?",
    [issueId],
  );
  if (!issue) return { response: httpError(c, 404, "NOT_FOUND", "Issue not found") as unknown as Response };
  if (!canAccess(c, issue.company_id)) return { response: forbidden(c) as unknown as Response };
  return { issue };
}

function activeRunForIssue(issue: Row): Row | null {
  const runId = issue.execution_run_id ?? issue.checkout_run_id ?? null;
  if (!runId) return null;
  const row = safeGet(
    getSqlite(),
    "SELECT hr.*, a.name AS agent_name, a.runtime_type AS adapter_type FROM heartbeat_runs hr LEFT JOIN agents a ON a.id = hr.agent_id WHERE hr.id = ? AND hr.status IN ('queued', 'running')",
    [runId],
  );
  return row ? liveRun(row) : null;
}

function liveRun(row: Row): Row {
  const run = heartbeatRun(row);
  return {
    ...run,
    invocationSource: run.invocationSource,
    agentId: row.agent_id,
    agentName: row.agent_name ?? "Agent",
    adapterType: row.adapter_type ?? "claude_local",
    issueId: row.issue_id ?? null,
  };
}

function pluginDashboard(pluginId: string): Row {
  const db = getSqlite();
  const plugin = pluginDashboardPlugin(db, pluginId);
  const pluginJson = plugin ? rowToJson(plugin, "plugin") : null;
  const resolvedPluginId = pluginJson?.id ?? pluginId;
  const status = pluginJson?.status ?? "unknown";
  const lastError = pluginJson?.lastError ?? null;
  const checks: Row[] = [];
  if (!pluginJson) {
    checks.push({ name: "plugin", passed: false, message: "Plugin not found" });
  } else if (lastError) {
    checks.push({ name: "lastError", passed: false, message: lastError });
  }

  return {
    pluginId: resolvedPluginId,
    worker: null,
    recentJobRuns: pluginJson ? pluginDashboardJobRuns(db, resolvedPluginId) : [],
    recentWebhookDeliveries: pluginJson ? pluginDashboardWebhookDeliveries(db, resolvedPluginId) : [],
    health: {
      pluginId: resolvedPluginId,
      status,
      healthy: !!pluginJson && ["ready", "installed"].includes(status) && !lastError,
      checks,
      lastError,
    },
    checkedAt: new Date().toISOString(),
  };
}

function pluginDashboardPlugin(db: Db, pluginId: string): Row | null {
  const columns = tableColumns(db, "plugins");
  const predicates = ["id = ?"];
  const params = [pluginId];
  if (columns.has("plugin_key")) {
    predicates.push("plugin_key = ?");
    params.push(pluginId);
  }
  if (columns.has("global_id")) {
    predicates.push("global_id = ?");
    params.push(pluginId);
  }
  return safeGet(db, `SELECT * FROM plugins WHERE ${predicates.join(" OR ")}`, params);
}

function pluginDashboardJobRuns(db: Db, pluginId: string): Row[] {
  const jobColumns = tableColumns(db, "plugin_jobs");
  const jobKeySelect = jobColumns.has("job_key")
    ? "pj.job_key AS job_key"
    : jobColumns.has("name")
      ? "pj.name AS job_key"
      : "NULL AS job_key";
  const rows = safeAll(
    db,
    `SELECT pjr.*, ${jobKeySelect}
     FROM plugin_job_runs pjr
     LEFT JOIN plugin_jobs pj ON pj.id = pjr.job_id
     WHERE pjr.plugin_id = ?
     ORDER BY pjr.created_at DESC
     LIMIT 10`,
    [pluginId],
  );
  return rows.map((row) => {
    const json = rowToJson(row);
    return {
      id: json.id,
      jobId: json.jobId,
      jobKey: json.jobKey ?? undefined,
      trigger: json.trigger ?? "manual",
      status: json.status ?? "unknown",
      durationMs: json.durationMs ?? json.duration ?? null,
      error: json.error ?? null,
      startedAt: json.startedAt ?? null,
      finishedAt: json.finishedAt ?? null,
      createdAt: json.createdAt ?? new Date().toISOString(),
    };
  });
}

function pluginDashboardWebhookDeliveries(db: Db, pluginId: string): Row[] {
  const deliveryColumns = tableColumns(db, "plugin_webhook_deliveries");
  const webhookColumns = tableColumns(db, "plugin_webhooks");
  const canJoinWebhook = deliveryColumns.has("webhook_id");
  const webhookKeySelect = deliveryColumns.has("webhook_key")
    ? "pwd.webhook_key AS webhook_key"
    : canJoinWebhook && webhookColumns.has("name")
      ? "pw.name AS webhook_key"
      : canJoinWebhook
        ? "pwd.webhook_id AS webhook_key"
        : "NULL AS webhook_key";
  const from = canJoinWebhook
    ? "plugin_webhook_deliveries pwd LEFT JOIN plugin_webhooks pw ON pw.id = pwd.webhook_id"
    : "plugin_webhook_deliveries pwd";
  const rows = safeAll(
    db,
    `SELECT pwd.*, ${webhookKeySelect}
     FROM ${from}
     WHERE pwd.plugin_id = ?
     ORDER BY pwd.created_at DESC
     LIMIT 10`,
    [pluginId],
  );
  return rows.map((row) => {
    const json = rowToJson(row);
    return {
      id: json.id,
      webhookKey: json.webhookKey ?? json.webhookId ?? "unknown",
      status: json.status ?? "unknown",
      durationMs: json.durationMs ?? json.duration ?? null,
      error: json.error ?? null,
      startedAt: json.startedAt ?? null,
      finishedAt: json.finishedAt ?? null,
      createdAt: json.createdAt ?? new Date().toISOString(),
    };
  });
}

function getSkill(companyId: string, skillId: string): Row | null {
  return safeGet(
    getSqlite(),
    "SELECT * FROM company_skills WHERE company_id = ? AND (id = ? OR key = ?)",
    [companyId, skillId, skillId],
  );
}

function skillSummary(row: Row): Row {
  const json = rowToJson(row);
  const key = json.key ?? json.id;
  return {
    ...json,
    key,
    slug: json.slug ?? key,
    markdown: json.markdown ?? "",
    sourceType: json.sourceType ?? "manual",
    sourceLocator: json.sourceLocator ?? json.sourceUrl ?? null,
    sourceRef: json.sourceRef ?? null,
    trustLevel: json.trustLevel ?? "markdown_only",
    compatibility: json.compatibility ?? "unknown",
    fileInventory: parseJson(json.fileInventory, []),
    attachedAgentCount: 0,
    editable: true,
    editableReason: null,
    sourceLabel: null,
    sourceBadge: json.sourceType ?? "paperclip",
    sourcePath: null,
  };
}

function skillDetail(row: Row | null): Row {
  const summary = skillSummary(row ?? {});
  return {
    ...summary,
    usedByAgents: [],
  };
}

function skillFile(skill: Row, path: string, content: string): Row {
  return {
    skillId: skill.id,
    path,
    kind: path.endsWith(".md") ? "skill" : "other",
    content,
    language: path.endsWith(".md") ? "markdown" : null,
    markdown: path.endsWith(".md"),
    editable: true,
  };
}

function importSkillObjects(companyId: string, skills: any[]): Row {
  const imported: Row[] = [];
  const warnings: string[] = [];

  for (let index = 0; index < skills.length; index += 1) {
    const skill = skills[index];
    const prepared = prepareSkillInsert(companyId, skill);
    if (!prepared) {
      warnings.push(`Skipped skill at index ${index}: skill name or key is required.`);
      continue;
    }

    const existing = safeGet(getSqlite(), "SELECT id FROM company_skills WHERE company_id = ? AND key = ?", [
      companyId,
      prepared.key,
    ]);
    if (existing) {
      warnings.push(`Skipped ${prepared.key}: skill key already exists.`);
      continue;
    }

    const row = insertPreparedSkill(companyId, prepared, warnings);
    if (row) imported.push(skillDetail(row));
  }

  return { imported, warnings };
}

function scanProjectWorkspaceSkills(companyId: string, body: Row): Row {
  const db = getSqlite();
  const projectIds = new Set(Array.isArray(body?.projectIds) ? body.projectIds.map(String) : []);
  const workspaceIds = new Set(Array.isArray(body?.workspaceIds) ? body.workspaceIds.map(String) : []);
  const rows = safeAll(
    db,
    `SELECT pw.*, p.name AS project_name
     FROM project_workspaces pw
     LEFT JOIN projects p ON p.id = pw.project_id
     WHERE pw.company_id = ?
     ORDER BY pw.created_at ASC`,
    [companyId],
  );
  const scannedProjects = new Set<string>();
  const imported: Row[] = [];
  const updated: Row[] = [];
  const skipped: Row[] = [];
  const conflicts: Row[] = [];
  const warnings: string[] = [];
  let scannedWorkspaces = 0;
  let discovered = 0;

  for (const workspace of rows) {
    const projectId = String(workspace.project_id ?? "");
    const workspaceId = String(workspace.id ?? "");
    if (projectIds.size > 0 && !projectIds.has(projectId)) continue;
    if (workspaceIds.size > 0 && !workspaceIds.has(workspaceId)) continue;

    const projectName = firstText(workspace.project_name, workspace.project_id) ?? "Project";
    const workspaceName = firstText(workspace.name, workspace.local_path, workspace.local_cwd, workspace.cwd) ?? "Workspace";
    const localPath = workspaceLocalPath(workspace);
    if (!localPath) {
      const reason = `Skipped ${projectName} / ${workspaceName}: no local_path is configured.`;
      skipped.push({
        projectId,
        projectName,
        workspaceId: workspaceId || null,
        workspaceName,
        path: null,
        reason,
      });
      warnings.push(reason);
      continue;
    }

    scannedProjects.add(projectId);
    scannedWorkspaces += 1;

    for (const definition of extractWorkspaceSkillDefinitions(workspaceConfig(workspace))) {
      discovered += 1;
      const prepared = prepareSkillInsert(companyId, definition, {
        sourceType: "local_path",
        sourceLocator: localPath,
        metadata: {
          sourceKind: "project_workspace_config",
          projectId,
          projectName,
          workspaceId,
          workspaceName,
          workspaceLocalPath: localPath,
        },
      });
      if (!prepared) {
        const reason = `Skipped ${projectName} / ${workspaceName}: discovered skill is missing a name or key.`;
        skipped.push({ projectId, projectName, workspaceId, workspaceName, path: localPath, reason });
        warnings.push(reason);
        continue;
      }

      const existing = safeGet(getSqlite(), "SELECT * FROM company_skills WHERE company_id = ? AND key = ?", [
        companyId,
        prepared.key,
      ]);
      if (existing) {
        conflicts.push({
          slug: prepared.slug,
          key: prepared.key,
          projectId,
          projectName,
          workspaceId,
          workspaceName,
          path: localPath,
          existingSkillId: existing.id,
          existingSkillKey: existing.key,
          existingSourceLocator: existing.source_locator ?? existing.source_url ?? null,
          reason: `Skill key ${prepared.key} already exists.`,
        });
        continue;
      }

      const row = insertPreparedSkill(companyId, prepared, warnings);
      if (row) imported.push(skillDetail(row));
    }
  }

  return {
    scannedProjects: scannedProjects.size,
    scannedWorkspaces,
    discovered,
    imported,
    updated,
    skipped,
    conflicts,
    warnings,
  };
}

function prepareSkillInsert(companyId: string, input: any, defaults: Row = {}): Row | null {
  if (!isPlainRecord(input)) return null;
  const name = firstText(input.name, input.title, defaults.name, input.key, input.slug);
  const key = firstText(input.key, input.skillKey, input.slug, defaults.key, name ? slugify(name) : null);
  if (!name || !key) return null;

  const metadata = mergeRecords(
    defaults.metadata,
    jsonInput(input.metadata ?? input.metadata_json, null),
  );
  const fileInventory = jsonInput(input.fileInventory ?? input.file_inventory, []);
  const schema = jsonInput(input.schema, {});
  const sourceLocator = firstText(
    input.sourceLocator,
    input.source_locator,
    input.sourceUrl,
    input.source_url,
    defaults.sourceLocator,
    defaults.source_locator,
  );
  const sourceRef = firstText(
    input.sourceRef,
    input.source_ref,
    input.version,
    defaults.sourceRef,
    defaults.source_ref,
  );

  return {
    key,
    slug: firstText(input.slug, defaults.slug, key) ?? key,
    name,
    description: firstText(input.description, defaults.description) ?? null,
    markdown: input.markdown ?? input.content ?? defaults.markdown ?? "",
    source_type: firstText(input.sourceType, input.source_type, defaults.sourceType, defaults.source_type) ?? "manual",
    source_locator: sourceLocator ?? null,
    source_url: sourceLocator ?? null,
    source_ref: sourceRef ?? null,
    trust_level: firstText(input.trustLevel, input.trust_level, defaults.trustLevel, defaults.trust_level)
      ?? "markdown_only",
    compatibility: firstText(input.compatibility, defaults.compatibility) ?? "unknown",
    file_inventory: JSON.stringify(Array.isArray(fileInventory) ? fileInventory : []),
    metadata: JSON.stringify(metadata),
    schema: JSON.stringify(isPlainRecord(schema) ? schema : {}),
    endpoint_url: firstText(input.endpointUrl, input.endpoint_url) ?? null,
    endpoint_method: firstText(input.endpointMethod, input.endpoint_method) ?? "POST",
    version: sourceRef ?? firstText(input.version) ?? null,
    active: input.active === false ? 0 : 1,
  };
}

function insertPreparedSkill(companyId: string, prepared: Row, warnings: string[]): Row | null {
  const id = randomUUID();
  const now = nowEpoch();
  try {
    insertAvailable(getSqlite(), "company_skills", {
      id,
      company_id: companyId,
      ...prepared,
      created_at: now,
      updated_at: now,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`Skipped ${prepared.key}: ${message}`);
    return null;
  }
  const row = safeGet(getSqlite(), "SELECT * FROM company_skills WHERE id = ?", [id]);
  if (!row) warnings.push(`Skipped ${prepared.key}: skill could not be saved.`);
  return row;
}

function workspaceLocalPath(workspace: Row): string | null {
  return firstText(workspace.local_path, workspace.localPath, workspace.local_cwd, workspace.localCwd, workspace.cwd);
}

function workspaceConfig(workspace: Row): Row {
  const out: Row = {};
  for (const key of ["config", "runtime_services_config", "runtimeServicesConfig", "runtime_config", "runtimeConfig", "metadata", "provider_meta", "providerMeta"]) {
    const parsed = jsonInput(workspace[key], null);
    if (isPlainRecord(parsed)) Object.assign(out, parsed);
  }
  return out;
}

function extractWorkspaceSkillDefinitions(config: Row): Row[] {
  const out: Row[] = [];
  collectSkillDefinitions(config, null, out, new Set());
  return out;
}

function collectSkillDefinitions(value: any, keyHint: string | null, out: Row[], seen: Set<string>) {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isSkillCollectionKey(keyHint) && looksLikeSkillDefinition(item)) {
        addSkillDefinition(item, out, seen);
      } else if (isPlainRecord(item)) {
        collectSkillDefinitions(item, keyHint, out, seen);
      }
    }
    return;
  }

  if (!isPlainRecord(value)) return;

  for (const [key, item] of Object.entries(value)) {
    if (isSkillCollectionKey(key)) {
      if (Array.isArray(item)) {
        collectSkillDefinitions(item, key, out, seen);
        continue;
      }
      if (looksLikeSkillDefinition(item)) {
        addSkillDefinition(item, out, seen);
        continue;
      }
      if (isPlainRecord(item)) {
        for (const [skillKey, definition] of Object.entries(item)) {
          if (!looksLikeSkillDefinition(definition)) continue;
          addSkillDefinition({ key: skillKey, ...(definition as Row) }, out, seen);
        }
      }
    }
    if (isPlainRecord(item) || Array.isArray(item)) {
      collectSkillDefinitions(item, key, out, seen);
    }
  }
}

function isSkillCollectionKey(key: string | null): boolean {
  if (!key) return false;
  return /^(skills|skillDefinitions|companySkills|paperclipSkills)$/i.test(key);
}

function looksLikeSkillDefinition(value: any): value is Row {
  if (!isPlainRecord(value)) return false;
  return Boolean(firstText(value.name, value.title, value.key, value.skillKey, value.slug));
}

function addSkillDefinition(definition: Row, out: Row[], seen: Set<string>) {
  const marker = firstText(definition.key, definition.skillKey, definition.slug, definition.name)
    ?? JSON.stringify(definition);
  if (seen.has(marker)) return;
  seen.add(marker);
  out.push(definition);
}

function firstText(...values: any[]): string | null {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

function jsonInput(value: any, fallback: any) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return parseJson(value, fallback);
  return value;
}

function mergeRecords(...values: any[]): Row | null {
  const out: Row = {};
  for (const value of values) {
    if (isPlainRecord(value)) Object.assign(out, value);
  }
  return Object.keys(out).length > 0 ? out : null;
}

function isPlainRecord(value: any): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function costWhere(from?: string, to?: string): { sql: string; params: any[] } {
  const clauses: string[] = [];
  const params: any[] = [];
  const fromEpoch = epoch(from);
  const toEpoch = epoch(to);
  if (fromEpoch !== null) {
    clauses.push("occurred_at >= ?");
    params.push(fromEpoch);
  }
  if (toEpoch !== null) {
    clauses.push("occurred_at <= ?");
    params.push(toEpoch);
  }
  return { sql: clauses.length ? ` AND ${clauses.join(" AND ")}` : "", params };
}

function epoch(value?: string): number | null {
  if (!value) return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric > 10_000_000_000 ? Math.floor(numeric / 1000) : numeric;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function costWindowSpend(companyId: string): Row[] {
  const db = getSqlite();
  const now = nowEpoch();
  const windows = [
    { label: "5h", hours: 5 },
    { label: "24h", hours: 24 },
    { label: "7d", hours: 24 * 7 },
  ];

  return windows.flatMap((window) =>
    safeAll(
      db,
      `SELECT
          provider,
          biller,
          COALESCE(SUM(cost_cents), 0) AS cost_cents,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens
       FROM cost_events
       WHERE company_id = ? AND occurred_at >= ?
       GROUP BY provider, biller`,
      [companyId, now - window.hours * 60 * 60],
    ).map((row) => ({
      provider: row.provider ?? "unknown",
      biller: row.biller ?? "api",
      window: window.label,
      windowHours: window.hours,
      costCents: Number(row.cost_cents ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      cachedInputTokens: Number(row.cached_input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
    })),
  );
}

function quotaWindows(companyId: string): Row[] {
  const db = getSqlite();
  const byProvider = new Map<string, Row[]>();
  const providerSet = new Set<string>();

  for (const row of costWindowSpend(companyId)) {
    const provider = String(row.provider ?? "unknown");
    providerSet.add(provider);
    const windows = byProvider.get(provider) ?? [];
    windows.push({
      label: String(row.window),
      usedPercent: null,
      resetsAt: null,
      valueLabel: formatCentsLabel(Number(row.costCents ?? 0)),
      detail: `Input ${Number(row.inputTokens ?? 0)} · Cached ${Number(row.cachedInputTokens ?? 0)} · Output ${Number(row.outputTokens ?? 0)}`,
    });
    byProvider.set(provider, windows);
  }

  const policyRows = budgetPolicyRows(companyId)
    .map((row) => normalizeQuotaPolicy(companyId, row))
    .filter((policy) => policy.enabled && policy.kind === "cost_cents" && !!policy.windowType);
  for (const row of safeAll(db, "SELECT DISTINCT runtime_type FROM agents WHERE company_id = ? AND status != 'terminated'", [companyId])) {
    providerSet.add(runtimeProviderForType(String(row.runtime_type ?? "unknown")));
  }

  const providers = [...providerSet].filter(Boolean).sort((left, right) => left.localeCompare(right));
  return providers.map((provider) => {
    const windows = [...(byProvider.get(provider) ?? [])];
    for (const policy of policyRows) {
      const bounds = windowBounds(String(policy.windowType));
      const spendCents = sumCostWindow(companyId, policy, bounds, provider);
      const thresholdCents = Number(policy.thresholdCents ?? 0);
      windows.push({
        label: String(policy.windowType),
        usedPercent: thresholdCents > 0 ? Math.round((spendCents / thresholdCents) * 10_000) / 100 : null,
        resetsAt: bounds.end > 0 ? new Date(bounds.end * 1000).toISOString() : null,
        valueLabel:
          thresholdCents > 0
            ? `${formatCentsLabel(spendCents)} / ${formatCentsLabel(thresholdCents)}`
            : formatCentsLabel(spendCents),
        detail: `Policy ${policy.action}`,
      });
    }
    return {
      provider,
      source: "smithers_projection",
      ok: true,
      windows: dedupeQuotaWindows(windows),
    };
  });
}

function budgetPolicyRows(companyId: string): Row[] {
  return safeAll(getSqlite(), "SELECT * FROM budget_policies WHERE company_id = ? ORDER BY created_at DESC", [
    companyId,
  ]);
}

function normalizeQuotaPolicy(companyId: string, row: Row): Row {
  const scope = row.scope ?? row.scope_type ?? "company";
  return {
    id: row.id,
    scope,
    scopeId: row.scope_id ?? (scope === "company" ? companyId : null),
    kind: row.kind ?? row.metric ?? "cost_cents",
    windowType: row.window_type ?? row.window ?? row.window_kind ?? null,
    thresholdCents: Number(row.threshold_cents ?? row.amount ?? 0),
    action: row.action ?? (row.hard_stop || row.hard_stop_enabled ? "hard_stop" : "notify"),
    enabled: booleanFlag(row.enabled ?? row.active ?? row.is_active, true),
    createdAt: row.created_at ? iso(row.created_at) : new Date().toISOString(),
    raw: row,
  };
}

function booleanFlag(value: any, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const normalized = String(value).trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  return fallback;
}

function windowBounds(windowType: string): { start: number; end: number } {
  const now = nowEpoch();
  const normalized = windowType.trim().toLowerCase();
  const rollingSeconds = rollingWindowSeconds(normalized);
  if (rollingSeconds !== null) {
    return { start: Math.max(0, now - rollingSeconds), end: now };
  }

  const date = new Date(now * 1000);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const hour = date.getUTCHours();

  if (["hour", "hourly", "calendar_hour_utc"].includes(normalized)) {
    const start = Math.floor(Date.UTC(year, month, day, hour) / 1000);
    return { start, end: start + 60 * 60 };
  }
  if (["day", "daily", "calendar_day_utc"].includes(normalized)) {
    const start = Math.floor(Date.UTC(year, month, day) / 1000);
    return { start, end: start + 24 * 60 * 60 };
  }
  if (["week", "weekly", "calendar_week_utc"].includes(normalized)) {
    const dayStart = Math.floor(Date.UTC(year, month, day) / 1000);
    const mondayOffsetDays = (date.getUTCDay() + 6) % 7;
    const start = dayStart - mondayOffsetDays * 24 * 60 * 60;
    return { start, end: start + 7 * 24 * 60 * 60 };
  }
  if (["year", "yearly", "calendar_year_utc"].includes(normalized)) {
    const start = Math.floor(Date.UTC(year, 0, 1) / 1000);
    const end = Math.floor(Date.UTC(year + 1, 0, 1) / 1000);
    return { start, end };
  }
  if (normalized === "lifetime" || normalized === "all_time") {
    return { start: 0, end: now };
  }

  const start = Math.floor(Date.UTC(year, month, 1) / 1000);
  const end = Math.floor(Date.UTC(year, month + 1, 1) / 1000);
  return { start, end };
}

function rollingWindowSeconds(windowType: string): number | null {
  const normalized = windowType.replace(/^rolling[_-]/, "");
  const match = normalized.match(/^(\d+)\s*(h|hr|hrs|hour|hours|d|day|days|w|week|weeks|mo|month|months)$/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2];
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (unit.startsWith("h")) return amount * 60 * 60;
  if (unit.startsWith("d")) return amount * 24 * 60 * 60;
  if (unit.startsWith("w")) return amount * 7 * 24 * 60 * 60;
  return amount * 31 * 24 * 60 * 60;
}

function sumCostWindow(
  companyId: string,
  policy: Row,
  bounds: { start: number; end: number },
  provider?: string | null,
): number {
  const clauses = ["company_id = ?", "occurred_at >= ?", "occurred_at < ?"];
  const params: any[] = [companyId, bounds.start, bounds.end];
  if (provider) {
    clauses.push("provider = ?");
    params.push(provider);
  }
  const scope = String(policy.scope ?? "company");
  const scopeId = policy.scopeId;
  if (scope === "agent" && scopeId) {
    clauses.push("agent_id = ?");
    params.push(scopeId);
  } else if (scope === "project" && scopeId) {
    clauses.push("project_id = ?");
    params.push(scopeId);
  } else if (scope === "issue" && scopeId) {
    clauses.push("issue_id = ?");
    params.push(scopeId);
  } else if (scope === "goal" && scopeId) {
    clauses.push("goal_id = ?");
    params.push(scopeId);
  }

  const row = safeGet(
    getSqlite(),
    `SELECT COALESCE(SUM(cost_cents), 0) AS spend_cents FROM cost_events WHERE ${clauses.join(" AND ")}`,
    params,
  );
  return Number(row?.spend_cents ?? 0);
}

function costSummary(companyId: string, from?: string, to?: string): Row {
  const filter = costWhere(from, to);
  const row = safeGet(
    getSqlite(),
    `SELECT COALESCE(SUM(cost_cents), 0) AS spend_cents FROM cost_events WHERE company_id = ?${filter.sql}`,
    [companyId, ...filter.params],
  );
  const company = safeGet(getSqlite(), "SELECT monthly_budget FROM companies WHERE id = ?", [companyId]);
  const spendCents = Number(row?.spend_cents ?? 0);
  const budgetCents = Math.round(Number(company?.monthly_budget ?? 0) * 100);
  return {
    companyId,
    spendCents,
    budgetCents,
    utilizationPercent: budgetCents > 0 ? Math.round((spendCents / budgetCents) * 100) : 0,
  };
}

function costByAgentModel(companyId: string, from?: string, to?: string): Row[] {
  const filter = costWhere(from, to);
  return safeAll(
    getSqlite(),
    `SELECT ce.agent_id, a.name AS agent_name, ce.provider, ce.biller, ce.billing_type, ce.model,
            COALESCE(SUM(ce.cost_cents), 0) AS cost_cents,
            COALESCE(SUM(ce.input_tokens), 0) AS input_tokens,
            COALESCE(SUM(ce.cached_input_tokens), 0) AS cached_input_tokens,
            COALESCE(SUM(ce.output_tokens), 0) AS output_tokens
     FROM cost_events ce
     LEFT JOIN agents a ON a.id = ce.agent_id
     WHERE ce.company_id = ?${filter.sql.replaceAll("occurred_at", "ce.occurred_at")}
     GROUP BY ce.agent_id, ce.provider, ce.biller, ce.billing_type, ce.model
     ORDER BY cost_cents DESC`,
    [companyId, ...filter.params],
  ).map((row) => ({
    agentId: row.agent_id,
    agentName: row.agent_name ?? null,
    provider: row.provider ?? "unknown",
    biller: row.biller ?? "api",
    billingType: row.billing_type ?? "api",
    model: row.model ?? "unknown",
    costCents: Number(row.cost_cents ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    cachedInputTokens: Number(row.cached_input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
  }));
}

function costByProvider(companyId: string, from?: string, to?: string): Row[] {
  const filter = costWhere(from, to);
  return safeAll(
    getSqlite(),
    `SELECT provider, biller, billing_type, model,
            COALESCE(SUM(cost_cents), 0) AS cost_cents,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COUNT(*) AS api_run_count
     FROM cost_events WHERE company_id = ?${filter.sql}
     GROUP BY provider, biller, billing_type, model
     ORDER BY cost_cents DESC`,
    [companyId, ...filter.params],
  ).map((row) => ({
    provider: row.provider ?? "unknown",
    biller: row.biller ?? "api",
    billingType: row.billing_type ?? "api",
    model: row.model ?? "unknown",
    costCents: Number(row.cost_cents ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    cachedInputTokens: Number(row.cached_input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    apiRunCount: Number(row.api_run_count ?? 0),
    subscriptionRunCount: 0,
    subscriptionCachedInputTokens: 0,
    subscriptionInputTokens: 0,
    subscriptionOutputTokens: 0,
  }));
}

function costByBiller(companyId: string, from?: string, to?: string): Row[] {
  const filter = costWhere(from, to);
  return safeAll(
    getSqlite(),
    `SELECT biller,
            COALESCE(SUM(cost_cents), 0) AS cost_cents,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(cached_input_tokens), 0) AS cached_input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COUNT(*) AS api_run_count,
            COUNT(DISTINCT provider) AS provider_count,
            COUNT(DISTINCT model) AS model_count
     FROM cost_events WHERE company_id = ?${filter.sql}
     GROUP BY biller
     ORDER BY cost_cents DESC`,
    [companyId, ...filter.params],
  ).map((row) => ({
    biller: row.biller ?? "api",
    costCents: Number(row.cost_cents ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    cachedInputTokens: Number(row.cached_input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    apiRunCount: Number(row.api_run_count ?? 0),
    subscriptionRunCount: 0,
    subscriptionCachedInputTokens: 0,
    subscriptionInputTokens: 0,
    subscriptionOutputTokens: 0,
    providerCount: Number(row.provider_count ?? 0),
    modelCount: Number(row.model_count ?? 0),
  }));
}

function financeSummary(companyId: string, from?: string, to?: string): Row {
  const rows = financeEvents(companyId, from, to);
  const debit = rows.filter((row) => row.direction === "debit").reduce((sum, row) => sum + row.amountCents, 0);
  const credit = rows.filter((row) => row.direction === "credit").reduce((sum, row) => sum + row.amountCents, 0);
  return {
    companyId,
    debitCents: debit,
    creditCents: credit,
    netCents: debit - credit,
    estimatedDebitCents: 0,
    eventCount: rows.length,
  };
}

function financeEvents(companyId: string, from?: string, to?: string, limit?: string): Row[] {
  const fromEpoch = epoch(from);
  const toEpoch = epoch(to);
  const clauses = ["company_id = ?"];
  const params: any[] = [companyId];
  if (fromEpoch !== null) {
    clauses.push("created_at >= ?");
    params.push(fromEpoch);
  }
  if (toEpoch !== null) {
    clauses.push("created_at <= ?");
    params.push(toEpoch);
  }
  params.push(Math.min(Number(limit ?? 100) || 100, 500));
  return safeAll(
    getSqlite(),
    `SELECT * FROM finance_events WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?`,
    params,
  ).map((row) => ({
    id: row.id,
    companyId: row.company_id,
    agentId: row.agent_id ?? null,
    issueId: row.issue_id ?? null,
    projectId: row.project_id ?? null,
    goalId: row.goal_id ?? null,
    heartbeatRunId: row.heartbeat_run_id ?? null,
    costEventId: row.cost_event_id ?? null,
    billingCode: row.billing_code ?? null,
    description: row.description ?? null,
    eventKind: row.event_kind ?? row.kind ?? "usage",
    direction: Number(row.credit_cents ?? 0) > 0 ? "credit" : "debit",
    biller: row.biller ?? "api",
    provider: row.provider ?? null,
    executionAdapterType: row.execution_adapter_type ?? null,
    pricingTier: row.pricing_tier ?? null,
    region: row.region ?? null,
    model: row.model ?? null,
    quantity: row.quantity ?? null,
    unit: row.unit ?? null,
    amountCents: Number(row.amount_cents ?? row.debit_cents ?? row.credit_cents ?? 0),
    currency: row.currency ?? "USD",
    estimated: !!row.estimated,
    externalInvoiceId: row.external_invoice_id ?? null,
    metadataJson: parseJson(row.metadata_json, null),
    occurredAt: row.occurred_at ? iso(row.occurred_at) : iso(row.created_at),
    createdAt: iso(row.created_at),
  }));
}

function financeByBiller(companyId: string, from?: string, to?: string): Row[] {
  const rows = financeEvents(companyId, from, to);
  const grouped = new Map<string, Row[]>();
  for (const row of rows) grouped.set(row.biller, [...(grouped.get(row.biller) ?? []), row]);
  return [...grouped.entries()].map(([biller, events]) => aggregateFinance(biller, events, "biller"));
}

function financeByKind(companyId: string, from?: string, to?: string): Row[] {
  const rows = financeEvents(companyId, from, to);
  const grouped = new Map<string, Row[]>();
  for (const row of rows) grouped.set(row.eventKind, [...(grouped.get(row.eventKind) ?? []), row]);
  return [...grouped.entries()].map(([eventKind, events]) => aggregateFinance(eventKind, events, "kind"));
}

function aggregateFinance(key: string, events: Row[], mode: "biller" | "kind"): Row {
  const debit = events.filter((row) => row.direction === "debit").reduce((sum, row) => sum + row.amountCents, 0);
  const credit = events.filter((row) => row.direction === "credit").reduce((sum, row) => sum + row.amountCents, 0);
  return {
    [mode === "biller" ? "biller" : "eventKind"]: key,
    debitCents: debit,
    creditCents: credit,
    netCents: debit - credit,
    estimatedDebitCents: 0,
    eventCount: events.length,
    kindCount: new Set(events.map((row) => row.eventKind)).size,
    billerCount: new Set(events.map((row) => row.biller)).size,
  };
}

function budgetOverview(companyId: string): Row {
  const db = getSqlite();
  const policies = safeAll(db, "SELECT * FROM budget_policies WHERE company_id = ? ORDER BY created_at DESC", [
    companyId,
  ]).map((row) => {
    const policy = budgetPolicy(row);
    const currentSpend = budgetPolicySpend(companyId, row);
    const amount = Number(row.amount ?? 0);
    const warningPct = Number(row.warning_pct ?? row.warn_percent ?? 80);
    const warningThreshold = amount > 0 ? amount * (warningPct / 100) : 0;
    return {
      ...policy,
      currentSpend,
      utilizationPercent: amount > 0 ? Math.round((currentSpend / amount) * 100) : 0,
      warningThreshold,
      warningBreached: warningThreshold > 0 && currentSpend >= warningThreshold,
      hardStopBreached: Number(row.hard_stop ?? row.hard_stop_enabled ?? 0) === 1 && amount > 0 && currentSpend >= amount,
    };
  });
  const incidents = safeAll(
    db,
    "SELECT * FROM budget_incidents WHERE company_id = ? AND status = 'active' ORDER BY created_at DESC",
    [companyId],
  ).map((row) => budgetIncident(row));
  const monthSpendCents = Number(
    safeGet(db, "SELECT COALESCE(SUM(cost_cents), 0) AS spend FROM cost_events WHERE company_id = ? AND occurred_at >= ?", [
      companyId,
      currentUtcMonthStart(),
    ])?.spend ?? 0,
  );
  const company = safeGet(db, "SELECT monthly_budget FROM companies WHERE id = ?", [companyId]);
  const monthBudgetCents = Math.round(Number(company?.monthly_budget ?? 0));
  return {
    companyId,
    monthSpendCents,
    monthBudgetCents,
    utilizationPercent: monthBudgetCents > 0 ? Math.round((monthSpendCents / monthBudgetCents) * 100) : 0,
    policies,
    activeIncidents: incidents,
    activeIncidentCount: incidents.length,
    pausedAgentCount: count(db, "agents", "company_id = ? AND status = 'paused'", [companyId]),
    pausedProjectCount: count(db, "projects", "company_id = ? AND status = 'paused'", [companyId]),
    pendingApprovalCount: count(db, "approvals", "company_id = ? AND status = 'pending'", [companyId]),
  };
}

function currentUtcMonthStart(): number {
  const now = new Date();
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000);
}

function budgetPolicySpend(companyId: string, row: Row): number {
  const db = getSqlite();
  const windowFilter = (row.window ?? row.window_kind) === "lifetime" ? "" : " AND occurred_at >= ?";
  const params: any[] = [companyId];
  if (windowFilter) params.push(currentUtcMonthStart());

  if ((row.scope ?? row.scope_type) === "agent") {
    params.push(row.scope_id);
    return Number(
      safeGet(
        db,
        `SELECT COALESCE(SUM(cost_cents), 0) AS spend FROM cost_events WHERE company_id = ?${windowFilter} AND agent_id = ?`,
        params,
      )?.spend ?? 0,
    );
  }

  if ((row.scope ?? row.scope_type) === "project") {
    params.push(row.scope_id);
    return Number(
      safeGet(
        db,
        `SELECT COALESCE(SUM(cost_cents), 0) AS spend FROM cost_events WHERE company_id = ?${windowFilter} AND project_id = ?`,
        params,
      )?.spend ?? 0,
    );
  }

  return Number(
    safeGet(
      db,
      `SELECT COALESCE(SUM(cost_cents), 0) AS spend FROM cost_events WHERE company_id = ?${windowFilter}`,
      params,
    )?.spend ?? 0,
  );
}

function upsertBudgetPolicy(companyId: string, body: Row): Row {
  const db = getSqlite();
  const scopeType = body.scopeType ?? body.scope ?? "company";
  const scopeId = body.scopeId ?? companyId;
  const existing = safeGet(db, "SELECT * FROM budget_policies WHERE company_id = ? AND scope = ? AND scope_id = ?", [
    companyId,
    scopeType,
    scopeId,
  ]);
  const now = nowEpoch();
  if (existing) {
    db.prepare(
      "UPDATE budget_policies SET metric = ?, window = ?, amount = ?, warning_pct = ?, hard_stop = ?, notifications = ?, active = ?, updated_at = ? WHERE id = ?",
    ).run(
      body.metric ?? existing.metric ?? "cost_cents",
      body.windowKind ?? body.window ?? existing.window ?? "calendar_month_utc",
      body.amount ?? existing.amount ?? 0,
      body.warnPercent ?? body.warningPct ?? existing.warning_pct ?? 80,
      body.hardStopEnabled ?? body.hardStop ? 1 : 0,
      body.notifyEnabled ?? body.notifications ?? true ? 1 : 0,
      body.isActive ?? body.active ?? true ? 1 : 0,
      now,
      existing.id,
    );
    return budgetPolicy(safeGet(db, "SELECT * FROM budget_policies WHERE id = ?", [existing.id])!);
  }
  const id = randomUUID();
  db.prepare(
    "INSERT INTO budget_policies (id, company_id, scope, scope_id, metric, window, amount, warning_pct, hard_stop, notifications, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    id,
    companyId,
    scopeType,
    scopeId,
    body.metric ?? "cost_cents",
    body.windowKind ?? body.window ?? "calendar_month_utc",
    body.amount ?? 0,
    body.warnPercent ?? body.warningPct ?? 80,
    body.hardStopEnabled ?? body.hardStop ? 1 : 0,
    body.notifyEnabled ?? body.notifications ?? true ? 1 : 0,
    body.isActive ?? body.active ?? true ? 1 : 0,
    now,
    now,
  );
  return budgetPolicy(safeGet(db, "SELECT * FROM budget_policies WHERE id = ?", [id])!);
}

function budgetPolicy(row: Row): Row {
  const amount = Number(row.amount ?? 0);
  return {
    policyId: row.id,
    companyId: row.company_id,
    scopeType: row.scope ?? row.scope_type ?? "company",
    scopeId: row.scope_id ?? row.company_id,
    scopeName: row.scope_id ?? "Company",
    metric: row.metric ?? "cost_cents",
    windowKind: row.window ?? row.window_kind ?? "calendar_month_utc",
    amount,
    observedAmount: 0,
    remainingAmount: amount,
    utilizationPercent: 0,
    warnPercent: Number(row.warning_pct ?? row.warn_percent ?? 80),
    hardStopEnabled: !!row.hard_stop,
    notifyEnabled: row.notifications !== 0,
    isActive: row.active !== 0,
    status: "ok",
    paused: false,
    pauseReason: null,
    windowStart: new Date().toISOString(),
    windowEnd: new Date().toISOString(),
  };
}

function budgetIncident(row: Row): Row {
  return {
    id: row.id,
    companyId: row.company_id,
    policyId: row.budget_policy_id ?? row.policy_id,
    scopeType: row.scope_type ?? "company",
    scopeId: row.scope_id ?? row.company_id,
    scopeName: "Company",
    metric: row.metric ?? "cost_cents",
    windowKind: row.window_kind ?? "calendar_month_utc",
    windowStart: row.window_start ? iso(row.window_start) : iso(row.created_at),
    windowEnd: row.window_end ? iso(row.window_end) : iso(row.created_at),
    thresholdType: row.threshold_type ?? "hard_stop",
    amountLimit: Number(row.threshold ?? row.amount_limit ?? 0),
    amountObserved: Number(row.observed_amount ?? row.amount_observed ?? 0),
    status: row.status ?? "active",
    approvalId: row.linked_approval_id ?? row.approval_id ?? null,
    approvalStatus: null,
    resolvedAt: row.resolved_at ? iso(row.resolved_at) : null,
    createdAt: iso(row.created_at),
    updatedAt: row.updated_at ? iso(row.updated_at) : iso(row.created_at),
  };
}

function getIssue(id: string): Row | null {
  return safeGet(getSqlite(), "SELECT * FROM issues WHERE id = ? OR identifier = ?", [id, id]);
}

function issueDetail(issue: Row | null): Row | null {
  if (!issue) return null;
  const json = rowToJson(issue);
  const labels = safeAll(
    getSqlite(),
    "SELECT l.* FROM labels l JOIN issue_labels il ON il.label_id = l.id WHERE il.issue_id = ?",
    [issue.id],
  ).map((row) => rowToJson(row));
  const documents = documentsForIssue(issue.id);
  return {
    ...json,
    assigneeAgentId: json.assigneeAgentId ?? json.agentAssigneeId ?? null,
    assigneeUserId: json.assigneeUserId ?? json.humanAssigneeId ?? null,
    executionAgentNameKey: json.executionAgentNameKey ?? json.executionAgentKey ?? null,
    executionLockedAt: json.executionLockedAt ?? json.executionLockAt ?? null,
    labelIds: labels.map((label) => label.id),
    labels,
    documentSummaries: documents.map(({ body, ...doc }) => doc),
    planDocument: documents.find((doc) => doc.key === "plan") ?? null,
    workProducts: [],
  };
}

function comment(row: Row | null): Row | null {
  if (!row) return null;
  const json = rowToJson(row);
  return {
    ...json,
    authorAgentId: json.authorType === "agent" ? json.authorId : null,
    authorUserId: json.authorType !== "agent" ? json.authorId : null,
  };
}

function activityForIssue(issueId: string): Row[] {
  return safeAll(
    getSqlite(),
    "SELECT * FROM activity_events WHERE entity_type = 'issue' AND entity_id = ? ORDER BY created_at DESC",
    [issueId],
  ).map((row) => rowToJson(enrichRow(row, "activityEvent")));
}

function agentAdapter(agentId: string | null): string {
  if (!agentId) return "claude_local";
  const agent = safeGet(getSqlite(), "SELECT runtime_type FROM agents WHERE id = ?", [agentId]);
  return agent?.runtime_type ?? "claude_local";
}

function documentsForIssue(issueId: string): Row[] {
  return safeAll(getSqlite(), "SELECT * FROM documents WHERE issue_id = ? ORDER BY updated_at DESC", [
    issueId,
  ]).map((row) => documentRow(row));
}

function documentByKeyResponse(c: any) {
  const issue = getIssue(c.req.param("issueId") as string);
  if (!issue) return httpError(c, 404, "NOT_FOUND", "Issue not found");
  if (!canAccess(c, issue.company_id)) return forbidden(c);
  const doc = safeGet(getSqlite(), "SELECT * FROM documents WHERE issue_id = ? AND key = ?", [
    issue.id,
    c.req.param("key") as string,
  ]);
  if (!doc) return httpError(c, 404, "NOT_FOUND", "Document not found");
  return ok(c, documentRow(doc));
}

function documentRow(row: Row | null): Row {
  const json = rowToJson(row ?? {});
  return {
    ...json,
    title: json.title ?? null,
    format: json.format ?? "markdown",
    latestRevisionId: json.latestRevisionId ?? null,
    latestRevisionNumber: json.latestRevisionNumber ?? 1,
    createdByAgentId: json.createdByAgentId ?? null,
    createdByUserId: json.createdByUserId ?? null,
    updatedByAgentId: json.updatedByAgentId ?? null,
    updatedByUserId: json.updatedByUserId ?? null,
  };
}

function documentRevision(row: Row, doc: Row, revisionNumber: number): Row {
  const json = rowToJson(row);
  return {
    ...json,
    companyId: doc.company_id,
    issueId: doc.issue_id,
    key: doc.key,
    revisionNumber,
    title: json.title ?? null,
    format: json.format ?? "markdown",
    createdByAgentId: null,
    createdByUserId: json.changedBy ?? null,
  };
}

function attachment(row: Row): Row {
  const json = rowToJson(row);
  return {
    ...json,
    issueCommentId: json.issueCommentId ?? json.commentId ?? null,
    provider: json.provider ?? "local",
    objectKey: json.objectKey ?? "",
    contentType: json.contentType ?? "application/octet-stream",
    byteSize: Number(json.byteSize ?? 0),
    sha256: json.sha256 ?? json.hash ?? "",
    createdByAgentId: json.createdByAgentId ?? null,
    createdByUserId: json.createdByUserId ?? null,
    updatedAt: json.updatedAt ?? json.createdAt,
    contentPath: json.contentPath ?? "",
  };
}

function getApproval(id: string): Row | null {
  return safeGet(getSqlite(), "SELECT * FROM approvals WHERE id = ?", [id]);
}

function approvalResponse(c: any) {
  const approval = getApproval(c.req.param("id") as string);
  if (!approval) return httpError(c, 404, "NOT_FOUND", "Approval not found");
  if (!canAccess(c, approval.company_id)) return forbidden(c);
  return ok(c, rowToJson(enrichRow(approval, "approval")));
}

async function decideApproval(c: any, status: string) {
  const approval = getApproval(c.req.param("id") as string);
  if (!approval) return httpError(c, 404, "NOT_FOUND", "Approval not found");
  if (!canAccess(c, approval.company_id)) return forbidden(c);
  const body = await c.req.json().catch(() => ({}));
  const result = await applyApprovalDecision({
    approvalId: approval.id,
    companyId: approval.company_id,
    status: (status === "pending" ? "pending" : status) as
      | "approved"
      | "rejected"
      | "revision_requested"
      | "pending",
    note: body.decisionNote ?? body.note ?? null,
    decidedBy: (c.get("actor") as Actor | undefined)?.id ?? null,
    payload: Object.prototype.hasOwnProperty.call(body, "payload") ? redactApprovalPayload(body.payload) : undefined,
    description: Object.prototype.hasOwnProperty.call(body, "description") ? body.description : undefined,
  });
  if (!result.ok) {
    return httpError(c, result.code === "NOT_FOUND" ? 404 : 400, result.code, result.message);
  }
  return ok(c, rowToJson(enrichRow(result.approval, "approval")));
}

function entityById(c: any, table: string, notFound: string) {
  if (!identifier(table)) return httpError(c, 404, "NOT_FOUND", notFound);
  const row = safeGet(getSqlite(), `SELECT * FROM ${table} WHERE id = ?`, [c.req.param("id") as string]);
  if (!row) return httpError(c, 404, "NOT_FOUND", notFound);
  if (row.company_id && !canAccess(c, row.company_id)) return forbidden(c);
  return ok(c, rowToJson(enrichRow(row, "record")));
}

async function patchEntity(c: any, table: string, scalar: Record<string, string>) {
  if (!identifier(table)) return httpError(c, 404, "NOT_FOUND", "Not found");
  const row = safeGet(getSqlite(), `SELECT * FROM ${table} WHERE id = ?`, [c.req.param("id") as string]);
  if (!row) return httpError(c, 404, "NOT_FOUND", "Not found");
  if (row.company_id && !canAccess(c, row.company_id)) return forbidden(c);
  const body = await c.req.json().catch(() => ({}));
  updateByMap(table, row.id, body, scalar);
  const updated = safeGet(getSqlite(), `SELECT * FROM ${table} WHERE id = ?`, [row.id]);
  return ok(c, rowToJson(enrichRow(updated, "record")));
}

function deleteEntity(c: any, table: string, notFound: string) {
  if (!identifier(table)) return httpError(c, 404, "NOT_FOUND", notFound);
  const row = safeGet(getSqlite(), `SELECT * FROM ${table} WHERE id = ?`, [c.req.param("id") as string]);
  if (!row) return httpError(c, 404, "NOT_FOUND", notFound);
  if (row.company_id && !canAccess(c, row.company_id)) return forbidden(c);
  // Project/goal aliases used raw DELETEs that violated references from issues and routines.
  if (table === "projects") {
    getSqlite().prepare("UPDATE issues SET project_id = NULL WHERE project_id = ?").run(row.id);
    getSqlite().prepare("UPDATE routines SET project_id = NULL WHERE project_id = ?").run(row.id);
    getSqlite().prepare("DELETE FROM project_workspaces WHERE project_id = ?").run(row.id);
    getSqlite().prepare("DELETE FROM project_goals WHERE project_id = ?").run(row.id);
  }
  if (table === "goals") {
    getSqlite().prepare("UPDATE issues SET goal_id = NULL WHERE goal_id = ?").run(row.id);
    getSqlite().prepare("UPDATE routines SET goal_id = NULL WHERE goal_id = ?").run(row.id);
    getSqlite().prepare("DELETE FROM project_goals WHERE goal_id = ?").run(row.id);
  }
  getSqlite().prepare(`DELETE FROM ${table} WHERE id = ?`).run(row.id);
  return c.body(null, 204);
}

function getProjectForRequest(c: any): { row: Row } | { response: Response } {
  const id = c.req.param("id") as string;
  const companyId = c.req.query("companyId");
  const rows = companyId
    ? safeAll(getSqlite(), "SELECT * FROM projects WHERE (id = ? OR url_key = ?) AND company_id = ?", [id, id, companyId])
    : safeAll(getSqlite(), "SELECT * FROM projects WHERE id = ? OR url_key = ?", [id, id]);
  if (rows.length === 0) return { response: httpError(c, 404, "NOT_FOUND", "Project not found") as unknown as Response };
  if (rows.length > 1) return { response: httpError(c, 409, "AMBIGUOUS", "Project lookup is ambiguous") as unknown as Response };
  if (!canAccess(c, rows[0]!.company_id)) return { response: forbidden(c) as unknown as Response };
  return { row: rows[0]! };
}

function projectResponse(c: any) {
  const project = getProjectForRequest(c);
  if ("response" in project) return project.response;
  const json = rowToJson(enrichRow(project.row, "project"));
  json.workspaces = safeAll(getSqlite(), "SELECT * FROM project_workspaces WHERE project_id = ?", [
    project.row.id,
  ]).map((row) => rowToJson(enrichRow(row, "projectWorkspace")));
  return ok(c, json);
}

async function patchProject(c: any) {
  const project = getProjectForRequest(c);
  if ("response" in project) return project.response;
  const body = await c.req.json().catch(() => ({}));
  updateByMap("projects", project.row.id, body, {
    name: "name",
    description: "description",
    status: "status",
    leadAgentId: "lead_agent_id",
    targetDate: "target_date",
    color: "color",
    workspacePolicy: "workspace_policy",
    codebaseSummary: "codebase_summary",
    primaryWorkspaceId: "primary_workspace_id",
  }, {
    envBindings: "env_bindings",
  });
  return projectResponse(c);
}

async function createProjectWorkspace(c: any) {
  const project = getProjectForRequest(c);
  if ("response" in project) return project.response;
  const body = await c.req.json().catch(() => ({}));
  const id = randomUUID();
  const now = nowEpoch();
  getSqlite()
    .prepare(
      "INSERT INTO project_workspaces (id, project_id, company_id, source_type, repo_url, refs, default_ref, local_cwd, setup_command, cleanup_command, runtime_config, visibility, provider_meta, is_primary, shared_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      id,
      project.row.id,
      project.row.company_id,
      body.sourceType ?? "local_path",
      body.repoUrl ?? null,
      JSON.stringify(body.refs ?? []),
      body.defaultRef ?? null,
      body.localCwd ?? null,
      body.setupCommand ?? null,
      body.cleanupCommand ?? null,
      JSON.stringify(body.runtimeConfig ?? {}),
      body.visibility ?? "private",
      JSON.stringify(body.providerMeta ?? {}),
      body.isPrimary ? 1 : 0,
      body.sharedKey ?? null,
      now,
      now,
    );
  return ok(c, rowToJson(enrichRow(safeGet(getSqlite(), "SELECT * FROM project_workspaces WHERE id = ?", [id]), "projectWorkspace")), 201);
}

async function patchProjectWorkspace(c: any) {
  const body = await c.req.json().catch(() => ({}));
  updateByMap("project_workspaces", c.req.param("workspaceId") as string, body, {
    sourceType: "source_type",
    repoUrl: "repo_url",
    defaultRef: "default_ref",
    localCwd: "local_cwd",
    setupCommand: "setup_command",
    cleanupCommand: "cleanup_command",
    visibility: "visibility",
    isPrimary: "is_primary",
    sharedKey: "shared_key",
  }, {
    refs: "refs",
    runtimeConfig: "runtime_config",
    providerMeta: "provider_meta",
  });
  const row = safeGet(getSqlite(), "SELECT * FROM project_workspaces WHERE id = ?", [c.req.param("workspaceId") as string]);
  if (!row) return httpError(c, 404, "NOT_FOUND", "Workspace not found");
  return ok(c, rowToJson(enrichRow(row, "record")));
}

function routineResponse(c: any) {
  const row = safeGet(getSqlite(), "SELECT * FROM routines WHERE id = ?", [c.req.param("id") as string]);
  if (!row) return httpError(c, 404, "NOT_FOUND", "Routine not found");
  if (!canAccess(c, row.company_id)) return forbidden(c);
  const json = rowToJson(enrichRow(row, "routine"));
  const triggers = safeAll(
    getSqlite(),
    "SELECT * FROM routine_triggers WHERE routine_id = ? ORDER BY created_at ASC",
    [row.id],
  );
  json.triggers = triggers
    .map(normalizeRoutineTrigger)
    .filter((trigger): trigger is Row => trigger !== null);
  const recentRuns = routineService.listRunsWithIssues(row.company_id, row.id, 10);
  json.recentRuns = recentRuns.map((run) => rowToJson(enrichRow(run, "routineRun")));
  json.project = null;
  json.assignee = null;
  json.parentIssue = null;
  json.activeIssue = null;
  return ok(c, json);
}

function listRoutineRuns(c: any) {
  const routine = safeGet(getSqlite(), "SELECT id, company_id FROM routines WHERE id = ?", [c.req.param("id") as string]);
  if (!routine) return httpError(c, 404, "NOT_FOUND", "Routine not found");
  if (!canAccess(c, routine.company_id)) return forbidden(c);
  const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 200);
  const rows = routineService.listRunsWithIssues(routine.company_id, routine.id, limit);
  return ok(c, rows.map((row) => rowToJson(enrichRow(row, "routineRun"))));
}

async function patchRoutine(c: any) {
  const row = safeGet(getSqlite(), "SELECT * FROM routines WHERE id = ?", [c.req.param("id") as string]);
  if (!row) return httpError(c, 404, "NOT_FOUND", "Routine not found");
  if (!canAccess(c, row.company_id)) return forbidden(c);
  const body = await c.req.json().catch(() => ({}));
  routineService.update(row.company_id, row.id, body);
  await routineService.syncGatewayCronForRoutine(row.company_id, row.id);
  return routineResponse(c);
}

async function createRoutineTrigger(c: any) {
  const routine = safeGet(getSqlite(), "SELECT * FROM routines WHERE id = ?", [c.req.param("id") as string]);
  if (!routine) return httpError(c, 404, "NOT_FOUND", "Routine not found");
  if (!canAccess(c, routine.company_id)) return forbidden(c);
  const body = await c.req.json().catch(() => ({}));
  const kind = body.kind ?? body.type;
  if (!kind || !["schedule", "webhook", "api"].includes(kind)) {
    return httpError(c, 400, "VALIDATION", "kind must be one of schedule, webhook, or api");
  }
  if (kind === "schedule" && !body.cronExpression) {
    return httpError(c, 400, "VALIDATION", "cronExpression is required for schedule triggers");
  }

  const signingMode = body.signingMode ?? (kind === "webhook" ? "bearer" : "none");
  const webhookSecret = kind === "webhook" && signingMode !== "none"
    ? (body.signingSecret ?? randomBytes(24).toString("hex"))
    : null;

  const trigger = routineService.addTrigger(routine.company_id, routine.id, {
    type: kind,
    label: body.label ?? null,
    enabled: body.enabled ?? true,
    cronExpression: body.cronExpression ?? null,
    timezone: body.timezone ?? "UTC",
    publicTriggerId: body.publicTriggerId ?? body.publicId,
    signingMode,
    signingSecret: webhookSecret,
    replayWindowSec: body.replayWindowSec ?? null,
  });
  if (kind === "schedule") {
    await routineService.syncGatewayCronForTrigger(trigger.id);
  }

  const publicId = trigger.publicTriggerId ?? trigger.publicId ?? trigger.id;
  return ok(c, {
    trigger: normalizeRoutineTrigger(trigger),
    secretMaterial: kind === "webhook" && signingMode !== "none"
      ? {
        webhookUrl: `/api/webhooks/routines/${publicId}`,
        webhookSecret,
      }
      : null,
  }, 201);
}

async function createRoutineRun(c: any) {
  const routine = safeGet(getSqlite(), "SELECT * FROM routines WHERE id = ?", [c.req.param("id") as string]);
  if (!routine) return httpError(c, 404, "NOT_FOUND", "Routine not found");
  if (!canAccess(c, routine.company_id)) return forbidden(c);
  if (routine.status !== "active") {
    return httpError(c, 400, "INVALID_STATE", "Routine must be active to run");
  }
  const body = await c.req.json().catch(() => ({}));
  const source = body.source === "api" ? "api" : "manual";
  const result = routineService.dispatchRoutine({
    companyId: routine.company_id,
    routineId: routine.id,
    triggerId: body.triggerId ?? null,
    source,
    payload: body.payload ?? {},
    idempotencyKey:
      body.idempotencyKey
      ?? c.req.header("Idempotency-Key")
      ?? c.req.header("X-Idempotency-Key")
      ?? null,
    createdStatus: "pending",
  });
  return ok(c, rowToJson(enrichRow(result.run, "routineRun")), 201);
}

async function patchRoutineTrigger(c: any) {
  const trigger = safeGet(getSqlite(), "SELECT * FROM routine_triggers WHERE id = ?", [c.req.param("id") as string]);
  if (!trigger) return httpError(c, 404, "NOT_FOUND", "Trigger not found");
  if (!canAccess(c, trigger.company_id)) return forbidden(c);
  const body = await c.req.json().catch(() => ({}));
  const patch: Row = {};
  for (const key of [
    "label",
    "kind",
    "type",
    "enabled",
    "cronExpression",
    "timezone",
    "publicTriggerId",
    "publicId",
    "signingMode",
    "signingSecret",
    "secretId",
    "replayWindowSec",
    "lastRotatedAt",
  ]) {
    if (key in body) patch[key] = body[key];
  }
  if (Object.keys(patch).length === 0) {
    return httpError(c, 400, "VALIDATION", "No valid fields to update");
  }

  const updated = routineService.updateTrigger(trigger.company_id, trigger.routine_id, trigger.id, patch);
  if (!updated) return httpError(c, 404, "NOT_FOUND", "Trigger not found");
  await routineService.syncGatewayCronForTrigger(trigger.id);
  return ok(c, normalizeRoutineTrigger(updated));
}

function normalizeRoutineTrigger(row: Row | null): Row | null {
  if (!row) return null;
  const json = rowToJson(enrichRow(row, "routineTrigger"));
  delete json.signingSecret;
  return {
    ...json,
    kind: json.kind ?? json.type,
    type: json.type ?? json.kind,
    label: json.label ?? null,
    enabled: json.enabled === undefined || json.enabled === null ? true : !!json.enabled,
    nextRunAt: json.nextRunAt ?? null,
    lastFiredAt: json.lastFiredAt ?? null,
    publicId: json.publicId ?? json.publicTriggerId ?? null,
    publicTriggerId: json.publicTriggerId ?? json.publicId ?? null,
    secretId: json.secretId ?? null,
    replayWindowSec: json.replayWindowSec ?? null,
    lastRotatedAt: json.lastRotatedAt ?? null,
    lastResult: json.lastResult ?? null,
    createdByAgentId: null,
    createdByUserId: null,
    updatedByAgentId: null,
    updatedByUserId: null,
  };
}

function ephemeralOperation(companyId: string, action: string): Row {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    companyId,
    executionWorkspaceId: null,
    heartbeatRunId: null,
    phase: action === "stop" ? "workspace_teardown" : "workspace_provision",
    command: null,
    cwd: null,
    status: "succeeded",
    exitCode: 0,
    logStore: "inline",
    logRef: null,
    logBytes: 0,
    logSha256: null,
    logCompressed: false,
    stdoutExcerpt: null,
    stderrExcerpt: null,
    metadata: {},
    startedAt: now,
    finishedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

function closeReadiness(id: string): Row {
  return {
    workspaceId: id,
    ready: true,
    blockers: [],
    actions: [],
    linkedIssues: [],
    git: {
      dirty: false,
      branch: null,
      ahead: 0,
      behind: 0,
      remoteUrl: null,
      warnings: [],
    },
  };
}

function createInviteResponse(c: any, body: Row) {
  const token = randomBytes(24).toString("hex");
  return ok(c, {
    id: randomUUID(),
    token,
    inviteUrl: `/invite/${token}`,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    allowedJoinTypes: body.allowedJoinTypes ?? "agent",
    companyName: null,
    onboardingTextPath: null,
    onboardingTextUrl: null,
    inviteMessage: body.agentMessage ?? null,
  }, 201);
}

function inviteOnboarding(token: string): Row {
  return {
    invite: {
      id: token,
      companyId: null,
      companyName: null,
      inviteType: "company_join",
      allowedJoinTypes: "both",
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    },
    onboarding: {
      inviteMessage: null,
      connectivity: {
        guidance: "",
        connectionCandidates: [],
      },
      textInstructions: {},
    },
  };
}

function createAgentKey(agent: Row, name: string): Row {
  const id = randomUUID();
  const token = `pcp_${randomBytes(32).toString("hex")}`;
  const now = nowEpoch();
  getSqlite()
    .prepare("INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, agent.id, agent.company_id, name, createHash("sha256").update(token).digest("hex"), token.slice(0, 12), now);
  return { id, token, createdAt: iso(now) };
}

function cliAuthChallengeResponse(c: any) {
  const id = c.req.param("id") as string;
  const row = safeGet(getSqlite(), "SELECT * FROM cli_auth_challenges WHERE id = ?", [id]);
  return ok(c, {
    id,
    status: row?.status ?? "expired",
    command: "paperclip auth",
    clientName: null,
    requestedAccess: "board",
    requestedCompanyId: null,
    requestedCompanyName: null,
    approvedAt: null,
    cancelledAt: null,
    expiresAt: row?.expires_at ? iso(row.expires_at) : new Date().toISOString(),
    approvedByUser: null,
    requiresSignIn: false,
    canApprove: !!row && row.status === "pending",
    currentUserId: "__local_board__",
  });
}

function updateCliAuthChallenge(c: any, status: string) {
  const id = c.req.param("id") as string;
  if (safeGet(getSqlite(), "SELECT id FROM cli_auth_challenges WHERE id = ?", [id])) {
    getSqlite().prepare("UPDATE cli_auth_challenges SET status = ? WHERE id = ?").run(status, id);
  }
  return ok(c, status === "approved"
    ? { approved: true, status, userId: "__local_board__", keyId: null, expiresAt: new Date().toISOString() }
    : { cancelled: true, status });
}
