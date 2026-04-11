/**
 * Database migration.
 *
 * Creates all tables via raw SQL. Idempotent — safe to call on startup.
 */

import type { Database } from "bun:sqlite";

/** Push all tables to the database. Idempotent — safe to call on startup. */
export async function migrateDatabase(db: Database) {
  const tables = getCreateTableStatements();
  for (const stmt of tables) {
    db.exec(stmt);
  }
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
      expires_at INTEGER NOT NULL
    )`,

    // ─── Access ───
    `CREATE TABLE IF NOT EXISTS company_memberships (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      created_at INTEGER DEFAULT (unixepoch()),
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
      created_at INTEGER DEFAULT (unixepoch())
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
      user_id TEXT,
      agent_name TEXT,
      agent_role TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      decided_by_id TEXT,
      api_key_claim_secret TEXT,
      api_key_claim_expires_at INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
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
      updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(company_id, url_key)
    )`,

    `CREATE TABLE IF NOT EXISTS agent_api_keys (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      company_id TEXT NOT NULL,
      name TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      key_prefix TEXT NOT NULL,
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
      claimed_by_run_id TEXT,
      coalesced_into_id TEXT,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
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
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_agent ON heartbeat_runs(company_id, agent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_status ON heartbeat_runs(company_id, status)`,
    `CREATE INDEX IF NOT EXISTS idx_heartbeat_runs_issue ON heartbeat_runs(issue_id)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_company ON cost_events(company_id)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_company_occurred ON cost_events(company_id, occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_agent ON cost_events(company_id, agent_id)`,
    `CREATE INDEX IF NOT EXISTS idx_cost_events_project ON cost_events(company_id, project_id)`,
    `CREATE INDEX IF NOT EXISTS idx_activity_company ON activity_events(company_id)`,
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
    `CREATE INDEX IF NOT EXISTS idx_budget_policies_scope ON budget_policies(company_id, scope, scope_id)`,
  ];
}
