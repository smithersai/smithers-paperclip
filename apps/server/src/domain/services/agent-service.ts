/**
 * Agent domain service.
 *
 * Handles agent CRUD, status transitions, org hierarchy validation,
 * shortname collision checks, API key management, permissions,
 * runtime config, and budget assignment.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, parseJson, nowEpoch, buildSetClause } from "./helpers.js";
import {
  assertAgentMayPause,
  assertAgentMayResume,
  detectReportingCycle,
  isAgentShortnameAvailable,
} from "./invariants.js";

function db() {
  return getSqlite();
}

function hydrateAgent(row: Record<string, any>): Record<string, any> {
  const agent = toCamel(row);
  agent.capabilities = parseJson(row.capabilities);
  agent.runtimeConfig = parseJson(row.runtime_config);
  agent.permissions = parseJson(row.permissions);
  agent.metadata = parseJson(row.metadata);
  return agent;
}

export const agentService = {
  assertShortnameAvailable(companyId: string, urlKey: string, excludeId?: string) {
    const rows = excludeId
      ? (db()
          .prepare("SELECT url_key, status FROM agents WHERE company_id = ? AND url_key = ? AND id != ?")
          .all(companyId, urlKey, excludeId) as Array<{ url_key: string; status: string | null }>)
      : (db()
          .prepare("SELECT url_key, status FROM agents WHERE company_id = ? AND url_key = ?")
          .all(companyId, urlKey) as Array<{ url_key: string; status: string | null }>);

    const available = isAgentShortnameAvailable(
      urlKey,
      rows.map((row) => ({ urlKey: row.url_key, status: row.status })),
    );
    if (!available) {
      throw new Error(`Agent with url_key "${urlKey}" already exists in this company`);
    }
  },

  /** List agents for a company. */
  list(companyId: string) {
    const rows = db()
      .prepare("SELECT * FROM agents WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return rows.map(hydrateAgent);
  },

  /** Fetch an agent by id for a company. */
  getById(companyId: string, id: string) {
    const row = db()
      .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? hydrateAgent(row) : null;
  },

  /** Create an agent for a company. */
  create(
    companyId: string,
    data: {
      name: string;
      role?: string;
      title?: string;
      icon?: string;
      reportsTo?: string;
      capabilities?: any;
      runtimeType?: string;
      runtimeConfig?: any;
      monthlyBudget?: number;
      permissions?: any;
      metadata?: any;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();
    const urlKey = this.generateUrlKey(data.name);

    const company = db().prepare("SELECT id FROM companies WHERE id = ?").get(companyId);
    if (!company) {
      throw new Error(`Company not found: ${companyId}`);
    }

    // Shortnames collide only against non-terminated agents.
    this.assertShortnameAvailable(companyId, urlKey);

    // Validate reportsTo: must be in same company and no cycles
    if (data.reportsTo) {
      const manager = db()
        .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
        .get(data.reportsTo, companyId);
      if (!manager) {
        throw new Error("reportsTo agent not found in same company");
      }
      // No cycle possible since this agent doesn't exist yet
    }

    db()
      .prepare(
        `INSERT INTO agents (id, company_id, name, url_key, role, title, icon, status, reports_to,
         capabilities, runtime_type, runtime_config, monthly_budget, current_month_spend,
         permissions, metadata, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.name,
        urlKey,
        data.role ?? "general",
        data.title ?? null,
        data.icon ?? null,
        data.reportsTo ?? null,
        data.capabilities ? JSON.stringify(data.capabilities) : null,
        data.runtimeType ?? "claude_local",
        data.runtimeConfig ? JSON.stringify(data.runtimeConfig) : "{}",
        data.monthlyBudget ?? null,
        data.permissions ? JSON.stringify(data.permissions) : "{}",
        data.metadata ? JSON.stringify(data.metadata) : "{}",
        now,
        now,
      );

    return this.getById(companyId, id);
  },

  /** Update an agent for a company. */
  update(
    companyId: string,
    id: string,
    data: Record<string, any>,
  ) {
    // If urlKey is changing, validate uniqueness
    if (data.name !== undefined) {
      const newUrlKey = this.generateUrlKey(data.name);
      this.assertShortnameAvailable(companyId, newUrlKey, id);
      data.urlKey = newUrlKey;
    }

    // If reportsTo is changing, validate
    if (data.reportsTo !== undefined && data.reportsTo !== null) {
      const manager = db()
        .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
        .get(data.reportsTo, companyId);
      if (!manager) {
        throw new Error("reportsTo agent not found in same company");
      }
      this.validateNoCycles(companyId, id, data.reportsTo);
    }

    // Serialize JSON fields
    const toSerialize = ["capabilities", "runtimeConfig", "permissions", "metadata"];
    for (const key of toSerialize) {
      if (key in data && data[key] !== null && typeof data[key] === "object") {
        data[key] = JSON.stringify(data[key]);
      }
    }

    const { clause, params } = buildSetClause(data, [
      "name",
      "urlKey",
      "role",
      "title",
      "icon",
      "reportsTo",
      "capabilities",
      "runtimeType",
      "runtimeConfig",
      "monthlyBudget",
      "permissions",
      "metadata",
    ]);
    if (!clause) return this.getById(companyId, id);

    const now = nowEpoch();
    db()
      .prepare(`UPDATE agents SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
      .run(...params, now, id, companyId);

    return this.getById(companyId, id);
  },

  /** Pause an agent. */
  pause(companyId: string, id: string, reason?: string) {
    const current = this.getById(companyId, id);
    if (!current) return null;
    assertAgentMayPause(current.status);

    const now = nowEpoch();
    db()
      .prepare(
        "UPDATE agents SET status = 'paused', pause_reason = ?, paused_at = ?, updated_at = ? WHERE id = ? AND company_id = ?",
      )
      .run(reason ?? null, now, now, id, companyId);
    return this.getById(companyId, id);
  },

  /** Resume a paused agent. */
  resume(companyId: string, id: string) {
    const current = this.getById(companyId, id);
    if (!current) return null;
    assertAgentMayResume(current.status);

    const now = nowEpoch();
    db()
      .prepare(
        "UPDATE agents SET status = 'active', pause_reason = NULL, paused_at = NULL, updated_at = ? WHERE id = ? AND company_id = ?",
      )
      .run(now, id, companyId);
    return this.getById(companyId, id);
  },

  /** Terminate an agent. */
  terminate(companyId: string, id: string) {
    const agent = this.getById(companyId, id);
    if (agent && agent.status === "terminated") {
      return agent; // already terminated, idempotent
    }
    const now = nowEpoch();
    db()
      .prepare(
        "UPDATE agents SET status = 'terminated', updated_at = ? WHERE id = ? AND company_id = ?",
      )
      .run(now, id, companyId);
    return this.getById(companyId, id);
  },

  /** Delete an agent for a company. */
  delete(companyId: string, id: string) {
    // Physical deletes fail or orphan references from issues, runs, projects, and goals.
    const now = nowEpoch();
    const txn = db().transaction(() => {
      db()
        .prepare("UPDATE agent_api_keys SET revoked_at = ? WHERE agent_id = ? AND company_id = ? AND revoked_at IS NULL")
        .run(now, id, companyId);
      db()
        .prepare("UPDATE agents SET status = 'terminated', updated_at = ? WHERE id = ? AND company_id = ?")
        .run(now, id, companyId);
    });
    txn();
  },

  /** Validate that a manager assignment will not create an agent cycle. */
  validateNoCycles(companyId: string, agentId: string, newManagerId: string) {
    const hasCycle = detectReportingCycle(agentId, newManagerId, (currentId) => {
      const row = db()
        .prepare("SELECT reports_to FROM agents WHERE id = ? AND company_id = ?")
        .get(currentId, companyId) as { reports_to: string | null } | undefined;
      return row?.reports_to ?? null;
    });
    if (hasCycle) {
      throw new Error("Cycle detected in reporting chain");
    }
  },

  /** Generate a URL key for an agent name. */
  generateUrlKey(name: string): string {
    return name
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
  },
};
