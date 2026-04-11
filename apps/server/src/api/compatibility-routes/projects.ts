/**
 * Project CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { executionWorkspaceService } from "../../domain/services/execution-workspace-service.js";
import {
  toJson,
  enrichRow,
  httpError,
  paginate,
  nowEpoch,
  slugify,
} from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import type { ServerTelemetry } from "../../telemetry.js";

export function projectRoutes(telemetry: ServerTelemetry) {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list projects
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);
    const status = c.req.query("status");

    let query = "SELECT * FROM projects WHERE company_id = ?";
    const params: any[] = [companyId];

    if (status) {
      query += " AND status = ?";
      params.push(status);
    }

    query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((r) => toJson(enrichRow(r, "project"))));
  });

  // POST / — create project
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.name) {
      return httpError(c, 400, "VALIDATION", "name is required");
    }

    let urlKey = slugify(body.name);
    const existingKey = db
      .prepare("SELECT id FROM projects WHERE company_id = ? AND url_key = ?")
      .get(companyId, urlKey);
    if (existingKey) {
      urlKey = `${urlKey}-${randomUUID().slice(0, 6)}`;
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO projects (id, company_id, url_key, name, description, status, lead_agent_id, target_date, color, env_bindings, workspace_policy, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      companyId,
      urlKey,
      body.name,
      body.description ?? null,
      body.status ?? "backlog",
      body.leadAgentId ?? null,
      body.targetDate ?? null,
      body.color ?? null,
      body.envBindings ? JSON.stringify(body.envBindings) : "{}",
      body.workspacePolicy ?? null,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
    await telemetry.trackProjectCreated();
    return c.json(toJson(enrichRow(row, "project")), 201);
  });

  // GET /:id — get project detail with workspaces
  app.get("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM projects WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Project not found");
    }

    const workspaces = db
      .prepare("SELECT * FROM project_workspaces WHERE project_id = ? ORDER BY created_at ASC")
      .all(id);

    const enriched = enrichRow(row, "project");
    const result = toJson(enriched);
    result.workspaces = workspaces.map((w) => toJson(enrichRow(w, "projectWorkspace")));

    return c.json(result);
  });

  // PATCH /:id — update project
  app.patch("/:id", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM projects WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Project not found");
    }

    const allowedFields: Record<string, string> = {
      name: "name",
      description: "description",
      status: "status",
      leadAgentId: "lead_agent_id",
      targetDate: "target_date",
      color: "color",
      workspacePolicy: "workspace_policy",
      codebaseSummary: "codebase_summary",
      primaryWorkspaceId: "primary_workspace_id",
      pauseReason: "pause_reason",
    };
    const jsonFields: Record<string, string> = {
      envBindings: "env_bindings",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(body[camel]);
      }
    }
    for (const [camel, snake] of Object.entries(jsonFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(JSON.stringify(body[camel]));
      }
    }

    if (body.status === "paused") {
      sets.push("paused_at = ?");
      vals.push(nowEpoch());
    }
    if (body.status === "archived") {
      sets.push("archived_at = ?");
      vals.push(nowEpoch());
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...vals);

    const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "project")));
  });

  // DELETE /:id — delete project
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM projects WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Project not found");
    }

    // Nullify references in issues before deleting
    db.prepare("UPDATE issues SET project_id = NULL WHERE project_id = ?").run(id);
    db.prepare("UPDATE routines SET project_id = NULL WHERE project_id = ?").run(id);
    db.prepare("DELETE FROM project_workspaces WHERE project_id = ?").run(id);
    db.prepare("DELETE FROM project_goals WHERE project_id = ?").run(id);
    db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  // POST /:id/workspaces — add workspace
  app.post("/:id/workspaces", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const projectId = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const project = db
      .prepare("SELECT id FROM projects WHERE id = ? AND company_id = ?")
      .get(projectId, companyId);
    if (!project) {
      return httpError(c, 404, "NOT_FOUND", "Project not found");
    }

    const id = randomUUID();
    const now = nowEpoch();

    db.prepare(
      `INSERT INTO project_workspaces (id, project_id, company_id, source_type, repo_url, refs, default_ref, local_cwd, setup_command, cleanup_command, runtime_config, visibility, provider_meta, is_primary, shared_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      projectId,
      companyId,
      body.sourceType ?? "local_path",
      body.repoUrl ?? null,
      body.refs ? JSON.stringify(body.refs) : "[]",
      body.defaultRef ?? null,
      body.localCwd ?? null,
      body.setupCommand ?? null,
      body.cleanupCommand ?? null,
      body.runtimeConfig ? JSON.stringify(body.runtimeConfig) : "{}",
      body.visibility ?? "private",
      body.providerMeta ? JSON.stringify(body.providerMeta) : "{}",
      body.isPrimary ? 1 : 0,
      body.sharedKey ?? null,
      now,
      now
    );

    const row = db.prepare("SELECT * FROM project_workspaces WHERE id = ?").get(id);
    return c.json(toJson(enrichRow(row, "project")), 201);
  });

  // PATCH /:id/workspaces/:wid — update workspace
  app.patch("/:id/workspaces/:wid", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const projectId = c.req.param("id") as string;
    const wid = c.req.param("wid") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM project_workspaces WHERE id = ? AND project_id = ? AND company_id = ?"
      )
      .get(wid, projectId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Workspace not found");
    }

    const allowedFields: Record<string, string> = {
      sourceType: "source_type",
      repoUrl: "repo_url",
      defaultRef: "default_ref",
      localCwd: "local_cwd",
      setupCommand: "setup_command",
      cleanupCommand: "cleanup_command",
      visibility: "visibility",
      isPrimary: "is_primary",
      sharedKey: "shared_key",
    };
    const jsonFields: Record<string, string> = {
      refs: "refs",
      runtimeConfig: "runtime_config",
      providerMeta: "provider_meta",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in body) {
        let val = body[camel];
        if (snake === "is_primary") val = val ? 1 : 0;
        sets.push(`${snake} = ?`);
        vals.push(val);
      }
    }
    for (const [camel, snake] of Object.entries(jsonFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        vals.push(JSON.stringify(body[camel]));
      }
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(wid);

    db.prepare(`UPDATE project_workspaces SET ${sets.join(", ")} WHERE id = ?`).run(
      ...vals
    );

    const row = db.prepare("SELECT * FROM project_workspaces WHERE id = ?").get(wid);
    return c.json(toJson(enrichRow(row, "project")));
  });

  // DELETE /:id/workspaces/:wid — delete workspace
  app.delete("/:id/workspaces/:wid", (c) => {
    const companyId = c.req.param("companyId") as string;
    const projectId = c.req.param("id") as string;
    const wid = c.req.param("wid") as string;
    const db = getSqlite();

    const existing = db
      .prepare(
        "SELECT id FROM project_workspaces WHERE id = ? AND project_id = ? AND company_id = ?"
      )
      .get(wid, projectId, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Workspace not found");
    }

    db.prepare("DELETE FROM project_workspaces WHERE id = ?").run(wid);
    return c.body(null, 204);
  });

  // POST /:id/workspaces/:wid/runtime-services/:action — control runtime services
  app.post("/:id/workspaces/:wid/runtime-services/:action", (c) => {
    const companyId = c.req.param("companyId") as string;
    const projectId = c.req.param("id") as string;
    const wid = c.req.param("wid") as string;
    const action = c.req.param("action") as "start" | "stop" | "restart";
    if (action !== "start" && action !== "stop" && action !== "restart") {
      return httpError(c, 400, "VALIDATION", "Action must be start, stop, or restart");
    }

    const workspace = getSqlite()
      .prepare("SELECT * FROM project_workspaces WHERE id = ? AND project_id = ? AND company_id = ?")
      .get(wid, projectId, companyId) as Record<string, any> | undefined;
    if (!workspace) {
      return httpError(c, 404, "NOT_FOUND", "Workspace not found");
    }

    try {
      const result = executionWorkspaceService.controlProjectWorkspaceRuntimeServices(wid, action);
      return c.json({
        workspace: toJson(enrichRow(result.workspace, "projectWorkspace")),
        operation: toJson(enrichRow(result.operation, "workspaceOperation")),
      });
    } catch (error) {
      return httpError(
        c,
        400,
        "VALIDATION",
        error instanceof Error ? error.message : "Unable to control runtime services",
      );
    }
  });

  return app;
}
