/**
 * Database migration.
 *
 * Creates all tables via raw SQL. Idempotent — safe to call on startup.
 */

import type { AppDatabase as Database } from "./client.js";

const REQUIRED_BASE_TABLES = [
  "instance_settings",
  "companies",
  "users",
  "agents",
  "issues",
  "comments",
  "company_secrets",
  "secret_versions",
  "heartbeat_runs",
  "activity_events",
] as const;

/** Push all tables to the database. Idempotent — safe to call on startup. */
export async function migrateDatabase(db: Database) {
  const tables = getCreateTableStatements();
  for (const stmt of tables) {
    db.exec(stmt);
  }
  ensureAuthAccessSchema(db);
  ensureHeartbeatProjectionSchema(db);
  ensureWorkspaceSchema(db);
  ensureFeedbackSchema(db);
  ensureInboxSchema(db);
  ensurePaperclipCompatibilitySchema(db);
}

export function databaseSchemaCompatibility(db: Database, additionalTables: readonly string[] = []) {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as { name: string }[];
  const present = new Set(rows.map((row) => row.name));
  const missing = [...REQUIRED_BASE_TABLES, ...additionalTables].filter((table) => !present.has(table));
  return {
    compatible: missing.length === 0,
    missingTables: missing,
  };
}

export function assertDatabaseSchemaCompatibility(db: Database) {
  const result = databaseSchemaCompatibility(db);
  if (!result.compatible) {
    throw new Error(
      `Database schema is missing required tables: ${result.missingTables.join(", ")}. Run with MIGRATIONS_AUTO_APPLY=true or apply migrations before startup.`,
    );
  }
}

function columns(db: Database, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

function addColumnIfMissing(db: Database, table: string, column: string, definition: string) {
  const tableColumns = columns(db, table);
  if (tableColumns.has(column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function ensureAuthAccessSchema(db: Database) {
  addColumnIfMissing(db, "agent_api_keys", "scopes", "TEXT");

  addColumnIfMissing(db, "company_memberships", "principal_type", "TEXT");
  addColumnIfMissing(db, "company_memberships", "principal_id", "TEXT");
  addColumnIfMissing(db, "company_memberships", "status", "TEXT DEFAULT 'active'");
  addColumnIfMissing(db, "company_memberships", "membership_role", "TEXT");
  addColumnIfMissing(db, "company_memberships", "updated_at", "INTEGER");

  addColumnIfMissing(db, "permission_grants", "granted_by_user_id", "TEXT");
  addColumnIfMissing(db, "permission_grants", "updated_at", "INTEGER");

  addColumnIfMissing(db, "join_requests", "invite_id", "TEXT");
  addColumnIfMissing(db, "join_requests", "request_type", "TEXT");
  addColumnIfMissing(db, "join_requests", "request_ip", "TEXT");
  addColumnIfMissing(db, "join_requests", "request_email_snapshot", "TEXT");
  addColumnIfMissing(db, "join_requests", "adapter_type", "TEXT");
  addColumnIfMissing(db, "join_requests", "capabilities", "TEXT");
  addColumnIfMissing(db, "join_requests", "agent_defaults_payload", "TEXT");
  addColumnIfMissing(db, "join_requests", "claim_secret_consumed_at", "INTEGER");
  addColumnIfMissing(db, "join_requests", "created_agent_id", "TEXT");
  addColumnIfMissing(db, "join_requests", "approved_by_user_id", "TEXT");
  addColumnIfMissing(db, "join_requests", "approved_at", "INTEGER");
  addColumnIfMissing(db, "join_requests", "rejected_by_user_id", "TEXT");
  addColumnIfMissing(db, "join_requests", "rejected_at", "INTEGER");
  addColumnIfMissing(db, "join_requests", "updated_at", "INTEGER");

  addColumnIfMissing(db, "cli_auth_challenges", "command", "TEXT");
  addColumnIfMissing(db, "cli_auth_challenges", "client_name", "TEXT");
  addColumnIfMissing(db, "cli_auth_challenges", "requested_access", "TEXT DEFAULT 'board'");
  addColumnIfMissing(db, "cli_auth_challenges", "requested_company_id", "TEXT");
  addColumnIfMissing(db, "cli_auth_challenges", "approved_at", "INTEGER");
  addColumnIfMissing(db, "cli_auth_challenges", "cancelled_at", "INTEGER");
  addColumnIfMissing(db, "cli_auth_challenges", "updated_at", "INTEGER");

  // Plugin jobs schema drift.
  addColumnIfMissing(db, "plugin_jobs", "next_run_at", "INTEGER");

  // Wakeup queue schema drift between early and later phases.
  addColumnIfMissing(db, "wakeup_requests", "coalesced_count", "INTEGER DEFAULT 0");
  addColumnIfMissing(db, "wakeup_requests", "requested_at", "INTEGER");
  addColumnIfMissing(db, "wakeup_requests", "claimed_at", "INTEGER");
  addColumnIfMissing(db, "wakeup_requests", "finished_at", "INTEGER");
  addColumnIfMissing(db, "wakeup_requests", "run_id", "TEXT");
  addColumnIfMissing(db, "wakeup_requests", "error", "TEXT");

  db.exec(
    `CREATE TABLE IF NOT EXISTS board_claim_challenges (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      code_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'available',
      claimed_by_user_id TEXT REFERENCES users(id),
      created_at INTEGER DEFAULT (unixepoch()),
      expires_at INTEGER NOT NULL,
      claimed_at INTEGER
    )`,
  );

  // Backfill principal/auth metadata from legacy columns.
  db.exec(
    "UPDATE company_memberships SET principal_type = COALESCE(principal_type, 'user'), principal_id = COALESCE(principal_id, user_id), status = COALESCE(status, 'active'), membership_role = COALESCE(membership_role, role), updated_at = COALESCE(updated_at, created_at, unixepoch())",
  );
  db.exec(
    "UPDATE permission_grants SET updated_at = COALESCE(updated_at, created_at, unixepoch())",
  );
  db.exec(
    "UPDATE join_requests SET request_type = COALESCE(request_type, CASE WHEN user_id IS NULL THEN 'agent' ELSE 'human' END), request_ip = COALESCE(request_ip, 'unknown'), updated_at = COALESCE(updated_at, created_at, unixepoch())",
  );
  db.exec(
    "UPDATE cli_auth_challenges SET updated_at = COALESCE(updated_at, created_at, unixepoch())",
  );
  db.exec(
    "UPDATE wakeup_requests SET requested_at = COALESCE(requested_at, created_at, unixepoch()), claimed_at = COALESCE(claimed_at, CASE WHEN status = 'claimed' THEN updated_at ELSE NULL END), run_id = COALESCE(run_id, claimed_by_run_id), coalesced_count = COALESCE(coalesced_count, 0)",
  );

  db.exec("CREATE INDEX IF NOT EXISTS idx_company_memberships_principal ON company_memberships(principal_type, principal_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_permission_grants_principal ON permission_grants(company_id, principal_type, principal_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_join_requests_status ON join_requests(company_id, status)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_board_claim_token ON board_claim_challenges(token_hash)");
}

function ensureHeartbeatProjectionSchema(db: Database) {
  // Heartbeat projections evolved after the initial compatibility schema.
  addColumnIfMissing(db, "heartbeat_runs", "invocation_source", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "exit_code", "INTEGER");
  addColumnIfMissing(db, "heartbeat_runs", "signal", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "usage_json", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "result_json", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "session_id_before", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "session_id_after", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "log_store", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "log_ref", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "log_bytes", "INTEGER");
  addColumnIfMissing(db, "heartbeat_runs", "log_sha256", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "log_compressed", "INTEGER DEFAULT 0");
  addColumnIfMissing(db, "heartbeat_runs", "stdout_excerpt", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "stderr_excerpt", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "error_code", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "external_run_id", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "process_pid", "INTEGER");
  addColumnIfMissing(db, "heartbeat_runs", "process_started_at", "INTEGER");
  addColumnIfMissing(db, "heartbeat_runs", "retry_of_run_id", "TEXT");
  addColumnIfMissing(db, "heartbeat_runs", "process_loss_retry_count", "INTEGER DEFAULT 0");
  addColumnIfMissing(db, "heartbeat_runs", "context_snapshot", "TEXT");

  db.exec(`
    CREATE TABLE IF NOT EXISTS heartbeat_run_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL REFERENCES heartbeat_runs(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      stream TEXT,
      level TEXT,
      color TEXT,
      message TEXT,
      payload TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_heartbeat_run_events_run ON heartbeat_run_events(run_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_heartbeat_run_events_run_seq ON heartbeat_run_events(run_id, seq)");

  db.exec("UPDATE heartbeat_runs SET invocation_source = COALESCE(invocation_source, source, 'on_demand')");
  db.exec(
    "UPDATE heartbeat_runs SET session_id_after = COALESCE(session_id_after, session_id), log_store = COALESCE(log_store, 'inline'), log_ref = COALESCE(log_ref, id)",
  );
}

function ensureWorkspaceSchema(db: Database) {
  addColumnIfMissing(db, "projects", "execution_workspace_policy", "TEXT");
  addColumnIfMissing(db, "projects", "primary_workspace_id", "TEXT");

  addColumnIfMissing(db, "project_workspaces", "name", "TEXT");
  addColumnIfMissing(db, "project_workspaces", "cwd", "TEXT");
  addColumnIfMissing(db, "project_workspaces", "repo_ref", "TEXT");
  addColumnIfMissing(db, "project_workspaces", "remote_provider", "TEXT");
  addColumnIfMissing(db, "project_workspaces", "remote_workspace_ref", "TEXT");
  addColumnIfMissing(db, "project_workspaces", "shared_workspace_key", "TEXT");
  addColumnIfMissing(db, "project_workspaces", "metadata", "TEXT DEFAULT '{}'");

  addColumnIfMissing(db, "runtime_services", "project_id", "TEXT");
  addColumnIfMissing(db, "runtime_services", "scope_type", "TEXT");
  addColumnIfMissing(db, "runtime_services", "scope_id", "TEXT");
  addColumnIfMissing(db, "runtime_services", "service_name", "TEXT");
  addColumnIfMissing(db, "runtime_services", "lifecycle", "TEXT DEFAULT 'ephemeral'");
  addColumnIfMissing(db, "runtime_services", "reuse_key", "TEXT");
  addColumnIfMissing(db, "runtime_services", "cwd", "TEXT");
  addColumnIfMissing(db, "runtime_services", "provider", "TEXT DEFAULT 'local_process'");
  addColumnIfMissing(db, "runtime_services", "provider_ref", "TEXT");
  addColumnIfMissing(db, "runtime_services", "owner_agent_id", "TEXT");
  addColumnIfMissing(db, "runtime_services", "started_by_run_id", "TEXT");
  addColumnIfMissing(db, "runtime_services", "last_used_at", "INTEGER");
  addColumnIfMissing(db, "runtime_services", "stop_policy", "TEXT");

  addColumnIfMissing(db, "issues", "execution_workspace_settings", "TEXT");

  addColumnIfMissing(db, "work_products", "project_id", "TEXT");
  addColumnIfMissing(db, "work_products", "execution_workspace_id", "TEXT");
  addColumnIfMissing(db, "work_products", "runtime_service_id", "TEXT");
  addColumnIfMissing(db, "work_products", "health_status", "TEXT");
  addColumnIfMissing(db, "work_products", "created_by_run_id", "TEXT");

  addColumnIfMissing(db, "execution_workspaces", "project_id", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "source_issue_id", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "mode", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "strategy_type", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "name", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "cwd", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "repo_url", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "base_ref", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "branch_name", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "provider_type", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "provider_ref", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "derived_from_execution_workspace_id", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "last_used_at", "INTEGER");
  addColumnIfMissing(db, "execution_workspaces", "opened_at", "INTEGER");
  addColumnIfMissing(db, "execution_workspaces", "closed_at", "INTEGER");
  addColumnIfMissing(db, "execution_workspaces", "cleanup_eligible_at", "INTEGER");
  addColumnIfMissing(db, "execution_workspaces", "cleanup_reason", "TEXT");
  addColumnIfMissing(db, "execution_workspaces", "metadata", "TEXT DEFAULT '{}'");

  addColumnIfMissing(db, "workspace_operations", "execution_workspace_id", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "heartbeat_run_id", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "phase", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "command", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "cwd", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "exit_code", "INTEGER");
  addColumnIfMissing(db, "workspace_operations", "log_store", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "log_ref", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "log_bytes", "INTEGER");
  addColumnIfMissing(db, "workspace_operations", "log_sha256", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "log_compressed", "INTEGER DEFAULT 0");
  addColumnIfMissing(db, "workspace_operations", "stdout_excerpt", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "stderr_excerpt", "TEXT");
  addColumnIfMissing(db, "workspace_operations", "metadata", "TEXT DEFAULT '{}'");
  addColumnIfMissing(db, "workspace_operations", "updated_at", "INTEGER");

  db.exec(
    "UPDATE projects SET execution_workspace_policy = COALESCE(execution_workspace_policy, workspace_policy)",
  );
  db.exec(
    "UPDATE project_workspaces SET cwd = COALESCE(cwd, local_cwd), metadata = COALESCE(metadata, provider_meta), shared_workspace_key = COALESCE(shared_workspace_key, shared_key)",
  );
  db.exec(
    "UPDATE runtime_services SET service_name = COALESCE(service_name, name), project_id = COALESCE(project_id, (SELECT project_id FROM project_workspaces WHERE project_workspaces.id = runtime_services.project_workspace_id)), scope_type = COALESCE(scope_type, CASE WHEN execution_workspace_id IS NOT NULL THEN 'execution_workspace' WHEN project_workspace_id IS NOT NULL THEN 'project_workspace' ELSE 'run' END), scope_id = COALESCE(scope_id, execution_workspace_id, project_workspace_id, run_id), lifecycle = COALESCE(lifecycle, 'ephemeral'), provider = COALESCE(provider, 'local_process'), owner_agent_id = COALESCE(owner_agent_id, agent_id), started_by_run_id = COALESCE(started_by_run_id, run_id), last_used_at = COALESCE(last_used_at, started_at, created_at, unixepoch()), stop_policy = COALESCE(stop_policy, '{}')",
  );
  db.exec(
    "UPDATE work_products SET health_status = COALESCE(health_status, health), created_by_run_id = COALESCE(created_by_run_id, creator_run_id)",
  );
  db.exec(
    "UPDATE execution_workspaces SET source_issue_id = COALESCE(source_issue_id, issue_id), name = COALESCE(name, issue_id, id), mode = COALESCE(mode, 'isolated_workspace'), strategy_type = COALESCE(strategy_type, CASE WHEN provider = 'git_worktree' THEN 'git_worktree' ELSE 'project_primary' END), cwd = COALESCE(cwd, local_path), branch_name = COALESCE(branch_name, branch), provider_type = COALESCE(provider_type, provider, 'local_fs'), last_used_at = COALESCE(last_used_at, updated_at, created_at, unixepoch()), opened_at = COALESCE(opened_at, created_at, unixepoch()), metadata = COALESCE(metadata, '{}')",
  );
  db.exec(
    "UPDATE workspace_operations SET execution_workspace_id = COALESCE(execution_workspace_id, workspace_id), phase = COALESCE(phase, operation), log_store = COALESCE(log_store, 'inline'), log_ref = COALESCE(log_ref, id), log_compressed = COALESCE(log_compressed, 0), metadata = COALESCE(metadata, '{}'), updated_at = COALESCE(updated_at, created_at, unixepoch())",
  );

  db.exec("CREATE INDEX IF NOT EXISTS idx_runtime_services_execution_workspace ON runtime_services(execution_workspace_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_runtime_services_project_workspace ON runtime_services(project_workspace_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_execution_workspaces_project_workspace ON execution_workspaces(project_workspace_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_execution_workspaces_issue ON execution_workspaces(source_issue_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_workspace_operations_execution_workspace ON workspace_operations(execution_workspace_id)");
}

function ensureFeedbackSchema(db: Database) {
  // Feedback vote shape evolved from comment-only votes to generic target votes with sharing metadata.
  addColumnIfMissing(db, "feedback_votes", "target_type", "TEXT");
  addColumnIfMissing(db, "feedback_votes", "target_id", "TEXT");
  addColumnIfMissing(db, "feedback_votes", "author_user_id", "TEXT");
  addColumnIfMissing(db, "feedback_votes", "shared_with_labs", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "feedback_votes", "shared_at", "INTEGER");
  addColumnIfMissing(db, "feedback_votes", "consent_version", "TEXT");
  addColumnIfMissing(db, "feedback_votes", "redaction_summary", "TEXT");
  addColumnIfMissing(db, "feedback_votes", "updated_at", "INTEGER");

  db.exec(
    "UPDATE feedback_votes SET target_type = COALESCE(target_type, 'issue_comment'), target_id = COALESCE(target_id, comment_id), author_user_id = COALESCE(author_user_id, user_id), updated_at = COALESCE(updated_at, created_at, unixepoch())",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_feedback_votes_company ON feedback_votes(company_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_feedback_votes_issue_target ON feedback_votes(issue_id, target_type, target_id)");
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_feedback_votes_issue_target_author ON feedback_votes(issue_id, target_type, target_id, author_user_id)",
  );

  // Feedback traces now track redacted bundles and export lifecycle metadata.
  addColumnIfMissing(db, "feedback_traces", "feedback_vote_id", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "project_id", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "issue_identifier", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "issue_title", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "author_user_id", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "target_type", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "target_id", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "vote", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "status", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "destination", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "export_id", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "consent_version", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "schema_version", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "bundle_version", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "payload_version", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "payload_digest", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "payload_snapshot", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "target_summary", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "redaction_summary", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "attempt_count", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "feedback_traces", "last_attempted_at", "INTEGER");
  addColumnIfMissing(db, "feedback_traces", "exported_at", "INTEGER");
  addColumnIfMissing(db, "feedback_traces", "failure_reason", "TEXT");
  addColumnIfMissing(db, "feedback_traces", "updated_at", "INTEGER");

  db.exec(
    "UPDATE feedback_traces SET issue_identifier = COALESCE(issue_identifier, (SELECT identifier FROM issues WHERE issues.id = feedback_traces.issue_id)), issue_title = COALESCE(issue_title, (SELECT title FROM issues WHERE issues.id = feedback_traces.issue_id), 'Issue'), project_id = COALESCE(project_id, (SELECT project_id FROM issues WHERE issues.id = feedback_traces.issue_id))",
  );
  db.exec(
    "UPDATE feedback_traces SET author_user_id = COALESCE(author_user_id, json_extract(data, '$.authorUserId'), '__local_board__'), target_type = COALESCE(target_type, json_extract(data, '$.targetType'), 'issue_comment'), target_id = COALESCE(target_id, json_extract(data, '$.targetId'), json_extract(data, '$.commentId'), ''), vote = COALESCE(vote, json_extract(data, '$.vote'), 'up'), status = COALESCE(status, CASE WHEN redacted = 1 THEN 'local_only' ELSE 'pending' END)",
  );
  db.exec(
    "UPDATE feedback_traces SET schema_version = COALESCE(schema_version, json_extract(data, '$.schemaVersion'), 'feedback-trace-v1'), bundle_version = COALESCE(bundle_version, json_extract(data, '$.bundleVersion'), '1'), payload_version = COALESCE(payload_version, json_extract(data, '$.payloadVersion'), '1'), attempt_count = COALESCE(attempt_count, 0), updated_at = COALESCE(updated_at, created_at, unixepoch())",
  );
  db.exec(
    "UPDATE feedback_traces SET target_summary = COALESCE(target_summary, json_object('label', COALESCE(json_extract(data, '$.targetSummary.label'), 'Feedback target'), 'excerpt', json_extract(data, '$.targetSummary.excerpt'), 'authorAgentId', json_extract(data, '$.targetSummary.authorAgentId'), 'authorUserId', json_extract(data, '$.targetSummary.authorUserId'), 'createdAt', json_extract(data, '$.targetSummary.createdAt'), 'documentKey', json_extract(data, '$.targetSummary.documentKey'), 'documentTitle', json_extract(data, '$.targetSummary.documentTitle'), 'revisionNumber', json_extract(data, '$.targetSummary.revisionNumber')))",
  );
  db.exec("CREATE INDEX IF NOT EXISTS idx_feedback_traces_company ON feedback_traces(company_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_feedback_traces_vote ON feedback_traces(feedback_vote_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_feedback_traces_status ON feedback_traces(status)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_feedback_exports_status ON feedback_exports(company_id, status)");
}

function ensureInboxSchema(db: Database) {
  db.exec("CREATE INDEX IF NOT EXISTS idx_inbox_dismissals_company_user ON inbox_dismissals(company_id, user_id, dismissed_at DESC)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_issue_read_states_user_issue ON issue_read_states(user_id, issue_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_inbox_archives_user_issue ON inbox_archives(user_id, issue_id)");
}

// SQLite can store a view with unresolved columns. A later table rename then
// fails even when the renamed table has nothing to do with the broken view.
function ensureReadableView(db: Database, name: "issue_comments" | "plugin_config", query: string) {
  const existing = db.prepare("SELECT type FROM sqlite_master WHERE name = ?").get(name);
  if (existing) {
    // Some installations still have the original table or a working view.
    if (existing.type !== "view") return;
    try {
      db.prepare(`SELECT * FROM ${name} LIMIT 0`).all();
      return;
    } catch (error) {
      if (!(error instanceof Error && /no such column/i.test(error.message))) throw error;
    }
  }
  db.transaction(() => {
    if (existing) db.exec(`DROP VIEW ${name}`);
    db.exec(`CREATE VIEW ${name} AS ${query}`);
    db.prepare(`SELECT * FROM ${name} LIMIT 0`).all();
  })();
}

function ensurePaperclipCompatibilitySchema(db: Database) {
  // Legacy BetterAuth and auth-adjacent tables that exist in the original Paperclip DB package.
  db.exec(`
    CREATE TABLE IF NOT EXISTS "account" (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      access_token TEXT,
      refresh_token TEXT,
      id_token TEXT,
      access_token_expires_at INTEGER,
      refresh_token_expires_at INTEGER,
      scope TEXT,
      password TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_account_user ON \"account\"(user_id)");

  db.exec(`
    CREATE TABLE IF NOT EXISTS "verification" (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      value TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_verification_identifier ON \"verification\"(identifier)");

  // Runtime and plugin tables restored from Paperclip's DB contract.
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_runtime_state (
      agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL REFERENCES companies(id),
      adapter_type TEXT NOT NULL,
      session_id TEXT,
      state_json TEXT NOT NULL DEFAULT '{}',
      last_run_id TEXT,
      last_run_status TEXT,
      total_input_tokens INTEGER NOT NULL DEFAULT 0,
      total_output_tokens INTEGER NOT NULL DEFAULT 0,
      total_cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      total_cost_cents INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_agent_runtime_state_company_agent ON agent_runtime_state(company_id, agent_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_agent_runtime_state_company_updated ON agent_runtime_state(company_id, updated_at)");

  db.exec(`
    CREATE TABLE IF NOT EXISTS company_logos (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(company_id),
      UNIQUE(asset_id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS issue_approvals (
      company_id TEXT NOT NULL REFERENCES companies(id),
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
      linked_by_agent_id TEXT,
      linked_by_user_id TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY (issue_id, approval_id)
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_issue_approvals_issue ON issue_approvals(issue_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_issue_approvals_approval ON issue_approvals(approval_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_issue_approvals_company ON issue_approvals(company_id)");

  db.exec(`
    CREATE TABLE IF NOT EXISTS issue_documents (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id),
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(company_id, issue_id, key),
      UNIQUE(document_id)
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_issue_documents_company_issue_updated ON issue_documents(company_id, issue_id, updated_at)");

  db.exec(`
    CREATE TABLE IF NOT EXISTS plugin_logs (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
      level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL,
      meta TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_plugin_logs_plugin_time ON plugin_logs(plugin_id, created_at)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_plugin_logs_level ON plugin_logs(level)");

  db.exec(`
    CREATE TABLE IF NOT EXISTS plugin_company_settings (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1,
      settings_json TEXT NOT NULL DEFAULT '{}',
      last_error TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(company_id, plugin_id)
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_plugin_company_settings_company ON plugin_company_settings(company_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_plugin_company_settings_plugin ON plugin_company_settings(plugin_id)");

  addColumnIfMissing(db, "approvals", "requested_by_agent_id", "TEXT");
  addColumnIfMissing(db, "approvals", "requested_by_user_id", "TEXT");
  db.exec(
    "UPDATE approvals SET requested_by_agent_id = COALESCE(requested_by_agent_id, CASE WHEN requester_type = 'agent' THEN requester_id END), requested_by_user_id = COALESCE(requested_by_user_id, CASE WHEN requester_type = 'user' THEN requester_id END)",
  );

  // Backfill compatibility tables from Smithers-native rows.
  db.exec(
    "INSERT OR IGNORE INTO issue_approvals (company_id, issue_id, approval_id, linked_by_agent_id, linked_by_user_id, created_at) SELECT company_id, linked_issue_id, id, requested_by_agent_id, requested_by_user_id, COALESCE(created_at, unixepoch()) FROM approvals WHERE linked_issue_id IS NOT NULL",
  );
  db.exec(
    "INSERT OR IGNORE INTO issue_documents (id, company_id, issue_id, document_id, key, created_at, updated_at) SELECT id, company_id, issue_id, id, key, COALESCE(created_at, unixepoch()), COALESCE(updated_at, created_at, unixepoch()) FROM documents",
  );
  db.exec(
    "INSERT OR IGNORE INTO company_logos (id, company_id, asset_id, created_at, updated_at) SELECT 'logo:' || id, id, logo_asset_id, COALESCE(created_at, unixepoch()), COALESCE(updated_at, created_at, unixepoch()) FROM companies WHERE logo_asset_id IS NOT NULL",
  );
  db.exec(
    "INSERT OR IGNORE INTO agent_runtime_state (agent_id, company_id, adapter_type, session_id, state_json, last_run_id, last_run_status, total_input_tokens, total_output_tokens, total_cached_input_tokens, total_cost_cents, last_error, created_at, updated_at) SELECT id, company_id, COALESCE(runtime_type, 'unknown'), NULL, COALESCE(runtime_config, '{}'), NULL, NULL, 0, 0, 0, 0, NULL, COALESCE(created_at, unixepoch()), COALESCE(updated_at, created_at, unixepoch()) FROM agents",
  );

  // Compatibility aliases for original Paperclip table names that were renamed in Smithers.
  db.exec(`
    CREATE VIEW IF NOT EXISTS "user" AS
    SELECT
      id,
      name,
      email,
      0 AS email_verified,
      NULL AS image,
      created_at,
      updated_at
    FROM users
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS "session" AS
    SELECT
      id,
      expires_at,
      token,
      created_at,
      created_at AS updated_at,
      NULL AS ip_address,
      NULL AS user_agent,
      user_id
    FROM sessions
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS activity_log AS
    SELECT
      id,
      company_id,
      actor_type,
      actor_id,
      action,
      entity_type,
      entity_id,
      agent_id,
      details,
      created_at
    FROM activity_events
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS agent_wakeup_requests AS
    SELECT
      id,
      company_id,
      agent_id,
      source,
      trigger_detail,
      reason,
      payload,
      status,
      coalesced_count,
      requested_by_type AS requested_by_actor_type,
      requested_by_id AS requested_by_actor_id,
      idempotency_key,
      run_id,
      requested_at,
      claimed_at,
      finished_at,
      error,
      created_at,
      updated_at
    FROM wakeup_requests
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS company_secret_versions AS
    SELECT
      id,
      secret_id,
      version,
      json_object('encrypted_value', encrypted_value, 'fingerprint', fingerprint) AS material,
      fingerprint AS value_sha256,
      NULL AS created_by_agent_id,
      NULL AS created_by_user_id,
      created_at,
      NULL AS revoked_at
    FROM secret_versions
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS instance_user_roles AS
    SELECT
      id,
      user_id,
      role,
      created_at,
      updated_at
    FROM instance_user_role_grants
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS issue_attachments AS
    SELECT
      id,
      company_id,
      issue_id,
      asset_id,
      comment_id AS issue_comment_id,
      created_at,
      created_at AS updated_at
    FROM attachments
  `);

  const commentAuthors = columns(db, "comments").has("author_type")
    ? `CASE WHEN author_type = 'agent' THEN author_id END AS author_agent_id,
       CASE WHEN author_type != 'agent' THEN author_id END AS author_user_id`
    : "author_agent_id, author_user_id";
  ensureReadableView(db, "issue_comments", `
    SELECT id, company_id, issue_id, ${commentAuthors}, body, created_at, updated_at
    FROM comments
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS issue_execution_decisions AS
    SELECT
      id,
      company_id,
      issue_id,
      CAST(stage_index AS TEXT) AS stage_id,
      'approval' AS stage_type,
      CASE WHEN participant_type = 'agent' THEN participant_id ELSE NULL END AS actor_agent_id,
      CASE WHEN participant_type = 'user' THEN participant_id ELSE NULL END AS actor_user_id,
      decision AS outcome,
      COALESCE(note, '') AS body,
      NULL AS created_by_run_id,
      created_at,
      created_at AS updated_at
    FROM execution_decisions
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS issue_inbox_archives AS
    SELECT
      ia.id AS id,
      i.company_id AS company_id,
      ia.issue_id AS issue_id,
      ia.user_id AS user_id,
      ia.archived_at AS archived_at,
      ia.archived_at AS created_at,
      ia.archived_at AS updated_at
    FROM inbox_archives ia
    JOIN issues i ON i.id = ia.issue_id
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS issue_work_products AS
    SELECT
      id,
      company_id,
      project_id,
      issue_id,
      execution_workspace_id,
      runtime_service_id,
      type,
      provider,
      external_id,
      title,
      url,
      status,
      review_state,
      is_primary,
      health_status,
      summary,
      metadata,
      created_by_run_id,
      created_at,
      updated_at
    FROM work_products
  `);

  // Match GET /plugins/:id/config on both supported storage layouts.
  const configuration = columns(db, "plugin_configs").has("config_json")
    ? "SELECT id, plugin_id, config_json, last_error, created_at, updated_at FROM plugin_configs"
    : `SELECT id, plugin_id, value AS config_json, NULL AS last_error, created_at, updated_at
       FROM plugin_configs WHERE key = 'default'`;
  ensureReadableView(db, "plugin_config", configuration);

  db.exec(`
    CREATE VIEW IF NOT EXISTS principal_permission_grants AS
    SELECT
      id,
      company_id,
      principal_type,
      principal_id,
      permission_key,
      scope,
      granted_by_user_id,
      created_at,
      updated_at
    FROM permission_grants
  `);

  db.exec(`
    CREATE VIEW IF NOT EXISTS workspace_runtime_services AS
    SELECT
      id,
      company_id,
      project_id,
      project_workspace_id,
      execution_workspace_id,
      issue_id,
      scope_type,
      scope_id,
      service_name,
      status,
      lifecycle,
      reuse_key,
      command,
      cwd,
      port,
      url,
      provider,
      provider_ref,
      owner_agent_id,
      started_by_run_id,
      last_used_at,
      started_at,
      stopped_at,
      stop_policy,
      health_status,
      created_at,
      updated_at
    FROM runtime_services
  `);
}

function getCreateTableStatements(): string[] {
  return [
    // ─── Instance ───
    `CREATE TABLE IF NOT EXISTS instance_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT,
      password_hash TEXT,
      is_instance_admin INTEGER DEFAULT 0,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS instance_user_role_grants (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS board_api_keys (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      key_prefix TEXT NOT NULL,
      user_id TEXT REFERENCES users(id),
      created_at INTEGER DEFAULT (unixepoch()),
      revoked_at INTEGER
    )`,

    `CREATE TABLE IF NOT EXISTS cli_auth_challenges (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      user_id TEXT REFERENCES users(id),
      created_at INTEGER DEFAULT (unixepoch()),
      expires_at INTEGER NOT NULL,
      command TEXT,
      client_name TEXT,
      requested_access TEXT DEFAULT 'board',
      requested_company_id TEXT,
      approved_at INTEGER,
      cancelled_at INTEGER,
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS board_claim_challenges (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      code_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'available',
      claimed_by_user_id TEXT REFERENCES users(id),
      created_at INTEGER DEFAULT (unixepoch()),
      expires_at INTEGER NOT NULL,
      claimed_at INTEGER
    )`,

    // ─── Access ───
    `CREATE TABLE IF NOT EXISTS company_memberships (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      principal_type TEXT,
      principal_id TEXT,
      status TEXT DEFAULT 'active',
      membership_role TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(company_id, user_id)
    )`,

    `CREATE TABLE IF NOT EXISTS permission_grants (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      principal_type TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      permission_key TEXT NOT NULL,
      scope TEXT,
      scope_id TEXT,
      granted_by_user_id TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS invites (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'company_join',
      allowed_join_types TEXT NOT NULL DEFAULT 'both',
      message TEXT,
      default_grants TEXT,
      created_by_id TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      expires_at INTEGER NOT NULL,
      claimed_at INTEGER,
      revoked_at INTEGER
    )`,

    `CREATE TABLE IF NOT EXISTS join_requests (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      invite_id TEXT,
      request_type TEXT,
      request_ip TEXT,
      user_id TEXT,
      request_email_snapshot TEXT,
      agent_name TEXT,
      agent_role TEXT,
      adapter_type TEXT,
      capabilities TEXT,
      agent_defaults_payload TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      decided_by_id TEXT,
      api_key_claim_secret TEXT,
      api_key_claim_expires_at INTEGER,
      claim_secret_consumed_at INTEGER,
      created_agent_id TEXT,
      approved_by_user_id TEXT,
      approved_at INTEGER,
      rejected_by_user_id TEXT,
      rejected_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      decided_at INTEGER
    )`,

    // ─── Companies ───
    `CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      pause_reason TEXT,
      paused_at INTEGER,
      issue_prefix TEXT NOT NULL UNIQUE,
      issue_counter INTEGER NOT NULL DEFAULT 0,
      monthly_budget REAL,
      current_month_spend REAL NOT NULL DEFAULT 0,
      require_board_approval INTEGER NOT NULL DEFAULT 0,
      brand_color TEXT,
      logo_asset_id TEXT,
      feedback_sharing INTEGER NOT NULL DEFAULT 0,
      consent_at INTEGER,
      consent_by_user_id TEXT,
      terms_version TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Agents ───
    `CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      url_key TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'general',
      title TEXT,
      icon TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      reports_to TEXT REFERENCES agents(id),
      capabilities TEXT,
      runtime_type TEXT NOT NULL DEFAULT 'claude_local',
      runtime_config TEXT DEFAULT '{}',
      monthly_budget REAL,
      current_month_spend REAL NOT NULL DEFAULT 0,
      pause_reason TEXT,
      paused_at INTEGER,
      permissions TEXT DEFAULT '{}',
      last_heartbeat_at INTEGER,
      metadata TEXT DEFAULT '{}',
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS agent_api_keys (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      name TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      key_prefix TEXT NOT NULL,
      scopes TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      revoked_at INTEGER
    )`,

    `CREATE TABLE IF NOT EXISTS agent_config_revisions (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      config TEXT NOT NULL DEFAULT '{}',
      changed_by TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS agent_task_sessions (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      task_key TEXT NOT NULL,
      session_id TEXT,
      session_display_id TEXT,
      session_params TEXT DEFAULT '{}',
      last_run_id TEXT,
      last_run_status TEXT,
      total_input_tokens INTEGER DEFAULT 0,
      total_cached_input_tokens INTEGER DEFAULT 0,
      total_output_tokens INTEGER DEFAULT 0,
      total_cost REAL DEFAULT 0,
      last_error TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(agent_id, task_key)
    )`,

    `CREATE TABLE IF NOT EXISTS wakeup_requests (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      source TEXT NOT NULL,
      trigger_detail TEXT,
      reason TEXT,
      payload TEXT DEFAULT '{}',
      requested_by_type TEXT,
      requested_by_id TEXT,
      idempotency_key TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      coalesced_count INTEGER NOT NULL DEFAULT 0,
      requested_at INTEGER,
      claimed_by_run_id TEXT,
      claimed_at INTEGER,
      run_id TEXT,
      finished_at INTEGER,
      error TEXT,
      coalesced_into_id TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS workflow_task_idempotency (
      key TEXT PRIMARY KEY,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Goals ───
    `CREATE TABLE IF NOT EXISTS goals (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT,
      level TEXT NOT NULL DEFAULT 'company',
      status TEXT NOT NULL DEFAULT 'planned',
      parent_id TEXT REFERENCES goals(id),
      owner_agent_id TEXT REFERENCES agents(id),
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS project_goals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
      UNIQUE(project_id, goal_id)
    )`,

    // ─── Projects ───
    `CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      url_key TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'backlog',
      lead_agent_id TEXT REFERENCES agents(id),
      target_date TEXT,
      color TEXT,
      env_bindings TEXT DEFAULT '{}',
      pause_reason TEXT,
      paused_at INTEGER,
      workspace_policy TEXT,
      codebase_summary TEXT,
      primary_workspace_id TEXT,
      archived_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(company_id, url_key)
    )`,

    `CREATE TABLE IF NOT EXISTS project_workspaces (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'local_path',
      repo_url TEXT,
      refs TEXT DEFAULT '[]',
      default_ref TEXT,
      local_cwd TEXT,
      setup_command TEXT,
      cleanup_command TEXT,
      runtime_config TEXT DEFAULT '{}',
      visibility TEXT DEFAULT 'private',
      provider_meta TEXT DEFAULT '{}',
      is_primary INTEGER DEFAULT 0,
      shared_key TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS runtime_services (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      project_workspace_id TEXT REFERENCES project_workspaces(id),
      execution_workspace_id TEXT,
      issue_id TEXT,
      run_id TEXT,
      agent_id TEXT,
      name TEXT NOT NULL,
      command TEXT,
      url TEXT,
      port INTEGER,
      status TEXT NOT NULL DEFAULT 'stopped',
      health_url TEXT,
      health_status TEXT,
      pid INTEGER,
      started_at INTEGER,
      stopped_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Issues ───
    `CREATE TABLE IF NOT EXISTS issues (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id),
      project_workspace_id TEXT,
      goal_id TEXT REFERENCES goals(id),
      parent_id TEXT REFERENCES issues(id),
      ancestors TEXT DEFAULT '[]',
      title TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'backlog',
      priority TEXT NOT NULL DEFAULT 'medium',
      agent_assignee_id TEXT REFERENCES agents(id),
      human_assignee_id TEXT REFERENCES users(id),
      checkout_run_id TEXT,
      execution_run_id TEXT,
      execution_agent_key TEXT,
      execution_lock_at INTEGER,
      creator_type TEXT,
      creator_id TEXT,
      issue_number INTEGER NOT NULL,
      identifier TEXT NOT NULL UNIQUE,
      origin_kind TEXT DEFAULT 'manual',
      origin_id TEXT,
      origin_run_id TEXT,
      request_depth INTEGER DEFAULT 0,
      billing_code TEXT,
      assignee_runtime_overrides TEXT DEFAULT '{}',
      execution_policy TEXT,
      execution_state TEXT,
      execution_workspace_id TEXT,
      execution_workspace_preference TEXT,
      started_at INTEGER,
      completed_at INTEGER,
      cancelled_at INTEGER,
      hidden_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS labels (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      color TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(company_id, name)
    )`,

    `CREATE TABLE IF NOT EXISTS issue_labels (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
      UNIQUE(issue_id, label_id)
    )`,

    `CREATE TABLE IF NOT EXISTS issue_relations (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      source_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      target_issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      relation_type TEXT NOT NULL DEFAULT 'blocks',
      created_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(source_issue_id, target_issue_id, relation_type)
    )`,

    `CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      author_type TEXT NOT NULL,
      author_id TEXT NOT NULL,
      body TEXT NOT NULL,
      heartbeat_run_id TEXT,
      mentioned_agents TEXT DEFAULT '[]',
      mentioned_projects TEXT DEFAULT '[]',
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS issue_read_states (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      read_at INTEGER NOT NULL,
      UNIQUE(issue_id, user_id)
    )`,

    `CREATE TABLE IF NOT EXISTS inbox_archives (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      archived_at INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(issue_id, user_id)
    )`,

    `CREATE TABLE IF NOT EXISTS inbox_dismissals (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      dismissed_at INTEGER NOT NULL DEFAULT (unixepoch()),
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(user_id, item_key)
    )`,

    `CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(issue_id, key)
    )`,

    `CREATE TABLE IF NOT EXISTS document_revisions (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      changed_by TEXT,
      change_summary TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      comment_id TEXT REFERENCES comments(id),
      asset_id TEXT NOT NULL,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS work_products (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      type TEXT,
      provider TEXT NOT NULL DEFAULT 'paperclip',
      external_id TEXT,
      title TEXT NOT NULL,
      url TEXT,
      status TEXT,
      review_state TEXT DEFAULT 'none',
      health TEXT DEFAULT 'unknown',
      is_primary INTEGER DEFAULT 0,
      summary TEXT,
      metadata TEXT DEFAULT '{}',
      creator_run_id TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS execution_decisions (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
      stage_index INTEGER NOT NULL,
      participant_type TEXT NOT NULL,
      participant_id TEXT NOT NULL,
      decision TEXT NOT NULL,
      note TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Runs ───
    `CREATE TABLE IF NOT EXISTS heartbeat_runs (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL REFERENCES agents(id),
      issue_id TEXT,
      project_id TEXT,
      source TEXT NOT NULL,
      trigger_detail TEXT,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      wakeup_request_id TEXT,
      input_tokens INTEGER DEFAULT 0,
      cached_input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cost_cents REAL DEFAULT 0,
      error TEXT,
      session_id TEXT,
      session_display_id TEXT,
      started_at INTEGER,
      finished_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS heartbeat_run_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id TEXT NOT NULL,
      run_id TEXT NOT NULL REFERENCES heartbeat_runs(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id),
      seq INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      stream TEXT,
      level TEXT,
      color TEXT,
      message TEXT,
      payload TEXT DEFAULT '{}',
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS run_logs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES heartbeat_runs(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      message TEXT NOT NULL,
      data TEXT DEFAULT '{}',
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Costs ───
    `CREATE TABLE IF NOT EXISTS cost_events (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      issue_id TEXT,
      project_id TEXT,
      goal_id TEXT,
      heartbeat_run_id TEXT,
      billing_code TEXT,
      provider TEXT,
      biller TEXT,
      billing_type TEXT,
      model TEXT,
      input_tokens INTEGER DEFAULT 0,
      cached_input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cost_cents REAL NOT NULL DEFAULT 0,
      occurred_at INTEGER DEFAULT (unixepoch()),
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS finance_events (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      agent_id TEXT,
      issue_id TEXT,
      project_id TEXT,
      goal_id TEXT,
      heartbeat_run_id TEXT,
      cost_event_id TEXT,
      billing_code TEXT,
      kind TEXT NOT NULL,
      event_kind TEXT,
      description TEXT,
      direction TEXT,
      debit_cents REAL DEFAULT 0,
      credit_cents REAL DEFAULT 0,
      amount_cents REAL DEFAULT 0,
      unit TEXT,
      quantity REAL,
      provider TEXT,
      biller TEXT,
      model TEXT,
      currency TEXT DEFAULT 'USD',
      execution_adapter_type TEXT,
      pricing_tier TEXT,
      region TEXT,
      estimated INTEGER DEFAULT 0,
      external_invoice_id TEXT,
      metadata_json TEXT,
      reference_type TEXT,
      reference_id TEXT,
      occurred_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS budget_policies (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      scope_id TEXT,
      metric TEXT NOT NULL DEFAULT 'billed_cents',
      window TEXT NOT NULL DEFAULT 'calendar_month_utc',
      amount REAL NOT NULL,
      warning_pct REAL DEFAULT 80,
      hard_stop INTEGER NOT NULL DEFAULT 0,
      notifications INTEGER NOT NULL DEFAULT 1,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS budget_incidents (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      budget_policy_id TEXT NOT NULL REFERENCES budget_policies(id),
      observed_amount REAL NOT NULL,
      threshold REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      linked_approval_id TEXT,
      resolved_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Routines ───
    `CREATE TABLE IF NOT EXISTS routines (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id),
      goal_id TEXT REFERENCES goals(id),
      parent_issue_id TEXT,
      title TEXT NOT NULL,
      description TEXT,
      assignee_id TEXT REFERENCES agents(id),
      priority TEXT NOT NULL DEFAULT 'medium',
      status TEXT NOT NULL DEFAULT 'active',
      concurrency_policy TEXT DEFAULT 'coalesce_if_active',
      catch_up_policy TEXT DEFAULT 'skip_missed',
      variables TEXT DEFAULT '[]',
      created_by_id TEXT,
      updated_by_id TEXT,
      last_triggered_at INTEGER,
      last_enqueued_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS routine_triggers (
      id TEXT PRIMARY KEY,
      routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      type TEXT NOT NULL,
      cron_expression TEXT,
      timezone TEXT DEFAULT 'UTC',
      public_trigger_id TEXT UNIQUE,
      signing_mode TEXT DEFAULT 'none',
      signing_secret TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS routine_runs (
      id TEXT PRIMARY KEY,
      routine_id TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      trigger_id TEXT,
      source TEXT NOT NULL,
      trigger_payload TEXT DEFAULT '{}',
      idempotency_key TEXT,
      linked_issue_id TEXT,
      coalesced_run_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      failure_reason TEXT,
      completed_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Approvals ───
    `CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      payload TEXT DEFAULT '{}',
      requester_id TEXT NOT NULL,
      requester_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      decision_note TEXT,
      decision_user_id TEXT,
      decision_at INTEGER,
      linked_issue_id TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS approval_comments (
      id TEXT PRIMARY KEY,
      approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      author_type TEXT NOT NULL,
      author_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Assets ───
    `CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'local',
      object_key TEXT NOT NULL,
      content_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL DEFAULT 0,
      hash TEXT,
      original_filename TEXT,
      creator_type TEXT,
      creator_id TEXT,
      content_path TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Secrets ───
    `CREATE TABLE IF NOT EXISTS company_secrets (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      provider TEXT NOT NULL DEFAULT 'local',
      external_ref TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(company_id, name)
    )`,

    `CREATE TABLE IF NOT EXISTS secret_versions (
      id TEXT PRIMARY KEY,
      secret_id TEXT NOT NULL REFERENCES company_secrets(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      encrypted_value TEXT NOT NULL,
      fingerprint TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Skills ───
    `CREATE TABLE IF NOT EXISTS company_skills (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      slug TEXT,
      name TEXT NOT NULL,
      description TEXT,
      markdown TEXT DEFAULT '',
      source_type TEXT,
      source_url TEXT,
      source_locator TEXT,
      source_ref TEXT,
      trust_level TEXT DEFAULT 'markdown_only',
      compatibility TEXT DEFAULT 'unknown',
      file_inventory TEXT DEFAULT '[]',
      metadata TEXT,
      schema TEXT DEFAULT '{}',
      endpoint_url TEXT,
      endpoint_method TEXT DEFAULT 'POST',
      version TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      invocation_count INTEGER DEFAULT 0,
      last_invoked_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(company_id, key)
    )`,

    // ─── Plugins ───
    `CREATE TABLE IF NOT EXISTS plugins (
      id TEXT PRIMARY KEY,
      global_id TEXT NOT NULL UNIQUE,
      api_version TEXT,
      package_version TEXT,
      display_name TEXT NOT NULL,
      description TEXT,
      author TEXT,
      categories TEXT DEFAULT '[]',
      min_host_version TEXT,
      capabilities TEXT DEFAULT '[]',
      worker_entrypoint TEXT,
      ui_bundle_path TEXT,
      config_schema TEXT DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'installed',
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS plugin_configs (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT DEFAULT '{}',
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(plugin_id, key)
    )`,

    `CREATE TABLE IF NOT EXISTS plugin_state (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
      scope TEXT NOT NULL,
      scope_id TEXT,
      key TEXT NOT NULL,
      value TEXT DEFAULT '{}',
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS plugin_jobs (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
      company_id TEXT,
      name TEXT NOT NULL,
      schedule TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      last_run_at INTEGER,
      next_run_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS plugin_job_runs (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES plugin_jobs(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      company_id TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      duration INTEGER,
      result TEXT DEFAULT '{}',
      error TEXT,
      started_at INTEGER DEFAULT (unixepoch()),
      finished_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS plugin_webhooks (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
      company_id TEXT,
      name TEXT NOT NULL,
      url TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      last_delivery_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS plugin_webhook_deliveries (
      id TEXT PRIMARY KEY,
      webhook_id TEXT NOT NULL REFERENCES plugin_webhooks(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      company_id TEXT,
      status TEXT NOT NULL,
      payload TEXT DEFAULT '{}',
      headers TEXT DEFAULT '{}',
      duration INTEGER,
      request_id TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS plugin_ui_slots (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
      slot_type TEXT NOT NULL,
      title TEXT,
      route TEXT,
      icon TEXT,
      sort_order INTEGER DEFAULT 0,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS plugin_entities (
      id TEXT PRIMARY KEY,
      plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
      company_id TEXT,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      external_type TEXT,
      external_id TEXT,
      metadata TEXT DEFAULT '{}',
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Feedback ───
    `CREATE TABLE IF NOT EXISTS feedback_votes (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      issue_id TEXT,
      comment_id TEXT,
      user_id TEXT NOT NULL,
      vote TEXT NOT NULL,
      reason TEXT,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS feedback_traces (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      issue_id TEXT,
      run_id TEXT,
      data TEXT DEFAULT '{}',
      redacted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS feedback_exports (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      bundle_data TEXT DEFAULT '{}',
      error TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      completed_at INTEGER
    )`,

    // ─── Activity ───
    `CREATE TABLE IF NOT EXISTS activity_events (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      actor_id TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      agent_id TEXT,
      run_id TEXT,
      details TEXT DEFAULT '{}',
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Execution Workspaces ───
    `CREATE TABLE IF NOT EXISTS execution_workspaces (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      project_workspace_id TEXT REFERENCES project_workspaces(id),
      issue_id TEXT,
      agent_id TEXT,
      run_id TEXT,
      provider TEXT,
      branch TEXT,
      local_path TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      config TEXT DEFAULT '{}',
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )`,

    `CREATE TABLE IF NOT EXISTS workspace_operations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      company_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      logs TEXT DEFAULT '[]',
      started_at INTEGER,
      finished_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch())
    )`,

    // ─── Indexes ───
    `CREATE INDEX IF NOT EXISTS idx_agents_company ON agents(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_agents_company_url_key ON agents(company_id, url_key)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_company_url_key_live ON agents(company_id, url_key)
      WHERE status IN ('active', 'paused', 'idle', 'running', 'error', 'pending_approval')`,
    `CREATE INDEX IF NOT EXISTS idx_agents_status ON agents(company_id, status)`,
    // Common auth and lookup queries were missing supporting indexes.
    `CREATE INDEX IF NOT EXISTS idx_company_memberships_user ON company_memberships(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_agent_api_keys_agent ON agent_api_keys(agent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_issues_company ON issues(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(company_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_issues_assignee ON issues(company_id, agent_assignee_id)`,
    `CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(company_id, project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_issues_goal ON issues(company_id, goal_id)`,
    `CREATE INDEX IF NOT EXISTS idx_issues_parent ON issues(parent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_issues_identifier ON issues(identifier)`,
    `CREATE INDEX IF NOT EXISTS idx_comments_issue ON comments(issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_company ON heartbeat_runs(company_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_agent ON heartbeat_runs(company_id, agent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_status ON heartbeat_runs(company_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_issue ON heartbeat_runs(issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_run_events_run ON heartbeat_run_events(run_id)`,
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_run_events_seq ON heartbeat_run_events(run_id, seq)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_company ON cost_events(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_company_occurred ON cost_events(company_id, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_occurred ON cost_events(company_id, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_agent ON cost_events(company_id, agent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_project ON cost_events(company_id, project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_activity_company ON activity_events(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_activity_events_created ON activity_events(company_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_activity_entity ON activity_events(entity_type, entity_id)`,
    `CREATE INDEX IF NOT EXISTS idx_wakeup_status ON wakeup_requests(company_id, agent_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_routines_company ON routines(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_routine_triggers_routine ON routine_triggers(routine_id)`,
    `CREATE INDEX IF NOT EXISTS idx_routine_runs_routine ON routine_runs(routine_id)`,
    `CREATE INDEX IF NOT EXISTS idx_goals_company ON goals(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_company ON projects(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(company_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_project_workspaces_project ON project_workspaces(project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_approvals_company ON approvals(company_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_approvals_linked_issue ON approvals(linked_issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_run_logs_run ON run_logs(run_id)`,
    `CREATE INDEX IF NOT EXISTS idx_documents_issue ON documents(issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_attachments_issue ON attachments(issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_work_products_issue ON work_products(issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_feedback_votes_issue ON feedback_votes(issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_feedback_traces_issue ON feedback_traces(issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_execution_workspaces_status ON execution_workspaces(company_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_workspace_operations_workspace ON workspace_operations(workspace_id)`,
    `CREATE INDEX IF NOT EXISTS idx_assets_company ON assets(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_company_skills_company ON company_skills(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_budget_incidents_company_status ON budget_incidents(company_id, status)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_incidents_active_policy ON budget_incidents(company_id, budget_policy_id) WHERE status = 'active'`,
    `CREATE INDEX IF NOT EXISTS idx_budget_policies_scope ON budget_policies(company_id, scope, scope_id)`,
  ];
}
