/**
 * Project domain service.
 *
 * Handles project CRUD, workspace management, env bindings,
 * runtime services, and codebase summary.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, parseJson, nowEpoch, buildSetClause } from "./helpers.js";

function db() {
  return getSqlite();
}

function hydrateProject(row: Record<string, any>): Record<string, any> {
  const project = toCamel(row);
  project.envBindings = parseJson(row.env_bindings);
  return project;
}

export const projectService = {
  ensureAgentCompany(companyId: string, agentId: string, fieldName = "Lead agent") {
    const row = db()
      .prepare("SELECT company_id FROM agents WHERE id = ?")
      .get(agentId) as { company_id: string } | undefined;
    if (!row || row.company_id !== companyId) {
      throw new Error(`${fieldName} not found in this company`);
    }
  },

  ensureProjectCompany(companyId: string, projectId: string) {
    const row = db()
      .prepare("SELECT company_id FROM projects WHERE id = ?")
      .get(projectId) as { company_id: string } | undefined;
    if (!row || row.company_id !== companyId) {
      throw new Error("Project not found in this company");
    }
  },

  /** List projects for a company. */
  list(companyId: string) {
    const rows = db()
      .prepare("SELECT * FROM projects WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return rows.map(hydrateProject);
  },

  /** Fetch a project by id for a company. */
  getById(companyId: string, id: string) {
    const row = db()
      .prepare("SELECT * FROM projects WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? hydrateProject(row) : null;
  },

  /** Create a project for a company. */
  create(
    companyId: string,
    data: {
      name: string;
      description?: string;
      status?: string;
      leadAgentId?: string;
      targetDate?: string;
      color?: string;
      envBindings?: any;
      workspacePolicy?: string;
      codebaseSummary?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();
    const urlKey = data.name
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");

    // Validate url_key uniqueness within company
    const existing = db()
      .prepare("SELECT id FROM projects WHERE company_id = ? AND url_key = ?")
      .get(companyId, urlKey);
    if (existing) {
      throw new Error(`Project with url_key "${urlKey}" already exists in this company`);
    }
    if (data.leadAgentId) {
      this.ensureAgentCompany(companyId, data.leadAgentId);
    }

    db()
      .prepare(
        `INSERT INTO projects (id, company_id, url_key, name, description, status, lead_agent_id,
         target_date, color, env_bindings, workspace_policy, codebase_summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        urlKey,
        data.name,
        data.description ?? null,
        data.status ?? "backlog",
        data.leadAgentId ?? null,
        data.targetDate ?? null,
        data.color ?? null,
        data.envBindings ? JSON.stringify(data.envBindings) : "{}",
        data.workspacePolicy ?? null,
        data.codebaseSummary ?? null,
        now,
        now,
      );

    return this.getById(companyId, id);
  },

  /** Update a project for a company. */
  update(companyId: string, id: string, data: Record<string, any>) {
    if (data.leadAgentId) {
      this.ensureAgentCompany(companyId, data.leadAgentId);
    }

    // Serialize JSON fields
    if ("envBindings" in data && data.envBindings !== null && typeof data.envBindings === "object") {
      data.envBindings = JSON.stringify(data.envBindings);
    }

    const { clause, params } = buildSetClause(data, [
      "name",
      "description",
      "status",
      "leadAgentId",
      "targetDate",
      "color",
      "envBindings",
      "pauseReason",
      "workspacePolicy",
      "codebaseSummary",
      "primaryWorkspaceId",
    ]);
    if (!clause) return this.getById(companyId, id);
    const now = nowEpoch();
    db()
      .prepare(`UPDATE projects SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
      .run(...params, now, id, companyId);
    return this.getById(companyId, id);
  },

  /** Delete a project for a company. */
  delete(companyId: string, id: string) {
    db().prepare("DELETE FROM projects WHERE id = ? AND company_id = ?").run(id, companyId);
  },

  // ── Workspace management ──

  /** Add an execution workspace to a project. */
  addWorkspace(
    companyId: string,
    projectId: string,
    data: {
      sourceType?: string;
      repoUrl?: string;
      refs?: any;
      defaultRef?: string;
      localCwd?: string;
      setupCommand?: string;
      cleanupCommand?: string;
      runtimeConfig?: any;
      visibility?: string;
      providerMeta?: any;
      isPrimary?: boolean;
      sharedKey?: string;
    },
  ) {
    this.ensureProjectCompany(companyId, projectId);

    const id = randomUUID();
    const now = nowEpoch();

    db()
      .prepare(
        `INSERT INTO project_workspaces (id, project_id, company_id, source_type, repo_url, refs, default_ref,
         local_cwd, setup_command, cleanup_command, runtime_config, visibility, provider_meta, is_primary, shared_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        companyId,
        data.sourceType ?? "local_path",
        data.repoUrl ?? null,
        data.refs ? JSON.stringify(data.refs) : "[]",
        data.defaultRef ?? null,
        data.localCwd ?? null,
        data.setupCommand ?? null,
        data.cleanupCommand ?? null,
        data.runtimeConfig ? JSON.stringify(data.runtimeConfig) : "{}",
        data.visibility ?? "private",
        data.providerMeta ? JSON.stringify(data.providerMeta) : "{}",
        data.isPrimary ? 1 : 0,
        data.sharedKey ?? null,
        now,
        now,
      );

    const row = db().prepare("SELECT * FROM project_workspaces WHERE id = ?").get(id) as Record<string, any>;
    return toCamel(row);
  },

  /** Update a project execution workspace. */
  updateWorkspace(companyId: string, projectId: string, workspaceId: string, data: Record<string, any>) {
    this.ensureProjectCompany(companyId, projectId);

    // Serialize JSON fields
    for (const key of ["refs", "runtimeConfig", "providerMeta"]) {
      if (key in data && data[key] !== null && typeof data[key] === "object") {
        data[key] = JSON.stringify(data[key]);
      }
    }
    if ("isPrimary" in data) {
      data.isPrimary = data.isPrimary ? 1 : 0;
    }

    const { clause, params } = buildSetClause(data, [
      "sourceType",
      "repoUrl",
      "refs",
      "defaultRef",
      "localCwd",
      "setupCommand",
      "cleanupCommand",
      "runtimeConfig",
      "visibility",
      "providerMeta",
      "isPrimary",
      "sharedKey",
    ]);
    if (!clause) {
      const row = db().prepare("SELECT * FROM project_workspaces WHERE id = ? AND company_id = ?").get(workspaceId, companyId) as Record<string, any> | undefined;
      return row ? toCamel(row) : null;
    }
    const now = nowEpoch();
    db()
      .prepare(
        `UPDATE project_workspaces SET ${clause}, updated_at = ? WHERE id = ? AND project_id = ? AND company_id = ?`,
      )
      .run(...params, now, workspaceId, projectId, companyId);

    const row = db()
      .prepare("SELECT * FROM project_workspaces WHERE id = ? AND company_id = ?")
      .get(workspaceId, companyId) as Record<string, any> | undefined;
    return row ? toCamel(row) : null;
  },

  /** Delete a project execution workspace. */
  deleteWorkspace(companyId: string, projectId: string, workspaceId: string) {
    this.ensureProjectCompany(companyId, projectId);

    db()
      .prepare("DELETE FROM project_workspaces WHERE id = ? AND project_id = ? AND company_id = ?")
      .run(workspaceId, projectId, companyId);
  },
};
