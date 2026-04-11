/**
 * Query helpers for product schema tables.
 *
 * Provides typed, company-scoped query builders and index definitions
 * for common access patterns the copied Paperclip UI relies on:
 * company-scoped listings, issue filters, run lists, cost windows,
 * budget policy lookup, and activity feeds.
 */

import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray } from "../services/helpers.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PaginationParams {
  limit: number;
  offset: number;
}

export interface IssueFilterParams extends PaginationParams {
  companyId: string;
  status?: string;
  priority?: string;
  assigneeAgentId?: string;
  assigneeUserId?: string;
  projectId?: string;
  parentId?: string | null;
  labelId?: string;
  search?: string;
}

export interface RunListParams extends PaginationParams {
  companyId: string;
  agentId?: string;
  issueId?: string;
  status?: string;
}

export interface CostWindowParams {
  companyId: string;
  windowStart: number;
  windowEnd: number;
  agentId?: string;
  projectId?: string;
}

export interface ActivityFeedParams extends PaginationParams {
  companyId: string;
  entityType?: string;
  entityId?: string;
  actorType?: string;
  actorId?: string;
}

type SqliteBindValue = string | number | null;
type SqliteBinds = SqliteBindValue[];

// ---------------------------------------------------------------------------
// Index definitions — idempotent CREATE INDEX IF NOT EXISTS
// ---------------------------------------------------------------------------

const PRODUCT_INDEXES = [
  // Company-scoped entity lookups
  "CREATE INDEX IF NOT EXISTS idx_agents_company ON agents(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_issues_company ON issues(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_issues_company_status ON issues(company_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_issues_company_project ON issues(company_id, project_id)",
  "CREATE INDEX IF NOT EXISTS idx_issues_company_assignee_agent ON issues(company_id, assignee_agent_id)",
  "CREATE INDEX IF NOT EXISTS idx_issues_company_assignee_user ON issues(company_id, assignee_user_id)",
  "CREATE INDEX IF NOT EXISTS idx_issues_parent ON issues(parent_id)",
  "CREATE INDEX IF NOT EXISTS idx_projects_company ON projects(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_goals_company ON goals(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_comments_issue ON comments(issue_id)",
  "CREATE INDEX IF NOT EXISTS idx_comments_company ON comments(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_documents_issue ON documents(issue_id)",
  "CREATE INDEX IF NOT EXISTS idx_documents_company_issue_key ON documents(company_id, issue_id, key)",
  "CREATE INDEX IF NOT EXISTS idx_work_products_issue ON work_products(issue_id)",
  "CREATE INDEX IF NOT EXISTS idx_work_products_company ON work_products(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_labels_company ON labels(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_issue_labels_issue ON issue_labels(issue_id)",
  "CREATE INDEX IF NOT EXISTS idx_issue_labels_label ON issue_labels(label_id)",
  "CREATE INDEX IF NOT EXISTS idx_issue_relations_source ON issue_relations(source_issue_id)",
  "CREATE INDEX IF NOT EXISTS idx_issue_relations_target ON issue_relations(target_issue_id)",

  // Run lookups
  "CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_company ON heartbeat_runs(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_agent ON heartbeat_runs(agent_id)",
  "CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_company_status ON heartbeat_runs(company_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_heartbeat_run_events_run ON heartbeat_run_events(run_id)",
  "CREATE INDEX IF NOT EXISTS idx_run_projections_company ON run_projections(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_run_projections_agent ON run_projections(agent_id)",
  "CREATE INDEX IF NOT EXISTS idx_run_projections_issue ON run_projections(issue_id)",

  // Cost and budget lookups
  "CREATE INDEX IF NOT EXISTS idx_cost_events_company ON cost_events(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_cost_events_company_occurred ON cost_events(company_id, occurred_at)",
  "CREATE INDEX IF NOT EXISTS idx_cost_events_agent ON cost_events(agent_id)",
  "CREATE INDEX IF NOT EXISTS idx_cost_events_project ON cost_events(project_id)",
  "CREATE INDEX IF NOT EXISTS idx_finance_events_company ON finance_events(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_budget_policies_company ON budget_policies(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_budget_policies_scope ON budget_policies(company_id, scope_type, scope_id)",
  "CREATE INDEX IF NOT EXISTS idx_budget_incidents_company ON budget_incidents(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_budget_incidents_policy ON budget_incidents(policy_id)",

  // Activity feed
  "CREATE INDEX IF NOT EXISTS idx_activity_events_company ON activity_events(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_activity_events_company_entity ON activity_events(company_id, entity_type, entity_id)",
  "CREATE INDEX IF NOT EXISTS idx_activity_events_created ON activity_events(company_id, created_at)",

  // Routine lookups
  "CREATE INDEX IF NOT EXISTS idx_routines_company ON routines(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_routine_triggers_routine ON routine_triggers(routine_id)",
  "CREATE INDEX IF NOT EXISTS idx_routine_runs_routine ON routine_runs(routine_id)",
  "CREATE INDEX IF NOT EXISTS idx_routine_runs_company ON routine_runs(company_id)",

  // Approval lookups
  "CREATE INDEX IF NOT EXISTS idx_approvals_company ON approvals(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_approvals_company_status ON approvals(company_id, status)",
  "CREATE INDEX IF NOT EXISTS idx_approval_comments_approval ON approval_comments(approval_id)",

  // Access and membership
  "CREATE INDEX IF NOT EXISTS idx_company_memberships_company ON company_memberships(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_company_memberships_principal ON company_memberships(principal_id)",
  "CREATE INDEX IF NOT EXISTS idx_permission_grants_company ON permission_grants(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_permission_grants_principal ON permission_grants(principal_id)",
  "CREATE INDEX IF NOT EXISTS idx_invites_company ON invites(company_id)",

  // Inbox and read tracking
  "CREATE INDEX IF NOT EXISTS idx_issue_read_states_user ON issue_read_states(user_id)",
  "CREATE INDEX IF NOT EXISTS idx_inbox_archives_user ON inbox_archives(user_id)",
  "CREATE INDEX IF NOT EXISTS idx_inbox_dismissals_user ON inbox_dismissals(user_id, company_id)",

  // Secrets and skills
  "CREATE INDEX IF NOT EXISTS idx_company_secrets_company ON company_secrets(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_secret_versions_secret ON secret_versions(secret_id)",
  "CREATE INDEX IF NOT EXISTS idx_company_skills_company ON company_skills(company_id)",

  // Plugins
  "CREATE INDEX IF NOT EXISTS idx_plugin_jobs_plugin ON plugin_jobs(plugin_id)",
  "CREATE INDEX IF NOT EXISTS idx_plugin_job_runs_job ON plugin_job_runs(job_id)",

  // Execution workspaces
  "CREATE INDEX IF NOT EXISTS idx_execution_workspaces_company ON execution_workspaces(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_execution_workspaces_project ON execution_workspaces(project_id)",
  "CREATE INDEX IF NOT EXISTS idx_workspace_operations_workspace ON workspace_operations(execution_workspace_id)",

  // Feedback
  "CREATE INDEX IF NOT EXISTS idx_feedback_votes_company ON feedback_votes(company_id)",
  "CREATE INDEX IF NOT EXISTS idx_feedback_traces_company ON feedback_traces(company_id)",

  // Agent keys and config
  "CREATE INDEX IF NOT EXISTS idx_agent_api_keys_agent ON agent_api_keys(agent_id)",
  "CREATE INDEX IF NOT EXISTS idx_agent_config_revisions_agent ON agent_config_revisions(agent_id)",
  "CREATE INDEX IF NOT EXISTS idx_agent_task_sessions_agent ON agent_task_sessions(agent_id)",
  "CREATE INDEX IF NOT EXISTS idx_wakeup_requests_agent ON wakeup_requests(agent_id)",
  "CREATE INDEX IF NOT EXISTS idx_wakeup_requests_company ON wakeup_requests(company_id)",

  // Project workspaces
  "CREATE INDEX IF NOT EXISTS idx_project_workspaces_project ON project_workspaces(project_id)",
  "CREATE INDEX IF NOT EXISTS idx_project_goals_project ON project_goals(project_id)",
  "CREATE INDEX IF NOT EXISTS idx_project_goals_goal ON project_goals(goal_id)",

  // Attachments
  "CREATE INDEX IF NOT EXISTS idx_attachments_issue ON attachments(issue_id)",
] as const;

/**
 * Apply all product-table indexes. Safe to call multiple times (idempotent).
 */
export function ensureProductIndexes(): void {
  const db = getSqlite();
  for (const sql of PRODUCT_INDEXES) {
    db.exec(sql);
  }
}

/** Return the raw index definition list (for test assertions). */
export function productIndexDefinitions(): readonly string[] {
  return PRODUCT_INDEXES;
}

// ---------------------------------------------------------------------------
// Company-scoped query helpers
// ---------------------------------------------------------------------------

function db() {
  return getSqlite();
}

/** List entities from a table scoped to a company. */
export function listByCompany(
  table: string,
  companyId: string,
  pagination: PaginationParams,
  orderBy = "created_at DESC",
): Record<string, unknown>[] {
  const rows = db()
    .prepare(`SELECT * FROM ${table} WHERE company_id = ? ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
    .all(companyId, pagination.limit, pagination.offset) as Record<string, unknown>[];
  return toCamelArray(rows);
}

/** Count entities from a table scoped to a company. */
export function countByCompany(table: string, companyId: string): number {
  const row = db()
    .prepare(`SELECT COUNT(*) as cnt FROM ${table} WHERE company_id = ?`)
    .get(companyId) as { cnt: number };
  return row.cnt;
}

/** Get a single entity by id scoped to a company. */
export function getByIdAndCompany(
  table: string,
  id: string,
  companyId: string,
): Record<string, unknown> | null {
  const row = db()
    .prepare(`SELECT * FROM ${table} WHERE id = ? AND company_id = ?`)
    .get(id, companyId) as Record<string, unknown> | null;
  return row ? toCamel(row) : null;
}

// ---------------------------------------------------------------------------
// Issue filter helpers
// ---------------------------------------------------------------------------

export function filterIssues(params: IssueFilterParams): Record<string, unknown>[] {
  const conditions = ["i.company_id = ?"];
  const binds: SqliteBinds = [params.companyId];

  if (params.status) {
    conditions.push("i.status = ?");
    binds.push(params.status);
  }
  if (params.priority) {
    conditions.push("i.priority = ?");
    binds.push(params.priority);
  }
  if (params.assigneeAgentId) {
    conditions.push("i.assignee_agent_id = ?");
    binds.push(params.assigneeAgentId);
  }
  if (params.assigneeUserId) {
    conditions.push("i.assignee_user_id = ?");
    binds.push(params.assigneeUserId);
  }
  if (params.projectId) {
    conditions.push("i.project_id = ?");
    binds.push(params.projectId);
  }
  if (params.parentId !== undefined) {
    if (params.parentId === null) {
      conditions.push("i.parent_id IS NULL");
    } else {
      conditions.push("i.parent_id = ?");
      binds.push(params.parentId);
    }
  }
  if (params.labelId) {
    conditions.push("EXISTS (SELECT 1 FROM issue_labels il WHERE il.issue_id = i.id AND il.label_id = ?)");
    binds.push(params.labelId);
  }
  if (params.search) {
    conditions.push("(i.title LIKE ? OR i.identifier LIKE ?)");
    const term = `%${params.search}%`;
    binds.push(term, term);
  }

  binds.push(params.limit, params.offset);

  const sql = `SELECT i.* FROM issues i WHERE ${conditions.join(" AND ")} ORDER BY i.created_at DESC LIMIT ? OFFSET ?`;
  const rows = db().prepare(sql).all(...binds) as Record<string, unknown>[];
  return toCamelArray(rows);
}

// ---------------------------------------------------------------------------
// Run list helpers
// ---------------------------------------------------------------------------

export function listRuns(params: RunListParams): Record<string, unknown>[] {
  const conditions = ["company_id = ?"];
  const binds: SqliteBinds = [params.companyId];

  if (params.agentId) {
    conditions.push("agent_id = ?");
    binds.push(params.agentId);
  }
  if (params.issueId) {
    conditions.push("issue_id = ?");
    binds.push(params.issueId);
  }
  if (params.status) {
    conditions.push("status = ?");
    binds.push(params.status);
  }

  binds.push(params.limit, params.offset);

  const sql = `SELECT * FROM heartbeat_runs WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  const rows = db().prepare(sql).all(...binds) as Record<string, unknown>[];
  return toCamelArray(rows);
}

// ---------------------------------------------------------------------------
// Cost window helpers
// ---------------------------------------------------------------------------

export function aggregateCostWindow(params: CostWindowParams): {
  totalCents: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  eventCount: number;
} {
  const conditions = ["company_id = ?", "occurred_at >= ?", "occurred_at < ?"];
  const binds: SqliteBinds = [params.companyId, params.windowStart, params.windowEnd];

  if (params.agentId) {
    conditions.push("agent_id = ?");
    binds.push(params.agentId);
  }
  if (params.projectId) {
    conditions.push("project_id = ?");
    binds.push(params.projectId);
  }

  const sql = `SELECT
    COALESCE(SUM(cost_cents), 0) as total_cents,
    COALESCE(SUM(input_tokens), 0) as total_input_tokens,
    COALESCE(SUM(output_tokens), 0) as total_output_tokens,
    COUNT(*) as event_count
  FROM cost_events WHERE ${conditions.join(" AND ")}`;

  const row = db().prepare(sql).get(...binds) as Record<string, number>;
  return {
    totalCents: row.total_cents,
    totalInputTokens: row.total_input_tokens,
    totalOutputTokens: row.total_output_tokens,
    eventCount: row.event_count,
  };
}

// ---------------------------------------------------------------------------
// Budget policy lookup
// ---------------------------------------------------------------------------

export function lookupBudgetPolicies(
  companyId: string,
  scopeType?: string,
  scopeId?: string,
): Record<string, unknown>[] {
  const conditions = ["company_id = ?", "is_active = 1"];
  const binds: SqliteBinds = [companyId];

  if (scopeType) {
    conditions.push("scope_type = ?");
    binds.push(scopeType);
  }
  if (scopeId) {
    conditions.push("scope_id = ?");
    binds.push(scopeId);
  }

  const sql = `SELECT * FROM budget_policies WHERE ${conditions.join(" AND ")} ORDER BY created_at ASC`;
  const rows = db().prepare(sql).all(...binds) as Record<string, unknown>[];
  return toCamelArray(rows);
}

// ---------------------------------------------------------------------------
// Activity feed helpers
// ---------------------------------------------------------------------------

export function listActivityFeed(params: ActivityFeedParams): Record<string, unknown>[] {
  const conditions = ["company_id = ?"];
  const binds: SqliteBinds = [params.companyId];

  if (params.entityType) {
    conditions.push("entity_type = ?");
    binds.push(params.entityType);
  }
  if (params.entityId) {
    conditions.push("entity_id = ?");
    binds.push(params.entityId);
  }
  if (params.actorType) {
    conditions.push("actor_type = ?");
    binds.push(params.actorType);
  }
  if (params.actorId) {
    conditions.push("actor_id = ?");
    binds.push(params.actorId);
  }

  binds.push(params.limit, params.offset);

  const sql = `SELECT * FROM activity_events WHERE ${conditions.join(" AND ")} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  const rows = db().prepare(sql).all(...binds) as Record<string, unknown>[];
  return toCamelArray(rows);
}
