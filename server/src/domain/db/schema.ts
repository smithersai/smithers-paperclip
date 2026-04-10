import { sqliteTable, text, integer, real, uniqueIndex, index } from "drizzle-orm/sqlite-core";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const id = () =>
  text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

const createdAt = () =>
  integer("created_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date());

const updatedAt = () =>
  integer("updated_at", { mode: "timestamp" })
    .notNull()
    .$defaultFn(() => new Date());

// ---------------------------------------------------------------------------
// §1  Instance (instance-scoped)
// ---------------------------------------------------------------------------

export const instanceSettings = sqliteTable("instance_settings", {
  id: id(),
  key: text("key").notNull().unique(),
  value: text("value", { mode: "json" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = sqliteTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = sqliteTable("sessions", {
  id: id(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  token: text("token").notNull().unique(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
  createdAt: createdAt(),
});

export const boardApiKeys = sqliteTable("board_api_keys", {
  id: id(),
  name: text("name").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  keyPrefix: text("key_prefix").notNull(),
  createdAt: createdAt(),
  revokedAt: integer("revoked_at", { mode: "timestamp" }),
});

export const cliAuthChallenges = sqliteTable("cli_auth_challenges", {
  id: id(),
  code: text("code").notNull().unique(),
  status: text("status", { enum: ["pending", "approved", "denied"] })
    .notNull()
    .default("pending"),
  userId: text("user_id").references(() => users.id),
  createdAt: createdAt(),
  expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
});

export const instanceUserRoleGrants = sqliteTable("instance_user_role_grants", {
  id: id(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id),
  role: text("role").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// §2  Access
// ---------------------------------------------------------------------------

export const companyMemberships = sqliteTable(
  "company_memberships",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    principalType: text("principal_type", { enum: ["user", "agent"] }).notNull(),
    principalId: text("principal_id").notNull(),
    status: text("status", { enum: ["pending", "active", "suspended"] })
      .notNull()
      .default("active"),
    membershipRole: text("membership_role"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_company_memberships_company").on(table.companyId),
    index("idx_company_memberships_principal").on(table.principalType, table.principalId),
  ],
);

export const permissionGrants = sqliteTable(
  "permission_grants",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    principalType: text("principal_type", { enum: ["user", "agent"] }).notNull(),
    principalId: text("principal_id").notNull(),
    permissionKey: text("permission_key").notNull(),
    scope: text("scope", { mode: "json" }),
    grantedByUserId: text("granted_by_user_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_permission_grants_company").on(table.companyId),
    index("idx_permission_grants_principal").on(table.principalType, table.principalId),
  ],
);

export const invites = sqliteTable(
  "invites",
  {
    id: id(),
    companyId: text("company_id").references(() => companies.id),
    inviteType: text("invite_type", { enum: ["company_join", "bootstrap_ceo"] }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    allowedJoinTypes: text("allowed_join_types", { enum: ["human", "agent", "both"] }).notNull(),
    defaultsPayload: text("defaults_payload", { mode: "json" }),
    expiresAt: integer("expires_at", { mode: "timestamp" }).notNull(),
    invitedByUserId: text("invited_by_user_id"),
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
    acceptedAt: integer("accepted_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("idx_invites_company").on(table.companyId)],
);

export const joinRequests = sqliteTable(
  "join_requests",
  {
    id: id(),
    inviteId: text("invite_id")
      .notNull()
      .references(() => invites.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    requestType: text("request_type", { enum: ["human", "agent"] }).notNull(),
    status: text("status", {
      enum: ["pending_approval", "approved", "rejected"],
    })
      .notNull()
      .default("pending_approval"),
    requestIp: text("request_ip").notNull(),
    requestingUserId: text("requesting_user_id"),
    requestEmailSnapshot: text("request_email_snapshot"),
    agentName: text("agent_name"),
    adapterType: text("adapter_type"),
    capabilities: text("capabilities"),
    agentDefaultsPayload: text("agent_defaults_payload", { mode: "json" }),
    claimSecretExpiresAt: integer("claim_secret_expires_at", { mode: "timestamp" }),
    claimSecretConsumedAt: integer("claim_secret_consumed_at", { mode: "timestamp" }),
    createdAgentId: text("created_agent_id"),
    approvedByUserId: text("approved_by_user_id"),
    approvedAt: integer("approved_at", { mode: "timestamp" }),
    rejectedByUserId: text("rejected_by_user_id"),
    rejectedAt: integer("rejected_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_join_requests_company").on(table.companyId),
    index("idx_join_requests_invite").on(table.inviteId),
  ],
);

// ---------------------------------------------------------------------------
// §3  Company
// ---------------------------------------------------------------------------

export const companies = sqliteTable(
  "companies",
  {
    id: id(),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status", { enum: ["active", "paused", "archived"] })
      .notNull()
      .default("active"),
    pauseReason: text("pause_reason", { enum: ["manual", "budget", "system"] }),
    pausedAt: integer("paused_at", { mode: "timestamp" }),
    issuePrefix: text("issue_prefix").notNull().unique(),
    issueCounter: integer("issue_counter").notNull().default(0),
    budgetMonthlyCents: integer("budget_monthly_cents").notNull().default(0),
    spentMonthlyCents: integer("spent_monthly_cents").notNull().default(0),
    requireBoardApprovalForNewAgents: integer("require_board_approval_for_new_agents", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
    feedbackDataSharingEnabled: integer("feedback_data_sharing_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    feedbackDataSharingConsentAt: integer("feedback_data_sharing_consent_at", {
      mode: "timestamp",
    }),
    feedbackDataSharingConsentByUserId: text("feedback_data_sharing_consent_by_user_id"),
    feedbackDataSharingTermsVersion: text("feedback_data_sharing_terms_version"),
    brandColor: text("brand_color"),
    logoAssetId: text("logo_asset_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("idx_companies_issue_prefix").on(table.issuePrefix)],
);

// ---------------------------------------------------------------------------
// §4  Agents
// ---------------------------------------------------------------------------

export const agents = sqliteTable(
  "agents",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    name: text("name").notNull(),
    urlKey: text("url_key").notNull(),
    role: text("role").notNull(),
    title: text("title"),
    icon: text("icon"),
    status: text("status", {
      enum: ["active", "paused", "idle", "running", "error", "pending_approval", "terminated"],
    })
      .notNull()
      .default("active"),
    reportsTo: text("reports_to"),
    capabilities: text("capabilities"),
    adapterType: text("adapter_type").notNull(),
    adapterConfig: text("adapter_config", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    runtimeConfig: text("runtime_config", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    budgetMonthlyCents: integer("budget_monthly_cents").notNull().default(0),
    spentMonthlyCents: integer("spent_monthly_cents").notNull().default(0),
    pauseReason: text("pause_reason", { enum: ["manual", "budget", "system"] }),
    pausedAt: integer("paused_at", { mode: "timestamp" }),
    permissions: text("permissions", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    lastHeartbeatAt: integer("last_heartbeat_at", { mode: "timestamp" }),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_agents_company").on(table.companyId),
    uniqueIndex("idx_agents_company_url_key").on(table.companyId, table.urlKey),
  ],
);

export const agentApiKeys = sqliteTable(
  "agent_api_keys",
  {
    id: id(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull().unique(),
    keyPrefix: text("key_prefix").notNull(),
    createdAt: createdAt(),
    revokedAt: integer("revoked_at", { mode: "timestamp" }),
  },
  (table) => [index("idx_agent_api_keys_agent").on(table.agentId)],
);

export const agentConfigRevisions = sqliteTable(
  "agent_config_revisions",
  {
    id: id(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    createdByAgentId: text("created_by_agent_id"),
    createdByUserId: text("created_by_user_id"),
    source: text("source").notNull(),
    rolledBackFromRevisionId: text("rolled_back_from_revision_id"),
    changedKeys: text("changed_keys", { mode: "json" }).notNull().$type<string[]>(),
    beforeConfig: text("before_config", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    afterConfig: text("after_config", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (table) => [index("idx_agent_config_revisions_agent").on(table.agentId)],
);

export const agentTaskSessions = sqliteTable(
  "agent_task_sessions",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    adapterType: text("adapter_type").notNull(),
    taskKey: text("task_key").notNull(),
    sessionParamsJson: text("session_params_json", { mode: "json" }).$type<Record<string, unknown>>(),
    sessionDisplayId: text("session_display_id"),
    lastRunId: text("last_run_id"),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_agent_task_sessions_agent").on(table.agentId),
    uniqueIndex("idx_agent_task_sessions_agent_task").on(table.agentId, table.taskKey),
  ],
);

export const wakeupRequests = sqliteTable(
  "wakeup_requests",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    source: text("source").notNull(),
    triggerDetail: text("trigger_detail"),
    reason: text("reason"),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>(),
    status: text("status", {
      enum: [
        "queued",
        "deferred_issue_execution",
        "claimed",
        "coalesced",
        "skipped",
        "completed",
        "failed",
        "cancelled",
      ],
    })
      .notNull()
      .default("queued"),
    coalescedCount: integer("coalesced_count").notNull().default(0),
    requestedByActorType: text("requested_by_actor_type", { enum: ["user", "agent", "system"] }),
    requestedByActorId: text("requested_by_actor_id"),
    idempotencyKey: text("idempotency_key"),
    runId: text("run_id"),
    requestedAt: integer("requested_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    claimedAt: integer("claimed_at", { mode: "timestamp" }),
    finishedAt: integer("finished_at", { mode: "timestamp" }),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_wakeup_requests_agent").on(table.agentId),
    index("idx_wakeup_requests_status").on(table.status),
    index("idx_wakeup_requests_idempotency").on(table.agentId, table.idempotencyKey),
  ],
);

// ---------------------------------------------------------------------------
// §5  Goals
// ---------------------------------------------------------------------------

export const goals = sqliteTable(
  "goals",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    title: text("title").notNull(),
    description: text("description"),
    level: text("level", { enum: ["company", "team", "agent", "task"] }).notNull(),
    status: text("status", { enum: ["planned", "active", "achieved", "cancelled"] })
      .notNull()
      .default("planned"),
    parentId: text("parent_id"),
    ownerAgentId: text("owner_agent_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("idx_goals_company").on(table.companyId)],
);

export const projectGoals = sqliteTable(
  "project_goals",
  {
    id: id(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    goalId: text("goal_id")
      .notNull()
      .references(() => goals.id),
  },
  (table) => [
    uniqueIndex("idx_project_goals_unique").on(table.projectId, table.goalId),
  ],
);

// ---------------------------------------------------------------------------
// §6  Projects
// ---------------------------------------------------------------------------

export const projects = sqliteTable(
  "projects",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    urlKey: text("url_key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status", {
      enum: ["backlog", "planned", "in_progress", "completed", "cancelled"],
    })
      .notNull()
      .default("backlog"),
    leadAgentId: text("lead_agent_id"),
    targetDate: text("target_date"),
    color: text("color"),
    envBindings: text("env_bindings", { mode: "json" }).$type<Record<string, unknown>>(),
    pauseReason: text("pause_reason", { enum: ["manual", "budget", "system"] }),
    pausedAt: integer("paused_at", { mode: "timestamp" }),
    executionWorkspacePolicy: text("execution_workspace_policy", { mode: "json" }).$type<Record<string, unknown>>(),
    codebaseSummary: text("codebase_summary"),
    primaryWorkspaceId: text("primary_workspace_id"),
    archivedAt: integer("archived_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_projects_company").on(table.companyId),
    uniqueIndex("idx_projects_company_url_key").on(table.companyId, table.urlKey),
  ],
);

export const projectWorkspaces = sqliteTable(
  "project_workspaces",
  {
    id: id(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    name: text("name").notNull(),
    sourceType: text("source_type", {
      enum: ["local_path", "git_repo", "remote_managed", "non_git_path"],
    }).notNull(),
    cwd: text("cwd"),
    repoUrl: text("repo_url"),
    repoRef: text("repo_ref"),
    defaultRef: text("default_ref"),
    visibility: text("visibility", { enum: ["default", "advanced"] })
      .notNull()
      .default("default"),
    setupCommand: text("setup_command"),
    cleanupCommand: text("cleanup_command"),
    remoteProvider: text("remote_provider"),
    remoteWorkspaceRef: text("remote_workspace_ref"),
    sharedWorkspaceKey: text("shared_workspace_key"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>(),
    runtimeConfig: text("runtime_config", { mode: "json" }).$type<Record<string, unknown>>(),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_project_workspaces_project").on(table.projectId),
    index("idx_project_workspaces_company").on(table.companyId),
  ],
);

export const runtimeServices = sqliteTable(
  "runtime_services",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    projectId: text("project_id"),
    projectWorkspaceId: text("project_workspace_id"),
    executionWorkspaceId: text("execution_workspace_id"),
    issueId: text("issue_id"),
    scopeType: text("scope_type", {
      enum: ["project_workspace", "execution_workspace", "run", "agent"],
    }).notNull(),
    scopeId: text("scope_id"),
    serviceName: text("service_name").notNull(),
    status: text("status", { enum: ["starting", "running", "stopped", "failed"] })
      .notNull()
      .default("starting"),
    lifecycle: text("lifecycle", { enum: ["shared", "ephemeral"] })
      .notNull()
      .default("ephemeral"),
    reuseKey: text("reuse_key"),
    command: text("command"),
    cwd: text("cwd"),
    port: integer("port"),
    url: text("url"),
    provider: text("provider", { enum: ["local_process", "adapter_managed"] })
      .notNull()
      .default("local_process"),
    providerRef: text("provider_ref"),
    ownerAgentId: text("owner_agent_id"),
    startedByRunId: text("started_by_run_id"),
    lastUsedAt: integer("last_used_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    startedAt: integer("started_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    stoppedAt: integer("stopped_at", { mode: "timestamp" }),
    stopPolicy: text("stop_policy", { mode: "json" }).$type<Record<string, unknown>>(),
    healthStatus: text("health_status", { enum: ["unknown", "healthy", "unhealthy"] })
      .notNull()
      .default("unknown"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_runtime_services_company").on(table.companyId),
    index("idx_runtime_services_scope").on(table.scopeType, table.scopeId),
  ],
);

// ---------------------------------------------------------------------------
// §7  Issues
// ---------------------------------------------------------------------------

export const issues = sqliteTable(
  "issues",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    projectId: text("project_id"),
    projectWorkspaceId: text("project_workspace_id"),
    goalId: text("goal_id"),
    parentId: text("parent_id"),
    ancestors: text("ancestors", { mode: "json" }).$type<unknown[]>(),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status", {
      enum: ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"],
    })
      .notNull()
      .default("backlog"),
    priority: text("priority", { enum: ["critical", "high", "medium", "low"] })
      .notNull()
      .default("medium"),
    assigneeAgentId: text("assignee_agent_id"),
    assigneeUserId: text("assignee_user_id"),
    checkoutRunId: text("checkout_run_id"),
    executionRunId: text("execution_run_id"),
    executionAgentNameKey: text("execution_agent_name_key"),
    executionLockedAt: integer("execution_locked_at", { mode: "timestamp" }),
    createdByAgentId: text("created_by_agent_id"),
    createdByUserId: text("created_by_user_id"),
    issueNumber: integer("issue_number"),
    identifier: text("identifier"),
    originKind: text("origin_kind", { enum: ["manual", "routine_execution"] }),
    originId: text("origin_id"),
    originRunId: text("origin_run_id"),
    requestDepth: integer("request_depth").notNull().default(0),
    billingCode: text("billing_code"),
    assigneeAdapterOverrides: text("assignee_adapter_overrides", { mode: "json" }).$type<Record<string, unknown>>(),
    executionPolicy: text("execution_policy", { mode: "json" }).$type<Record<string, unknown>>(),
    executionState: text("execution_state", { mode: "json" }).$type<Record<string, unknown>>(),
    executionWorkspaceId: text("execution_workspace_id"),
    executionWorkspacePreference: text("execution_workspace_preference"),
    executionWorkspaceSettings: text("execution_workspace_settings", { mode: "json" }).$type<Record<string, unknown>>(),
    startedAt: integer("started_at", { mode: "timestamp" }),
    completedAt: integer("completed_at", { mode: "timestamp" }),
    cancelledAt: integer("cancelled_at", { mode: "timestamp" }),
    hiddenAt: integer("hidden_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_issues_company").on(table.companyId),
    index("idx_issues_project").on(table.projectId),
    index("idx_issues_status").on(table.companyId, table.status),
    index("idx_issues_assignee_agent").on(table.assigneeAgentId),
    index("idx_issues_parent").on(table.parentId),
    uniqueIndex("idx_issues_identifier").on(table.companyId, table.issueNumber),
  ],
);

export const labels = sqliteTable(
  "labels",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    name: text("name").notNull(),
    color: text("color").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_labels_company").on(table.companyId),
    uniqueIndex("idx_labels_company_name").on(table.companyId, table.name),
  ],
);

export const issueLabels = sqliteTable(
  "issue_labels",
  {
    id: id(),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    labelId: text("label_id")
      .notNull()
      .references(() => labels.id),
  },
  (table) => [
    uniqueIndex("idx_issue_labels_unique").on(table.issueId, table.labelId),
  ],
);

export const issueRelations = sqliteTable(
  "issue_relations",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    sourceIssueId: text("source_issue_id")
      .notNull()
      .references(() => issues.id),
    targetIssueId: text("target_issue_id")
      .notNull()
      .references(() => issues.id),
    relationType: text("relation_type", { enum: ["blocks"] }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_issue_relations_source").on(table.sourceIssueId),
    index("idx_issue_relations_target").on(table.targetIssueId),
    uniqueIndex("idx_issue_relations_unique").on(
      table.sourceIssueId,
      table.targetIssueId,
      table.relationType,
    ),
  ],
);

export const comments = sqliteTable(
  "comments",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    authorAgentId: text("author_agent_id"),
    authorUserId: text("author_user_id"),
    body: text("body").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_comments_issue").on(table.issueId),
    index("idx_comments_company").on(table.companyId),
  ],
);

export const issueReadStates = sqliteTable(
  "issue_read_states",
  {
    id: id(),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    readAt: integer("read_at", { mode: "timestamp" }).notNull(),
  },
  (table) => [
    uniqueIndex("idx_issue_read_states_unique").on(table.issueId, table.userId),
  ],
);

export const inboxArchives = sqliteTable(
  "inbox_archives",
  {
    id: id(),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    archivedAt: integer("archived_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("idx_inbox_archives_unique").on(table.issueId, table.userId),
  ],
);

export const inboxDismissals = sqliteTable(
  "inbox_dismissals",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    itemKey: text("item_key").notNull(),
    dismissedAt: integer("dismissed_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("idx_inbox_dismissals_unique").on(table.userId, table.itemKey),
  ],
);

export const documents = sqliteTable(
  "documents",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    key: text("key").notNull(),
    title: text("title"),
    format: text("format", { enum: ["markdown"] })
      .notNull()
      .default("markdown"),
    body: text("body").notNull(),
    latestRevisionId: text("latest_revision_id"),
    latestRevisionNumber: integer("latest_revision_number").notNull().default(0),
    createdByAgentId: text("created_by_agent_id"),
    createdByUserId: text("created_by_user_id"),
    updatedByAgentId: text("updated_by_agent_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_documents_issue").on(table.issueId),
    uniqueIndex("idx_documents_issue_key").on(table.issueId, table.key),
  ],
);

export const documentRevisions = sqliteTable(
  "document_revisions",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    key: text("key").notNull(),
    revisionNumber: integer("revision_number").notNull(),
    title: text("title"),
    format: text("format", { enum: ["markdown"] })
      .notNull()
      .default("markdown"),
    body: text("body").notNull(),
    changeSummary: text("change_summary"),
    createdByAgentId: text("created_by_agent_id"),
    createdByUserId: text("created_by_user_id"),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_document_revisions_document").on(table.documentId),
  ],
);

export const attachments = sqliteTable(
  "attachments",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    issueCommentId: text("issue_comment_id"),
    assetId: text("asset_id")
      .notNull()
      .references(() => assets.id),
    createdAt: createdAt(),
  },
  (table) => [index("idx_attachments_issue").on(table.issueId)],
);

export const workProducts = sqliteTable(
  "work_products",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    projectId: text("project_id"),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    executionWorkspaceId: text("execution_workspace_id"),
    runtimeServiceId: text("runtime_service_id"),
    type: text("type").notNull(),
    provider: text("provider").notNull(),
    externalId: text("external_id"),
    title: text("title").notNull(),
    url: text("url"),
    status: text("status").notNull().default("active"),
    reviewState: text("review_state", {
      enum: ["none", "needs_board_review", "approved", "changes_requested"],
    })
      .notNull()
      .default("none"),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    healthStatus: text("health_status", { enum: ["unknown", "healthy", "unhealthy"] })
      .notNull()
      .default("unknown"),
    summary: text("summary"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>(),
    createdByRunId: text("created_by_run_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_work_products_issue").on(table.issueId),
    index("idx_work_products_company").on(table.companyId),
  ],
);

// ---------------------------------------------------------------------------
// §8  Execution Decisions
// ---------------------------------------------------------------------------

export const executionDecisions = sqliteTable(
  "execution_decisions",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    stageId: text("stage_id").notNull(),
    stageType: text("stage_type", { enum: ["review", "approval"] }).notNull(),
    actorAgentId: text("actor_agent_id"),
    actorUserId: text("actor_user_id"),
    outcome: text("outcome", { enum: ["approved", "changes_requested"] }).notNull(),
    body: text("body").notNull(),
    createdByRunId: text("created_by_run_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("idx_execution_decisions_issue").on(table.issueId)],
);

// ---------------------------------------------------------------------------
// §9  Runs
// ---------------------------------------------------------------------------

export const heartbeatRuns = sqliteTable(
  "heartbeat_runs",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    invocationSource: text("invocation_source").notNull(),
    triggerDetail: text("trigger_detail"),
    status: text("status", {
      enum: ["queued", "running", "succeeded", "failed", "cancelled", "timed_out"],
    })
      .notNull()
      .default("queued"),
    wakeupRequestId: text("wakeup_request_id"),
    exitCode: integer("exit_code"),
    signal: text("signal"),
    usageJson: text("usage_json", { mode: "json" }).$type<Record<string, unknown>>(),
    resultJson: text("result_json", { mode: "json" }).$type<Record<string, unknown>>(),
    sessionIdBefore: text("session_id_before"),
    sessionIdAfter: text("session_id_after"),
    logStore: text("log_store"),
    logRef: text("log_ref"),
    logBytes: integer("log_bytes"),
    logSha256: text("log_sha256"),
    logCompressed: integer("log_compressed", { mode: "boolean" }).notNull().default(false),
    stdoutExcerpt: text("stdout_excerpt"),
    stderrExcerpt: text("stderr_excerpt"),
    error: text("error"),
    errorCode: text("error_code"),
    externalRunId: text("external_run_id"),
    processPid: integer("process_pid"),
    processStartedAt: integer("process_started_at", { mode: "timestamp" }),
    retryOfRunId: text("retry_of_run_id"),
    processLossRetryCount: integer("process_loss_retry_count").notNull().default(0),
    contextSnapshot: text("context_snapshot", { mode: "json" }).$type<Record<string, unknown>>(),
    startedAt: integer("started_at", { mode: "timestamp" }),
    finishedAt: integer("finished_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_heartbeat_runs_agent").on(table.agentId),
    index("idx_heartbeat_runs_company").on(table.companyId),
    index("idx_heartbeat_runs_status").on(table.status),
  ],
);

export const heartbeatRunEvents = sqliteTable(
  "heartbeat_run_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    runId: text("run_id")
      .notNull()
      .references(() => heartbeatRuns.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    seq: integer("seq").notNull(),
    eventType: text("event_type").notNull(),
    stream: text("stream", { enum: ["system", "stdout", "stderr"] }),
    level: text("level", { enum: ["info", "warn", "error"] }),
    color: text("color"),
    message: text("message"),
    payload: text("payload", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_heartbeat_run_events_run").on(table.runId),
    index("idx_heartbeat_run_events_run_seq").on(table.runId, table.seq),
  ],
);

export const runLogs = sqliteTable(
  "run_logs",
  {
    id: id(),
    runId: text("run_id")
      .notNull()
      .references(() => heartbeatRuns.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    level: text("level").notNull(),
    message: text("message").notNull(),
    data: text("data", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (table) => [index("idx_run_logs_run").on(table.runId)],
);

// ---------------------------------------------------------------------------
// §10  Costs
// ---------------------------------------------------------------------------

export const costEvents = sqliteTable(
  "cost_events",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    issueId: text("issue_id"),
    projectId: text("project_id"),
    goalId: text("goal_id"),
    heartbeatRunId: text("heartbeat_run_id"),
    billingCode: text("billing_code"),
    provider: text("provider").notNull(),
    biller: text("biller").notNull(),
    billingType: text("billing_type").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costCents: real("cost_cents").notNull().default(0),
    occurredAt: integer("occurred_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_cost_events_company").on(table.companyId),
    index("idx_cost_events_agent").on(table.agentId),
    index("idx_cost_events_occurred").on(table.companyId, table.occurredAt),
    index("idx_cost_events_run").on(table.heartbeatRunId),
  ],
);

export const financeEvents = sqliteTable(
  "finance_events",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    agentId: text("agent_id"),
    issueId: text("issue_id"),
    projectId: text("project_id"),
    goalId: text("goal_id"),
    heartbeatRunId: text("heartbeat_run_id"),
    costEventId: text("cost_event_id"),
    billingCode: text("billing_code"),
    description: text("description"),
    eventKind: text("event_kind").notNull(),
    direction: text("direction", { enum: ["debit", "credit"] }).notNull(),
    biller: text("biller").notNull(),
    provider: text("provider"),
    executionAdapterType: text("execution_adapter_type"),
    pricingTier: text("pricing_tier"),
    region: text("region"),
    model: text("model"),
    quantity: real("quantity"),
    unit: text("unit"),
    amountCents: real("amount_cents").notNull(),
    currency: text("currency").notNull().default("USD"),
    estimated: integer("estimated", { mode: "boolean" }).notNull().default(false),
    externalInvoiceId: text("external_invoice_id"),
    metadataJson: text("metadata_json", { mode: "json" }).$type<Record<string, unknown>>(),
    occurredAt: integer("occurred_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_finance_events_company").on(table.companyId),
    index("idx_finance_events_occurred").on(table.companyId, table.occurredAt),
  ],
);

export const budgetPolicies = sqliteTable(
  "budget_policies",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    scopeType: text("scope_type", { enum: ["company", "agent", "project"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    metric: text("metric", { enum: ["billed_cents"] })
      .notNull()
      .default("billed_cents"),
    windowKind: text("window_kind", { enum: ["calendar_month_utc", "lifetime"] })
      .notNull()
      .default("calendar_month_utc"),
    amount: real("amount").notNull(),
    warnPercent: real("warn_percent").notNull().default(80),
    hardStopEnabled: integer("hard_stop_enabled", { mode: "boolean" }).notNull().default(false),
    notifyEnabled: integer("notify_enabled", { mode: "boolean" }).notNull().default(true),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdByUserId: text("created_by_user_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_budget_policies_company").on(table.companyId),
    index("idx_budget_policies_scope").on(table.scopeType, table.scopeId),
  ],
);

export const budgetIncidents = sqliteTable(
  "budget_incidents",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    policyId: text("policy_id")
      .notNull()
      .references(() => budgetPolicies.id),
    scopeType: text("scope_type", { enum: ["company", "agent", "project"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    scopeName: text("scope_name").notNull(),
    metric: text("metric").notNull(),
    windowKind: text("window_kind").notNull(),
    windowStart: integer("window_start", { mode: "timestamp" }).notNull(),
    windowEnd: integer("window_end", { mode: "timestamp" }).notNull(),
    thresholdType: text("threshold_type", { enum: ["soft", "hard"] }).notNull(),
    amountLimit: real("amount_limit").notNull(),
    amountObserved: real("amount_observed").notNull(),
    status: text("status", { enum: ["open", "resolved", "dismissed"] })
      .notNull()
      .default("open"),
    approvalId: text("approval_id"),
    approvalStatus: text("approval_status"),
    resolvedAt: integer("resolved_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_budget_incidents_company").on(table.companyId),
    index("idx_budget_incidents_policy").on(table.policyId),
    index("idx_budget_incidents_status").on(table.companyId, table.status),
  ],
);

// ---------------------------------------------------------------------------
// §11  Routines
// ---------------------------------------------------------------------------

export const routines = sqliteTable(
  "routines",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    projectId: text("project_id"),
    goalId: text("goal_id"),
    parentIssueId: text("parent_issue_id"),
    title: text("title").notNull(),
    description: text("description"),
    assigneeAgentId: text("assignee_agent_id"),
    priority: text("priority").notNull().default("medium"),
    status: text("status", { enum: ["active", "paused", "archived"] })
      .notNull()
      .default("active"),
    concurrencyPolicy: text("concurrency_policy", {
      enum: ["coalesce_if_active", "always_enqueue", "skip_if_active"],
    })
      .notNull()
      .default("coalesce_if_active"),
    catchUpPolicy: text("catch_up_policy", {
      enum: ["skip_missed", "enqueue_missed_with_cap"],
    })
      .notNull()
      .default("skip_missed"),
    variables: text("variables", { mode: "json" }).$type<unknown[]>(),
    createdByAgentId: text("created_by_agent_id"),
    createdByUserId: text("created_by_user_id"),
    updatedByAgentId: text("updated_by_agent_id"),
    updatedByUserId: text("updated_by_user_id"),
    lastTriggeredAt: integer("last_triggered_at", { mode: "timestamp" }),
    lastEnqueuedAt: integer("last_enqueued_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("idx_routines_company").on(table.companyId)],
);

export const routineTriggers = sqliteTable(
  "routine_triggers",
  {
    id: id(),
    routineId: text("routine_id")
      .notNull()
      .references(() => routines.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    kind: text("kind", { enum: ["schedule", "webhook", "api"] }).notNull(),
    label: text("label"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    cronExpression: text("cron_expression"),
    timezone: text("timezone"),
    nextRunAt: integer("next_run_at", { mode: "timestamp" }),
    lastFiredAt: integer("last_fired_at", { mode: "timestamp" }),
    publicId: text("public_id"),
    secretId: text("secret_id"),
    signingMode: text("signing_mode", {
      enum: ["bearer", "hmac_sha256", "github_hmac", "none"],
    }),
    replayWindowSec: integer("replay_window_sec"),
    lastRotatedAt: integer("last_rotated_at", { mode: "timestamp" }),
    lastResult: text("last_result"),
    createdByAgentId: text("created_by_agent_id"),
    createdByUserId: text("created_by_user_id"),
    updatedByAgentId: text("updated_by_agent_id"),
    updatedByUserId: text("updated_by_user_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_routine_triggers_routine").on(table.routineId),
    uniqueIndex("idx_routine_triggers_public_id").on(table.publicId),
  ],
);

export const routineRuns = sqliteTable(
  "routine_runs",
  {
    id: id(),
    routineId: text("routine_id")
      .notNull()
      .references(() => routines.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    triggerId: text("trigger_id"),
    source: text("source").notNull(),
    status: text("status", {
      enum: ["received", "coalesced", "skipped", "issue_created", "completed", "failed"],
    })
      .notNull()
      .default("received"),
    triggeredAt: integer("triggered_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    idempotencyKey: text("idempotency_key"),
    triggerPayload: text("trigger_payload", { mode: "json" }).$type<Record<string, unknown>>(),
    linkedIssueId: text("linked_issue_id"),
    coalescedIntoRunId: text("coalesced_into_run_id"),
    failureReason: text("failure_reason"),
    completedAt: integer("completed_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_routine_runs_routine").on(table.routineId),
    index("idx_routine_runs_company").on(table.companyId),
    index("idx_routine_runs_idempotency").on(table.routineId, table.idempotencyKey),
  ],
);

// ---------------------------------------------------------------------------
// §12  Approvals
// ---------------------------------------------------------------------------

export const approvals = sqliteTable(
  "approvals",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    type: text("type", {
      enum: [
        "hire_agent",
        "approve_ceo_strategy",
        "budget_override_required",
        "request_board_approval",
      ],
    }).notNull(),
    requestedByAgentId: text("requested_by_agent_id"),
    requestedByUserId: text("requested_by_user_id"),
    status: text("status", {
      enum: ["pending", "revision_requested", "approved", "rejected", "cancelled"],
    })
      .notNull()
      .default("pending"),
    payload: text("payload", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    decisionNote: text("decision_note"),
    decidedByUserId: text("decided_by_user_id"),
    decidedAt: integer("decided_at", { mode: "timestamp" }),
    linkedIssueId: text("linked_issue_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_approvals_company").on(table.companyId),
    index("idx_approvals_status").on(table.companyId, table.status),
  ],
);

export const approvalComments = sqliteTable(
  "approval_comments",
  {
    id: id(),
    approvalId: text("approval_id")
      .notNull()
      .references(() => approvals.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    authorAgentId: text("author_agent_id"),
    authorUserId: text("author_user_id"),
    body: text("body").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("idx_approval_comments_approval").on(table.approvalId)],
);

// ---------------------------------------------------------------------------
// §13  Assets
// ---------------------------------------------------------------------------

export const assets = sqliteTable(
  "assets",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    provider: text("provider").notNull(),
    objectKey: text("object_key").notNull(),
    contentType: text("content_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    originalFilename: text("original_filename"),
    createdByAgentId: text("created_by_agent_id"),
    createdByUserId: text("created_by_user_id"),
    contentPath: text("content_path").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_assets_company").on(table.companyId),
    uniqueIndex("idx_assets_object_key").on(table.provider, table.objectKey),
  ],
);

// ---------------------------------------------------------------------------
// §14  Secrets
// ---------------------------------------------------------------------------

export const companySecrets = sqliteTable(
  "company_secrets",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    name: text("name").notNull(),
    provider: text("provider", {
      enum: ["local_encrypted", "aws_secrets_manager", "gcp_secret_manager", "vault"],
    }).notNull(),
    externalRef: text("external_ref"),
    latestVersion: integer("latest_version").notNull().default(0),
    description: text("description"),
    createdByAgentId: text("created_by_agent_id"),
    createdByUserId: text("created_by_user_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_company_secrets_company").on(table.companyId),
    uniqueIndex("idx_company_secrets_company_name").on(table.companyId, table.name),
  ],
);

export const secretVersions = sqliteTable(
  "secret_versions",
  {
    id: id(),
    secretId: text("secret_id")
      .notNull()
      .references(() => companySecrets.id),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    encryptedValue: text("encrypted_value").notNull(),
    fingerprint: text("fingerprint").notNull(),
    version: integer("version").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_secret_versions_secret").on(table.secretId),
    uniqueIndex("idx_secret_versions_unique").on(table.secretId, table.version),
  ],
);

// ---------------------------------------------------------------------------
// §15  Skills
// ---------------------------------------------------------------------------

export const companySkills = sqliteTable(
  "company_skills",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    key: text("key").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    markdown: text("markdown").notNull().default(""),
    sourceType: text("source_type").notNull(),
    sourceLocator: text("source_locator"),
    sourceRef: text("source_ref"),
    trustLevel: text("trust_level", {
      enum: ["markdown_only", "assets", "scripts_executables"],
    })
      .notNull()
      .default("markdown_only"),
    compatibility: text("compatibility", {
      enum: ["compatible", "unknown", "invalid"],
    })
      .notNull()
      .default("unknown"),
    fileInventory: text("file_inventory", { mode: "json" }).$type<unknown[]>(),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_company_skills_company").on(table.companyId),
    uniqueIndex("idx_company_skills_company_key").on(table.companyId, table.key),
    uniqueIndex("idx_company_skills_company_slug").on(table.companyId, table.slug),
  ],
);

// ---------------------------------------------------------------------------
// §16  Plugins
// ---------------------------------------------------------------------------

export const plugins = sqliteTable(
  "plugins",
  {
    id: id(),
    pluginKey: text("plugin_key").notNull().unique(),
    packageName: text("package_name").notNull(),
    version: text("version").notNull(),
    apiVersion: integer("api_version").notNull(),
    categories: text("categories", { mode: "json" }).$type<string[]>(),
    manifestJson: text("manifest_json", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    status: text("status", {
      enum: ["installed", "ready", "disabled", "error", "upgrade_pending", "uninstalled"],
    })
      .notNull()
      .default("installed"),
    installOrder: integer("install_order"),
    packagePath: text("package_path"),
    lastError: text("last_error"),
    installedAt: integer("installed_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("idx_plugins_plugin_key").on(table.pluginKey)],
);

export const pluginConfigs = sqliteTable("plugin_configs", {
  id: id(),
  pluginId: text("plugin_id")
    .notNull()
    .references(() => plugins.id)
    .unique(),
  configJson: text("config_json", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
  lastError: text("last_error"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const pluginState = sqliteTable(
  "plugin_state",
  {
    id: id(),
    pluginId: text("plugin_id")
      .notNull()
      .references(() => plugins.id),
    scopeKind: text("scope_kind").notNull(),
    scopeId: text("scope_id"),
    namespace: text("namespace").notNull().default("default"),
    stateKey: text("state_key").notNull(),
    valueJson: text("value_json", { mode: "json" }),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("idx_plugin_state_unique").on(
      table.pluginId,
      table.scopeKind,
      table.scopeId,
      table.namespace,
      table.stateKey,
    ),
  ],
);

export const pluginJobs = sqliteTable(
  "plugin_jobs",
  {
    id: id(),
    pluginId: text("plugin_id")
      .notNull()
      .references(() => plugins.id),
    jobKey: text("job_key").notNull(),
    schedule: text("schedule").notNull(),
    status: text("status", { enum: ["active", "paused", "failed"] })
      .notNull()
      .default("active"),
    lastRunAt: integer("last_run_at", { mode: "timestamp" }),
    nextRunAt: integer("next_run_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("idx_plugin_jobs_unique").on(table.pluginId, table.jobKey),
  ],
);

export const pluginJobRuns = sqliteTable(
  "plugin_job_runs",
  {
    id: id(),
    jobId: text("job_id")
      .notNull()
      .references(() => pluginJobs.id),
    pluginId: text("plugin_id")
      .notNull()
      .references(() => plugins.id),
    trigger: text("trigger", { enum: ["schedule", "manual", "retry"] }).notNull(),
    status: text("status", {
      enum: ["pending", "queued", "running", "succeeded", "failed", "cancelled"],
    })
      .notNull()
      .default("pending"),
    durationMs: integer("duration_ms"),
    error: text("error"),
    logs: text("logs", { mode: "json" }).$type<string[]>(),
    startedAt: integer("started_at", { mode: "timestamp" }),
    finishedAt: integer("finished_at", { mode: "timestamp" }),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_plugin_job_runs_job").on(table.jobId),
    index("idx_plugin_job_runs_plugin").on(table.pluginId),
  ],
);

export const pluginWebhookDeliveries = sqliteTable(
  "plugin_webhook_deliveries",
  {
    id: id(),
    pluginId: text("plugin_id")
      .notNull()
      .references(() => plugins.id),
    webhookKey: text("webhook_key").notNull(),
    externalId: text("external_id"),
    status: text("status", { enum: ["pending", "success", "failed"] })
      .notNull()
      .default("pending"),
    durationMs: integer("duration_ms"),
    error: text("error"),
    payload: text("payload", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    headers: text("headers", { mode: "json" }).notNull().$type<Record<string, string>>(),
    startedAt: integer("started_at", { mode: "timestamp" }),
    finishedAt: integer("finished_at", { mode: "timestamp" }),
    createdAt: createdAt(),
  },
  (table) => [index("idx_plugin_webhook_deliveries_plugin").on(table.pluginId)],
);

export const pluginUiSlots = sqliteTable(
  "plugin_ui_slots",
  {
    id: id(),
    pluginId: text("plugin_id")
      .notNull()
      .references(() => plugins.id),
    slotType: text("slot_type").notNull(),
    slotId: text("slot_id").notNull(),
    displayName: text("display_name").notNull(),
    exportName: text("export_name").notNull(),
    entityTypes: text("entity_types", { mode: "json" }).$type<string[]>(),
    routePath: text("route_path"),
    order: integer("order"),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_plugin_ui_slots_plugin").on(table.pluginId),
    uniqueIndex("idx_plugin_ui_slots_unique").on(table.pluginId, table.slotId),
  ],
);

export const pluginEntities = sqliteTable(
  "plugin_entities",
  {
    id: id(),
    pluginId: text("plugin_id")
      .notNull()
      .references(() => plugins.id),
    entityType: text("entity_type").notNull(),
    scopeKind: text("scope_kind").notNull(),
    scopeId: text("scope_id"),
    externalId: text("external_id"),
    title: text("title"),
    status: text("status"),
    data: text("data", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_plugin_entities_plugin").on(table.pluginId),
    index("idx_plugin_entities_type").on(table.pluginId, table.entityType),
    index("idx_plugin_entities_external").on(table.pluginId, table.externalId),
  ],
);

// ---------------------------------------------------------------------------
// §17  Feedback
// ---------------------------------------------------------------------------

export const feedbackVotes = sqliteTable(
  "feedback_votes",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    targetType: text("target_type", { enum: ["issue_comment", "issue_document_revision"] }).notNull(),
    targetId: text("target_id").notNull(),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => users.id),
    vote: text("vote", { enum: ["up", "down"] }).notNull(),
    reason: text("reason"),
    sharedWithLabs: integer("shared_with_labs", { mode: "boolean" }).notNull().default(false),
    sharedAt: integer("shared_at", { mode: "timestamp" }),
    consentVersion: text("consent_version"),
    redactionSummary: text("redaction_summary", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_feedback_votes_issue").on(table.issueId),
    index("idx_feedback_votes_company").on(table.companyId),
  ],
);

export const feedbackTraces = sqliteTable(
  "feedback_traces",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    feedbackVoteId: text("feedback_vote_id")
      .notNull()
      .references(() => feedbackVotes.id),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id),
    projectId: text("project_id"),
    issueIdentifier: text("issue_identifier"),
    issueTitle: text("issue_title").notNull(),
    authorUserId: text("author_user_id").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    vote: text("vote", { enum: ["up", "down"] }).notNull(),
    status: text("status", { enum: ["local_only", "pending", "sent", "failed"] })
      .notNull()
      .default("local_only"),
    destination: text("destination"),
    exportId: text("export_id"),
    consentVersion: text("consent_version"),
    schemaVersion: text("schema_version").notNull(),
    bundleVersion: text("bundle_version").notNull(),
    payloadVersion: text("payload_version").notNull(),
    payloadDigest: text("payload_digest"),
    payloadSnapshot: text("payload_snapshot", { mode: "json" }).$type<Record<string, unknown>>(),
    targetSummary: text("target_summary", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    redactionSummary: text("redaction_summary", { mode: "json" }).$type<Record<string, unknown>>(),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastAttemptedAt: integer("last_attempted_at", { mode: "timestamp" }),
    exportedAt: integer("exported_at", { mode: "timestamp" }),
    failureReason: text("failure_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_feedback_traces_company").on(table.companyId),
    index("idx_feedback_traces_vote").on(table.feedbackVoteId),
    index("idx_feedback_traces_status").on(table.status),
  ],
);

export const feedbackExports = sqliteTable(
  "feedback_exports",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    status: text("status", { enum: ["pending", "in_progress", "completed", "failed"] })
      .notNull()
      .default("pending"),
    bundleData: text("bundle_data", { mode: "json" }).$type<Record<string, unknown>>(),
    error: text("error"),
    createdAt: createdAt(),
    completedAt: integer("completed_at", { mode: "timestamp" }),
  },
  (table) => [index("idx_feedback_exports_company").on(table.companyId)],
);

// ---------------------------------------------------------------------------
// §18  Activity
// ---------------------------------------------------------------------------

export const activityEvents = sqliteTable(
  "activity_events",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    actorType: text("actor_type", { enum: ["agent", "user", "system"] }).notNull(),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    agentId: text("agent_id"),
    runId: text("run_id"),
    details: text("details", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (table) => [
    index("idx_activity_events_company").on(table.companyId),
    index("idx_activity_events_entity").on(table.entityType, table.entityId),
    index("idx_activity_events_created").on(table.companyId, table.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// §19  Execution Workspaces
// ---------------------------------------------------------------------------

export const executionWorkspaces = sqliteTable(
  "execution_workspaces",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    projectWorkspaceId: text("project_workspace_id"),
    sourceIssueId: text("source_issue_id"),
    mode: text("mode").notNull(),
    strategyType: text("strategy_type").notNull(),
    name: text("name").notNull(),
    status: text("status", {
      enum: ["active", "idle", "in_review", "archived", "cleanup_failed"],
    })
      .notNull()
      .default("active"),
    cwd: text("cwd"),
    repoUrl: text("repo_url"),
    baseRef: text("base_ref"),
    branchName: text("branch_name"),
    providerType: text("provider_type").notNull(),
    providerRef: text("provider_ref"),
    derivedFromExecutionWorkspaceId: text("derived_from_execution_workspace_id"),
    lastUsedAt: integer("last_used_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    openedAt: integer("opened_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    closedAt: integer("closed_at", { mode: "timestamp" }),
    cleanupEligibleAt: integer("cleanup_eligible_at", { mode: "timestamp" }),
    cleanupReason: text("cleanup_reason"),
    config: text("config", { mode: "json" }).$type<Record<string, unknown>>(),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_execution_workspaces_company").on(table.companyId),
    index("idx_execution_workspaces_project").on(table.projectId),
    index("idx_execution_workspaces_status").on(table.companyId, table.status),
  ],
);

export const workspaceOperations = sqliteTable(
  "workspace_operations",
  {
    id: id(),
    companyId: text("company_id")
      .notNull()
      .references(() => companies.id),
    executionWorkspaceId: text("execution_workspace_id"),
    heartbeatRunId: text("heartbeat_run_id"),
    phase: text("phase", {
      enum: [
        "worktree_prepare",
        "workspace_provision",
        "workspace_teardown",
        "worktree_cleanup",
      ],
    }).notNull(),
    command: text("command"),
    cwd: text("cwd"),
    status: text("status", {
      enum: ["running", "succeeded", "failed", "skipped"],
    })
      .notNull()
      .default("running"),
    exitCode: integer("exit_code"),
    logStore: text("log_store"),
    logRef: text("log_ref"),
    logBytes: integer("log_bytes"),
    logSha256: text("log_sha256"),
    logCompressed: integer("log_compressed", { mode: "boolean" }).notNull().default(false),
    stdoutExcerpt: text("stdout_excerpt"),
    stderrExcerpt: text("stderr_excerpt"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, unknown>>(),
    startedAt: integer("started_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    finishedAt: integer("finished_at", { mode: "timestamp" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("idx_workspace_operations_workspace").on(table.executionWorkspaceId),
    index("idx_workspace_operations_company").on(table.companyId),
  ],
);
