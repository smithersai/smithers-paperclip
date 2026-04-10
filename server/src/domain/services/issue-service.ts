/**
 * Issue domain service.
 *
 * Handles issue CRUD, status transitions, atomic checkout, release,
 * assignee management, label management, blocking relations,
 * parent/child relationships, and workspace inheritance.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, parseJson, nowEpoch, buildSetClause } from "./helpers.js";

function db() {
  return getSqlite();
}

function hydrateIssue(row: Record<string, any>): Record<string, any> {
  const issue = toCamel(row);
  issue.ancestors = parseJson(row.ancestors);
  issue.assigneeRuntimeOverrides = parseJson(row.assignee_runtime_overrides);
  return issue;
}

export const issueService = {
  list(
    companyId: string,
    filters?: {
      status?: string;
      assignee?: string;
      project?: string;
      parent?: string;
      search?: string;
    },
  ) {
    let sql = "SELECT * FROM issues WHERE company_id = ?";
    const params: any[] = [companyId];

    if (filters?.status) {
      sql += " AND status = ?";
      params.push(filters.status);
    }
    if (filters?.assignee) {
      sql += " AND agent_assignee_id = ?";
      params.push(filters.assignee);
    }
    if (filters?.project) {
      sql += " AND project_id = ?";
      params.push(filters.project);
    }
    if (filters?.parent) {
      sql += " AND parent_id = ?";
      params.push(filters.parent);
    }
    if (filters?.search) {
      sql += " AND (title LIKE ? OR description LIKE ? OR identifier LIKE ?)";
      const term = `%${filters.search}%`;
      params.push(term, term, term);
    }

    sql += " ORDER BY created_at DESC";
    const rows = db().prepare(sql).all(...params) as Record<string, any>[];
    return rows.map(hydrateIssue);
  },

  getById(companyId: string, id: string) {
    const row = db()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!row) return null;

    const issue = hydrateIssue(row);

    // Attach labels
    const labelRows = db()
      .prepare(
        `SELECT l.* FROM labels l
         JOIN issue_labels il ON il.label_id = l.id
         WHERE il.issue_id = ?`,
      )
      .all(id) as Record<string, any>[];
    issue.labels = toCamelArray(labelRows);

    return issue;
  },

  create(
    companyId: string,
    data: {
      title: string;
      description?: string;
      status?: string;
      priority?: string;
      projectId?: string;
      projectWorkspaceId?: string;
      goalId?: string;
      parentId?: string;
      agentAssigneeId?: string;
      humanAssigneeId?: string;
      creatorType?: string;
      creatorId?: string;
      originKind?: string;
      originId?: string;
      originRunId?: string;
      requestDepth?: number;
      billingCode?: string;
      executionPolicy?: string;
      executionWorkspacePreference?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();

    // Generate issue number using atomic increment on company
    const counterRow = db()
      .prepare(
        "UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ? RETURNING issue_counter, issue_prefix",
      )
      .get(now, companyId) as { issue_counter: number; issue_prefix: string } | undefined;

    if (!counterRow) throw new Error(`Company not found: ${companyId}`);

    const issueNumber = counterRow.issue_counter;
    const identifier = `${counterRow.issue_prefix}-${issueNumber}`;

    // Build ancestors array if parent
    let ancestors: string[] = [];
    if (data.parentId) {
      const parent = db()
        .prepare("SELECT ancestors FROM issues WHERE id = ? AND company_id = ?")
        .get(data.parentId, companyId) as { ancestors: string } | undefined;
      if (parent) {
        const parentAncestors = parseJson(parent.ancestors) ?? [];
        ancestors = [...parentAncestors, data.parentId];
      }
    }

    // Set started_at if status is in_progress
    const status = data.status ?? "backlog";
    let startedAt: number | null = null;
    let completedAt: number | null = null;
    let cancelledAt: number | null = null;

    if (status === "in_progress") {
      if (!data.agentAssigneeId && !data.humanAssigneeId) {
        throw new Error("in_progress status requires an assignee");
      }
      startedAt = now;
    } else if (status === "done") {
      completedAt = now;
    } else if (status === "cancelled") {
      cancelledAt = now;
    }

    db()
      .prepare(
        `INSERT INTO issues (id, company_id, project_id, project_workspace_id, goal_id, parent_id, ancestors,
         title, description, status, priority, agent_assignee_id, human_assignee_id,
         creator_type, creator_id, issue_number, identifier, origin_kind, origin_id, origin_run_id,
         request_depth, billing_code, execution_policy, execution_workspace_preference,
         started_at, completed_at, cancelled_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.projectId ?? null,
        data.projectWorkspaceId ?? null,
        data.goalId ?? null,
        data.parentId ?? null,
        JSON.stringify(ancestors),
        data.title,
        data.description ?? null,
        status,
        data.priority ?? "medium",
        data.agentAssigneeId ?? null,
        data.humanAssigneeId ?? null,
        data.creatorType ?? null,
        data.creatorId ?? null,
        issueNumber,
        identifier,
        data.originKind ?? "manual",
        data.originId ?? null,
        data.originRunId ?? null,
        data.requestDepth ?? 0,
        data.billingCode ?? null,
        data.executionPolicy ?? null,
        data.executionWorkspacePreference ?? null,
        startedAt,
        completedAt,
        cancelledAt,
        now,
        now,
      );

    return this.getById(companyId, id);
  },

  update(companyId: string, id: string, data: Record<string, any>) {
    const now = nowEpoch();

    // Fetch current issue for status transition logic
    const current = db()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!current) return null;

    // Enforce: in_progress requires assignee
    if (data.status === "in_progress") {
      const assignee = data.agentAssigneeId ?? current.agent_assignee_id;
      const humanAssignee = data.humanAssigneeId ?? current.human_assignee_id;
      if (!assignee && !humanAssignee) {
        throw new Error("in_progress status requires an assignee");
      }
    }

    // Status transition timestamps
    if (data.status && data.status !== current.status) {
      if (data.status === "in_progress" && !current.started_at) {
        data.startedAt = now;
      }
      if (data.status === "done" && !current.completed_at) {
        data.completedAt = now;
      }
      if (data.status === "cancelled" && !current.cancelled_at) {
        data.cancelledAt = now;
      }
    }

    // Serialize JSON fields
    if ("ancestors" in data && Array.isArray(data.ancestors)) {
      data.ancestors = JSON.stringify(data.ancestors);
    }
    if ("assigneeRuntimeOverrides" in data && typeof data.assigneeRuntimeOverrides === "object") {
      data.assigneeRuntimeOverrides = JSON.stringify(data.assigneeRuntimeOverrides);
    }

    const { clause, params } = buildSetClause(data, [
      "title",
      "description",
      "status",
      "priority",
      "projectId",
      "projectWorkspaceId",
      "goalId",
      "parentId",
      "ancestors",
      "agentAssigneeId",
      "humanAssigneeId",
      "checkoutRunId",
      "executionRunId",
      "executionAgentKey",
      "executionLockAt",
      "billingCode",
      "assigneeRuntimeOverrides",
      "executionPolicy",
      "executionState",
      "executionWorkspaceId",
      "executionWorkspacePreference",
      "startedAt",
      "completedAt",
      "cancelledAt",
      "hiddenAt",
    ]);
    if (!clause) return this.getById(companyId, id);

    db()
      .prepare(`UPDATE issues SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
      .run(...params, now, id, companyId);

    return this.getById(companyId, id);
  },

  delete(companyId: string, id: string) {
    db().prepare("DELETE FROM issues WHERE id = ? AND company_id = ?").run(id, companyId);
  },

  checkout(companyId: string, id: string, agentId: string, runId: string) {
    const now = nowEpoch();

    // Use a transaction for atomicity
    const txn = db().transaction(() => {
      const issue = db()
        .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
        .get(id, companyId) as Record<string, any> | undefined;

      if (!issue) {
        return { success: false, reason: "Issue not found" };
      }

      // Verify status allows checkout
      if (issue.status !== "todo" && issue.status !== "backlog") {
        return {
          success: false,
          reason: `Issue status is "${issue.status}", must be "todo" or "backlog"`,
          currentStatus: issue.status,
          currentAgent: issue.agent_assignee_id,
          currentRun: issue.checkout_run_id,
        };
      }

      // Verify not locked by another run
      if (issue.checkout_run_id && issue.checkout_run_id !== runId) {
        return {
          success: false,
          reason: "Issue is locked by another run",
          currentAgent: issue.agent_assignee_id,
          currentRun: issue.checkout_run_id,
        };
      }

      db()
        .prepare(
          `UPDATE issues SET
           agent_assignee_id = ?,
           checkout_run_id = ?,
           execution_run_id = ?,
           status = 'in_progress',
           started_at = COALESCE(started_at, ?),
           updated_at = ?
           WHERE id = ? AND company_id = ?`,
        )
        .run(agentId, runId, runId, now, now, id, companyId);

      return { success: true };
    });

    const result = txn();
    if (!result.success) {
      return result;
    }

    return { success: true, issue: this.getById(companyId, id) };
  },

  release(companyId: string, id: string, runId: string) {
    const now = nowEpoch();

    const issue = db()
      .prepare("SELECT checkout_run_id FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as { checkout_run_id: string | null } | undefined;

    if (!issue) return null;
    if (issue.checkout_run_id !== runId) {
      throw new Error("Cannot release: run ID does not match checkout lock");
    }

    db()
      .prepare(
        `UPDATE issues SET
         status = 'todo',
         agent_assignee_id = NULL,
         checkout_run_id = NULL,
         execution_run_id = NULL,
         execution_lock_at = NULL,
         updated_at = ?
         WHERE id = ? AND company_id = ?`,
      )
      .run(now, id, companyId);

    return this.getById(companyId, id);
  },

  addLabel(companyId: string, issueId: string, labelId: string) {
    const id = randomUUID();
    // Check issue belongs to company
    const issue = db()
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) throw new Error("Issue not found");

    // Idempotent: ignore if already exists
    const existing = db()
      .prepare("SELECT id FROM issue_labels WHERE issue_id = ? AND label_id = ?")
      .get(issueId, labelId);
    if (existing) return;

    db()
      .prepare("INSERT INTO issue_labels (id, issue_id, label_id) VALUES (?, ?, ?)")
      .run(id, issueId, labelId);
  },

  removeLabel(companyId: string, issueId: string, labelId: string) {
    // Verify company scoping
    const issue = db()
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) throw new Error("Issue not found");

    db()
      .prepare("DELETE FROM issue_labels WHERE issue_id = ? AND label_id = ?")
      .run(issueId, labelId);
  },

  addRelation(companyId: string, sourceId: string, targetId: string, type: string) {
    // Validate both issues exist in company
    const source = db()
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(sourceId, companyId);
    const target = db()
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(targetId, companyId);
    if (!source || !target) throw new Error("Issue not found");

    // For "blocks" relations, check for cycles
    if (type === "blocks") {
      // Walk from targetId following "blocks" relations to see if we ever reach sourceId
      const visited = new Set<string>();
      const queue = [targetId];
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (current === sourceId) {
          throw new Error("Adding this blocks relation would create a cycle");
        }
        if (visited.has(current)) continue;
        visited.add(current);
        const blocked = db()
          .prepare(
            "SELECT target_issue_id FROM issue_relations WHERE source_issue_id = ? AND relation_type = 'blocks' AND company_id = ?",
          )
          .all(current, companyId) as { target_issue_id: string }[];
        for (const b of blocked) {
          queue.push(b.target_issue_id);
        }
      }
    }

    const id = randomUUID();
    const now = nowEpoch();

    // Idempotent: check for existing relation
    const existing = db()
      .prepare(
        "SELECT id FROM issue_relations WHERE source_issue_id = ? AND target_issue_id = ? AND relation_type = ?",
      )
      .get(sourceId, targetId, type);
    if (existing) return;

    db()
      .prepare(
        "INSERT INTO issue_relations (id, company_id, source_issue_id, target_issue_id, relation_type, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, companyId, sourceId, targetId, type, now);
  },
};
