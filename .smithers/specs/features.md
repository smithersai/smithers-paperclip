# Paperclip Feature Inventory

> Last commit: `5e76dfe9202adfbcd219fd1584980abcecd0ddf2`

```ts
export const FeatureGroups = {
  AGENT_MANAGEMENT: [
    "AGENT_CREATION_AND_HIRING",
    "AGENT_HIRE_WITH_APPROVAL_GATE",
    "AGENT_ROLE_TYPES",                     // ceo, cto, cmo, cfo, engineer, designer, pm, qa, devops, researcher, general
    "AGENT_STATUS_STATE_MACHINE",           // active, paused, idle, running, error, pending_approval, terminated
    "AGENT_ICON_SELECTION",                 // 40+ icon names
    "AGENT_CONFIGURATION_MANAGEMENT",
    "AGENT_ADAPTER_TYPE_SELECTION",         // process, http, claude_local, codex_local, gemini_local, opencode_local, pi_local, cursor, openclaw_gateway
    "AGENT_ADAPTER_CONFIG_SECRETS_NORMALIZATION",
    "AGENT_INSTRUCTIONS_BUNDLE_MANAGEMENT",
    "AGENT_INSTRUCTIONS_MANAGED_MODE",      // ~/.paperclip/companies/{cid}/agents/{aid}/instructions/
    "AGENT_INSTRUCTIONS_EXTERNAL_MODE",     // user-provided absolute path
    "AGENT_INSTRUCTIONS_LEGACY_MIGRATION",
    "AGENT_SKILL_SYNC_PREFERENCES",
    "AGENT_SKILL_ASSIGNMENT_BY_ADAPTER",
    "AGENT_API_KEY_GENERATION",             // pcp_ prefixed, SHA256 hashed
    "AGENT_TASK_SESSION_MANAGEMENT",
    "AGENT_TASK_COMPLETION_TRACKING",
    "AGENT_RESET_RESTART",
    "AGENT_PAUSE_RESUME_TERMINATE",
    "AGENT_INBOX_FILTERING",
    "AGENT_WAKEUP_REQUESTS",
    "AGENT_TELEMETRY_TRACKING",
    "AGENT_DEFAULT_INSTRUCTIONS_BUNDLING",
    "AGENT_INSTRUCTION_FILE_IMPORT",
    "AGENT_CONFIGURATION_REVISIONS",
    "AGENT_CONFIG_REVISION_ROLLBACK",
    "AGENT_CONFIG_REVISION_DEDUPLICATION",
    "AGENT_RUNTIME_STATE_TRACKING",
    "AGENT_CLAUDE_LOGIN_SETUP",
    "AGENT_HEARTBEAT_MANUAL_INVOKE",
    "AGENT_PERMISSIONS_MANAGEMENT",
    "AGENT_ROLE_BASED_PERMISSION_DEFAULTS", // CEO gets canCreateAgents, others don't
    "AGENT_DEFAULT_TASK_ASSIGNMENT_GRANT",
    "AGENT_BUDGET_ASSIGNMENT",
    "AGENT_MONTHLY_SPEND_TRACKING",
    "AGENT_SHORTNAME_COLLISION_DETECTION",
    "AGENT_HIERARCHY_REPORTS_TO",
    "AGENT_HIERARCHY_CYCLE_PREVENTION",
  ],

  ISSUE_MANAGEMENT: [
    "ISSUE_CREATION_AND_RETRIEVAL",
    "ISSUE_UPDATE_PATCHING",
    "ISSUE_STATUS_STATE_MACHINE",           // backlog, todo, in_progress, in_review, blocked, done, cancelled — with side effects (startedAt, completedAt, cancelledAt)
    "ISSUE_PRIORITY_LEVELS",                // critical, high, medium, low
    "ISSUE_IDENTIFIER_PREFIX_NUMBERING",    // PAP-42 auto-increment per company
    "ISSUE_SUB_TASKS",                      // parentId, requestDepth for nested decomposition
    "ISSUE_CHECKOUT_WITH_ASSIGNEE_WAKEUP",
    "ISSUE_CHECKOUT_PROJECT_PAUSE_VALIDATION",
    "ISSUE_RELEASE",
    "ISSUE_COMMENTING_SYSTEM",
    "ISSUE_COMMENT_REOPEN",                 // reopen closed issue via comment
    "ISSUE_BOARD_INTERRUPT",                // cancel active run from board
    "ISSUE_ATTACHMENT_MANAGEMENT",
    "ISSUE_DOCUMENT_VERSIONING_AND_RESTORATION",
    "ISSUE_DOCUMENT_CONFLICT_DETECTION",    // baseRevisionId optimistic locking
    "ISSUE_DOCUMENT_KEY_NORMALIZATION",
    "ISSUE_WORK_PRODUCTS",
    "ISSUE_WORK_PRODUCT_TYPES",             // preview_url, runtime_service, pull_request, branch, commit, artifact, document
    "ISSUE_WORK_PRODUCT_PROVIDERS",         // paperclip, github, vercel, s3, custom
    "ISSUE_WORK_PRODUCT_REVIEW_STATES",     // none, needs_board_review, approved, changes_requested
    "ISSUE_WORK_PRODUCT_HEALTH_STATUS",     // unknown, healthy, unhealthy
    "ISSUE_WORK_PRODUCT_PRIMARY_DESIGNATION",
    "ISSUE_LABEL_MANAGEMENT",
    "ISSUE_APPROVAL_LINKING",
    "ISSUE_GOAL_ASSOCIATION",
    "ISSUE_GOAL_FALLBACK_FROM_PROJECT",
    "ISSUE_RELATIONS_BLOCKS",
    "ISSUE_EXECUTION_POLICY_MULTI_STAGE",   // mode: normal|auto, stages: review|approval, participants
    "ISSUE_EXECUTION_DECISIONS_AND_TRANSITIONS",
    "ISSUE_EXECUTION_PARTICIPANT_ROTATION",
    "ISSUE_EXECUTION_RETURN_ASSIGNEE",
    "ISSUE_EXECUTION_CONTEXT",
    "ISSUE_EXECUTION_WORKSPACE_PREFERENCE",
    "ISSUE_EXECUTION_WORKSPACE_INHERITANCE",
    "ISSUE_INTERRUPTION",
    "ISSUE_FEEDBACK_COLLECTION",
    "ISSUE_ACTIVITY_LOGGING",
    "ISSUE_RUN_TRANSCRIPT_MANAGEMENT",
    "ISSUE_WORKSPACE_ISOLATION_ENFORCEMENT",
    "ISSUE_READ_UNREAD_TRACKING",
    "ISSUE_INBOX_ARCHIVE_UNARCHIVE",
    "ISSUE_ORIGIN_TRACKING",               // manual, routine_execution
    "ISSUE_BILLING_CODE",
    "ISSUE_ASSIGNEE_ADAPTER_OVERRIDES",
    "ISSUE_LIVE_RUNS",
    "ISSUE_ACTIVE_RUN",
    "ISSUE_ANCESTOR_TRACKING",
  ],

  COMPANY_AND_ORGANIZATION: [
    "COMPANY_CREATION_AND_MANAGEMENT",
    "COMPANY_STATUS_MACHINE",               // active, paused, archived — pauseReason: manual|budget|system
    "COMPANY_STATISTICS",
    "COMPANY_BRANDING",                     // brandColor, CEO-only updates
    "COMPANY_LOGO_MANAGEMENT",
    "COMPANY_MEMBER_MANAGEMENT",
    "COMPANY_MEMBERSHIP_ROLES",             // owner, admin, member
    "COMPANY_MEMBER_DEPROVISIONING",
    "COMPANY_REQUIRE_BOARD_APPROVAL_FOR_AGENTS",
    "COMPANY_DATA_EXPORT",
    "COMPANY_DATA_EXPORT_SELECTIVE_INCLUDE", // company, agents, projects, issues, skills
    "COMPANY_DATA_IMPORT",
    "COMPANY_DATA_IMPORT_AGENT_SAFE_MODE",
    "COMPANY_IMPORT_PREVIEW",
    "COMPANY_IMPORT_COLLISION_STRATEGIES",   // rename, skip, replace
    "COMPANY_IMPORT_ROUTINE_PRESERVATION",
    "COMPANY_IMPORT_WORKSPACE_GIT_METADATA",
    "COMPANY_IMPORT_FROM_GITHUB",
    "COMPANY_SKILLS_REGISTRY",
    "COMPANY_ARCHIVAL_AND_DELETION",
    "COMPANY_CASCADING_DELETE",
    "COMPANY_FEEDBACK_SHARING_PREFERENCES",
    "COMPANY_FEEDBACK_SHARING_CONSENT_AUDIT", // consentAt, consentByUserId, termsVersion
    "COMPANY_FEEDBACK_TRACE_LISTING",
    "COMPANY_MULTI_WORKSPACE_MANAGEMENT",
    "COMPANY_ORG_CHART_VISUALIZATION",
    "COMPANY_SWITCHER",
    "COMPANY_ISSUE_PREFIX",                 // 3-letter prefix with conflict resolution
    "COMPANY_ISSUE_COUNTER_AUTO_INCREMENT",
    "COMPANY_MONTHLY_SPEND_TRACKING",
    "COMPANY_MONTHLY_BUDGET_WINDOW_UTC",
  ],

  PROJECT_AND_WORKSPACE: [
    "PROJECT_CREATION_AND_CRUD",
    "PROJECT_STATUS_MACHINE",               // backlog, planned, in_progress, completed, cancelled
    "PROJECT_LEAD_AGENT",
    "PROJECT_TARGET_DATE",
    "PROJECT_COLOR_PALETTE",                // 10 colors
    "PROJECT_GOAL_ASSOCIATION",
    "PROJECT_ENV_CONFIG_WITH_SECRET_REFS",
    "PROJECT_WORKSPACE_CREATION",
    "PROJECT_WORKSPACE_SOURCE_TYPES",       // local_path, git_repo, remote_managed, non_git_path
    "PROJECT_WORKSPACE_PRIMARY_DESIGNATION",
    "PROJECT_WORKSPACE_SHARED_KEY",
    "PROJECT_WORKSPACE_ISOLATION_POLICY",
    "PROJECT_WORKSPACE_GIT_CONFIG",
    "PROJECT_WORKSPACE_SETUP_CLEANUP_COMMANDS",
    "PROJECT_CODEBASE_ORIGIN_DETECTION",    // local_folder vs managed_checkout
    "PROJECT_REPO_NAME_INFERENCE",
    "EXECUTION_WORKSPACE_CREATION",
    "EXECUTION_WORKSPACE_STATUS_TRACKING",  // active, idle, in_review, archived, cleanup_failed
    "EXECUTION_WORKSPACE_RUNTIME_CONTROL",
    "EXECUTION_WORKSPACE_PROVIDER_STRATEGIES", // project_primary, git_worktree, adapter_managed, cloud_sandbox
    "EXECUTION_WORKSPACE_MODES",            // inherit, shared_workspace, isolated_workspace, operator_branch, reuse_existing
    "WORKSPACE_RUNTIME_SERVICES",           // long-running services with health tracking
    "WORKSPACE_OPERATIONS_AUDIT_LOG",
    "WORKSPACE_OPERATION_LOG_RETRIEVAL",
    "WORKSPACE_OPERATION_QUEUE",
    "WORKSPACE_REUSE_ELIGIBILITY",
    "WORKSPACE_CLOSE_READINESS_CHECKS",     // git state, linked issues, runtime services, cleanup actions
    "WORKSPACE_DESTRUCTIVE_CLOSE",
    "WORKSPACE_ARTIFACT_CLEANUP",
    "WORKSPACE_CONFIGURATION_PERSISTENCE",
    "WORKSPACE_ENV_VAR_MANAGEMENT",
    "LOCAL_SERVICE_SUPERVISOR",
  ],

  ROUTINES_AND_SCHEDULING: [
    "ROUTINE_CREATION_WITH_SCHEDULES",
    "ROUTINE_CRON_EXPRESSION_SCHEDULING",
    "ROUTINE_TIMEZONE_SUPPORT",
    "ROUTINE_TRIGGER_TYPES",                // schedule, webhook, api
    "ROUTINE_TRIGGER_WEBHOOK_GENERATION",
    "ROUTINE_TRIGGER_SIGNING_MODES",        // bearer, hmac_sha256, github_hmac, none
    "ROUTINE_AGENT_ASSIGNMENT",
    "ROUTINE_CONCURRENCY_POLICIES",         // coalesce_if_active, always_enqueue, skip_if_active
    "ROUTINE_CATCH_UP_POLICIES",            // skip_missed, enqueue_missed_with_cap
    "ROUTINE_RUN_COALESCING",               // merge overlapping runs
    "ROUTINE_IDEMPOTENCY_KEY",              // webhook deduplication
    "ROUTINE_VARIABLE_TYPES",               // text, textarea, number, boolean, select
    "ROUTINE_VARIABLE_INTERPOLATION",
    "ROUTINE_PAUSE_RESUME",
    "ROUTINE_TRIGGER_SECRET_ROTATION",
    "ROUTINE_RUN_HISTORY",                  // received, coalesced, skipped, issue_created, completed, failed
    "ROUTINE_RUN_LINKED_ISSUE",
    "ROUTINE_WEBHOOK_DELIVERY",
    "ROUTINE_PUBLIC_WEBHOOK_FIRE",
    "ROUTINE_BULK_DISABLE",
  ],

  AUTH_AND_ACCESS_CONTROL: [
    "BOARD_AUTHENTICATION_BETTER_AUTH",     // email/password, OAuth, sessions
    "BOARD_AUTHENTICATION_DEPLOYMENT_MODES", // local_trusted vs authenticated
    "BOARD_AUTHENTICATION_TRUSTED_ORIGINS",
    "BOARD_API_KEYS",
    "CLI_AUTHENTICATION_CHALLENGE_RESPONSE",
    "INVITE_TOKEN_GENERATION",              // pcp_invite_ prefix, SHA256 hash, collision retry, 10-min TTL
    "INVITE_TYPES",                         // company_join, bootstrap_ceo
    "INVITE_ALLOWED_JOIN_TYPES",            // human, agent, both
    "INVITE_BASED_USER_ONBOARDING",
    "INVITE_ONBOARDING_INFO_ENDPOINT",
    "INVITE_DEFAULTS_MERGING",              // message, OpenClaw gateway auth injection
    "COMPANY_JOIN_REQUESTS",
    "COMPANY_JOIN_REQUEST_APPROVAL_REJECTION",
    "COMPANY_JOIN_REQUEST_AGENT_CREATION",  // creates agent from approved join request
    "COMPANY_JOIN_REQUEST_API_KEY_CLAIM",   // 7-day TTL claim secret
    "MEMBER_PERMISSION_MANAGEMENT_RBAC",
    "PERMISSION_KEYS",                      // agents:create, users:invite, users:manage_permissions, tasks:assign, tasks:assign_scope, joins:approve
    "PRINCIPAL_PERMISSION_GRANTS",          // scoped grants (e.g., project-scoped task assignment)
    "BOARD_CLAIM_OWNERSHIP_VERIFICATION",
    "BOARD_CLAIM_TOKEN_GENERATION",
    "AGENT_JWT_AND_API_KEY_AUTH",
    "COMPANY_MEMBER_ACCESS_SCOPING",
    "INSTANCE_USER_ROLES",                  // instance_admin promotion
    "ADMIN_USER_COMPANY_ACCESS_MANAGEMENT",
    "SESSION_REVOCATION",
    "INVITE_LINK_GENERATION_WITH_TTL",
    "INVITE_REVOCATION",
    "SKILLS_AVAILABILITY_ENDPOINT",
    "SKILLS_INDEX_ENDPOINT",
  ],

  INSTANCE_SETTINGS: [
    "INSTANCE_SETTINGS_CRUD",
    "FEEDBACK_DATA_SHARING_DEFAULTS",
    "TELEMETRY_COLLECTION_CONFIG",
    "FEATURE_FLAG_MANAGEMENT",
    "LLM_ADAPTER_SELECTION",
    "STORAGE_PROVIDER_CONFIGURATION",
    "DATABASE_CONFIGURATION",
    "SECRETS_MANAGEMENT_PROVIDER_SELECTION",
    "LOGGING_CONFIGURATION",
    "SERVER_BINDING_CONFIGURATION",
    "DEPLOYMENT_MODE_CONFIGURATION",
    "DEPLOYMENT_EXPOSURE_CONFIGURATION",
    "ALLOWED_HOSTNAME_MANAGEMENT",
    "ENVIRONMENT_VARIABLE_EXPORT",
    "CONFIG_SCHEMA_VALIDATION",
  ],

  SECRETS_MANAGEMENT: [
    "COMPANY_SECRET_CREATION_AND_MANAGEMENT",
    "SECRET_VERSIONING_AND_ROTATION",
    "SECRET_VALUE_FINGERPRINT",             // SHA256 for change detection
    "LOCAL_ENCRYPTED_SECRET_STORAGE",       // AES-256 in-database
    "EXTERNAL_SECRET_PROVIDER_SUPPORT",     // aws_secrets_manager, gcp_secret_manager, vault
    "SECRET_ENV_BINDING_TYPES",             // plain value vs secret_ref with version
    "SECRET_SENSITIVE_KEY_AUTO_DETECTION",   // regex pattern matching API keys, tokens, passwords
    "STRICT_SECRETS_MODE_ENFORCEMENT",      // sensitive vars must reference secrets
    "SECRET_RESOLVE_FOR_RUNTIME",           // expand all env bindings for execution
    "SECRET_KEY_DERIVATION",
    "WORKFLOW_SECRET_REDACTION",
  ],

  PLUGIN_MANAGEMENT: [
    "PLUGIN_INSTALLATION_NPM_AND_LOCAL",
    "PLUGIN_UNINSTALLATION",
    "PLUGIN_STATUS_TRACKING",
    "PLUGIN_MANIFEST_VALIDATION",
    "PLUGIN_CAPABILITY_VALIDATION",
    "PLUGIN_CONFIG_CRUD",
    "PLUGIN_CONFIG_TEST",
    "PLUGIN_HEALTH_DIAGNOSTICS",
    "PLUGIN_LOG_RETRIEVAL",
    "PLUGIN_UPGRADE_DOWNGRADE",
    "PLUGIN_ENABLE_DISABLE",
    "PLUGIN_UI_SLOT_CONTRIBUTIONS",
    "PLUGIN_UI_STATIC_SERVING",
    "PLUGIN_LAUNCHERS",
    "PLUGIN_ENTITY_STORE",
    "PLUGIN_ENTITY_MAPPINGS",
    "PLUGIN_STATE_PERSISTENCE",
    "PLUGIN_COMPANY_SETTINGS",
    "PLUGIN_EXAMPLES_LISTING",
    "PLUGIN_DASHBOARD_DATA",
    "PLUGIN_BRIDGE_DATA_RPC",
    "PLUGIN_BRIDGE_ACTION_RPC",
    "PLUGIN_BRIDGE_SSE_STREAMING",
    "PLUGIN_DATA_KEY_VALUE_STORE",
    "PLUGIN_ACTION_EXECUTION",
  ],

  PLUGIN_EXECUTION: [
    "PLUGIN_JOB_SCHEDULING",
    "PLUGIN_JOB_RUN_STATUS_TRACKING",
    "PLUGIN_JOB_LOG_CAPTURE",
    "PLUGIN_JOB_COORDINATION",
    "PLUGIN_JOB_MANUAL_TRIGGER",
    "PLUGIN_TOOL_DISPATCH",
    "PLUGIN_TOOL_REGISTRY",
    "PLUGIN_WORKER_POOL_MANAGEMENT",
    "PLUGIN_WORKER_AVAILABILITY_CHECK",
    "PLUGIN_SANDBOX_RUNTIME_ISOLATION",
    "PLUGIN_WEBHOOK_ENDPOINT_VALIDATION",   // declared in manifest
    "PLUGIN_WEBHOOK_DELIVERY_TRACKING",     // status, payload, headers, duration, requestId
    "PLUGIN_WEBHOOK_SIGNATURE_VERIFICATION",
    "PLUGIN_WEBHOOK_RAW_BODY_PRESERVATION",
    "PLUGIN_NPM_PACKAGE_NAME_SECURITY",     // blocks special chars
  ],

  PLUGIN_HOST_SERVICES: [
    "PLUGIN_HOST_RPC_COMMUNICATION",
    "PLUGIN_HOST_METHOD_EXPOSURE",
    "PLUGIN_HOST_CLIENT_HANDLER_REGISTRATION",
    "PLUGIN_EVENT_BUS_PUBSUB",
    "PLUGIN_STREAM_BUS",
    "PLUGIN_SECRETS_ACCESS_HANDLER",
    "PLUGIN_LOG_BUFFERING",
    "PLUGIN_LOG_RETENTION",
    "PLUGIN_RUNTIME_SANDBOX_ENFORCEMENT",
    "PLUGIN_DEV_WATCHER_HOT_RELOAD",
    "PLUGIN_HOST_LIFECYCLE_CLEANUP",
  ],

  PLUGIN_SDK_AND_EXAMPLES: [
    "PLUGIN_SDK_TYPESCRIPT",
    "PLUGIN_SCAFFOLDING_TOOL",
    "PLUGIN_HELLO_WORLD_EXAMPLE",
    "PLUGIN_AUTHORING_SMOKE_EXAMPLE",
    "PLUGIN_FILE_BROWSER_EXAMPLE",
    "PLUGIN_KITCHEN_SINK_EXAMPLE",
    "PLUGIN_MANIFEST_SPECIFICATION",
    "PLUGIN_UI_CONTRIBUTION_SYSTEM",
    "PLUGIN_RPC_FRAMEWORK",
  ],

  ADAPTER_MANAGEMENT: [
    "ADAPTER_LISTING_AND_DISCOVERY",
    "ADAPTER_INSTALLATION_AND_CONFIGURATION",
    "ADAPTER_UNINSTALLATION",
    "ADAPTER_REINSTALLATION",
    "ADAPTER_ENABLE_DISABLE",
    "ADAPTER_CONFIG_PATCHING",
    "ADAPTER_CONFIG_SCHEMA_ENDPOINT",
    "ADAPTER_OVERRIDE_HANDLING",
    "ADAPTER_RELOAD_REFRESH",
    "ADAPTER_MODEL_DETECTION",
    "ADAPTER_MODEL_LISTING",
    "ADAPTER_UI_PARSER_BUNDLE_SERVING",
  ],

  BUILTIN_ADAPTERS: [
    "ADAPTER_CLAUDE_ANTHROPIC",
    "ADAPTER_CODEX_OPENAI",
    "ADAPTER_CURSOR",
    "ADAPTER_GEMINI_GOOGLE",
    "ADAPTER_OPENCODE_LOCAL",
    "ADAPTER_PI_INFLECTION",
    "ADAPTER_OPENCLAW_GATEWAY",
    "ADAPTER_HTTP_GENERIC",
    "ADAPTER_PROCESS_LOCAL",
  ],

  BUDGETS_AND_COSTS: [
    "BUDGET_POLICY_CREATION",
    "BUDGET_SCOPE_TYPES",                   // company, agent, project
    "BUDGET_WINDOW_TYPES",                  // calendar_month_utc, lifetime
    "BUDGET_THRESHOLD_TYPES",               // soft (warning), hard (pause)
    "BUDGET_METRIC_TRACKING",
    "BUDGET_INCIDENT_DETECTION",
    "BUDGET_INCIDENT_RESOLUTION",
    "BUDGET_PAUSE_ENFORCEMENT",
    "COST_EVENT_RECORDING",
    "COST_EVENT_TOKEN_TRACKING",            // inputTokens, cachedInputTokens, outputTokens
    "COST_EVENT_ATTRIBUTION",               // company, agent, issue, project, goal, heartbeat run, billing code
    "BILLING_TYPES",                        // metered_api, subscription_included, subscription_overage, credits, fixed, unknown
    "SPENDING_OVERVIEW_AGGREGATION",
    "BUDGET_ALERT_DASHBOARD",
    "FINANCE_EVENT_TRACKING",
    "FINANCE_EVENT_KINDS",                  // inference_charge, platform_fee, credit_purchase, credit_refund, credit_expiry, byok_fee, gateway_overhead, etc.
    "FINANCE_EVENT_DEBIT_CREDIT_TRACKING",
    "FINANCE_EVENT_UNITS",                  // input_token, output_token, request, credit_usd, gb_month, etc.
    "COST_EVENT_CATEGORIZATION",
    "COST_BREAKDOWN_BY_AGENT",
    "COST_BREAKDOWN_BY_AGENT_MODEL",
    "COST_BREAKDOWN_BY_PROVIDER",
    "COST_BREAKDOWN_BY_BILLER",
    "COST_BREAKDOWN_BY_PROJECT",
    "SPEND_AGGREGATION_REPORTING",
    "PROVIDER_QUOTA_TRACKING",
    "QUOTA_WINDOW_MANAGEMENT",
  ],

  APPROVALS: [
    "APPROVAL_CREATION_AND_CRUD",
    "APPROVAL_TYPES",                       // hire_agent, approve_ceo_strategy, budget_override_required, request_board_approval
    "APPROVAL_STATUS_TRACKING",             // pending, revision_requested, approved, rejected, cancelled
    "APPROVAL_COMMENTS_AND_REVIEW_THREADS",
    "APPROVAL_PAYLOAD_WITH_SECRET_REDACTION",
    "APPROVAL_REVISION_REQUESTS",
    "APPROVAL_RESUBMISSION_WORKFLOW",
    "HIRE_AGENT_APPROVAL_FLOW",             // snapshot of config, adapter overrides, env, permissions
    "APPROVAL_NOTIFICATION_TRIGGERING",
    "APPROVAL_ACTIVITY_LOGGING",
  ],

  GOALS: [
    "GOAL_CREATION_AND_MANAGEMENT",
    "GOAL_LEVELS",                          // company, team, agent, task
    "GOAL_STATUS_MACHINE",                  // planned, active, achieved, cancelled
    "GOAL_AGENT_USER_ASSIGNMENT",
    "GOAL_PARENT_CHILD_HIERARCHY",
    "GOAL_FALLBACK_FOR_ISSUES",
    "GOAL_DEFAULT_COMPANY_GOAL_SELECTION",  // prefers active root, falls back
    "GOAL_TREE_VISUALIZATION",
    "GOAL_PROGRESS_TRACKING",
    "PROJECT_GOAL_LINKING",
  ],

  ACTIVITY_AND_AUDIT: [
    "ACTIVITY_EVENT_CREATION_AND_RETRIEVAL",
    "COMPREHENSIVE_AUDIT_TRAIL",
    "ACTIVITY_FILTERING",
    "ACTIVITY_AGGREGATION_AND_ANALYTICS",
    "ISSUE_ACTIVITY_HISTORY",
    "HEARTBEAT_RUN_ACTIVITY_TRACKING",
    "ACTIVITY_REDACTION",
  ],

  DASHBOARD_AND_ANALYTICS: [
    "DASHBOARD_METRICS_AGGREGATION",
    "ACTIVITY_VISUALIZATION",
    "AGENT_ISSUE_STATISTICS",
    "SPEND_CHARTS",
    "PERFORMANCE_CHARTS",
  ],

  HEARTBEAT_AGENT_RUNTIME: [
    "SCHEDULED_AGENT_INVOCATION",
    "RUN_STATUS_MACHINE",                   // queued, running, succeeded, failed, cancelled, timed_out
    "RUN_INVOCATION_SOURCES",               // timer, assignment, on_demand, automation
    "AGENT_TASK_ASSIGNMENT_AND_EXECUTION",
    "ISSUE_ROUTINE_PICKUP_AND_EXECUTION",
    "TASK_SESSION_MANAGEMENT",
    "SESSION_COMPACTION_POLICY",
    "RUN_TRANSCRIPT_CAPTURE",
    "RUN_EVENT_LOGGING",
    "RUN_EVENT_STREAMING",
    "RUN_LOG_RETRIEVAL",
    "RUN_CANCELLATION",
    "RUN_SUMMARY_GENERATION",
    "RUN_WORKSPACE_OPERATIONS_VIEW",
    "RUN_USAGE_AND_ERROR_TRACKING",
    "LIVE_RUNS_LISTING",
    "AGENT_WORK_PRODUCT_GENERATION",
    "EXECUTION_DECISION_TRACKING",
    "RETURN_TO_ASSIGNEE_WORKFLOW",
    "APPROVAL_TRIGGERING_ON_COMPLETION",
    "RUN_WAKEUP_REQUESTS",
  ],

  FEEDBACK_SYSTEM: [
    "FEEDBACK_TRACE_CAPTURE",
    "FEEDBACK_VOTE_COLLECTION",
    "FEEDBACK_REDACTION_AND_SANITIZATION",
    "FEEDBACK_EXPORT_TO_REMOTE",
    "FEEDBACK_CONTEXT_EXTRACTION",
    "FEEDBACK_METADATA_COLLECTION",
    "FEEDBACK_SHARING_PREFERENCES",
    "FEEDBACK_DATA_ENVELOPE_VERSIONING",
    "FEEDBACK_BUNDLE_CREATION",
  ],

  DOCUMENTS_AND_WORK_PRODUCTS: [
    "ISSUE_DOCUMENT_CREATION_AND_EDITING",
    "DOCUMENT_KEY_VALIDATION",              // alphanumeric+underscore, normalized lowercase
    "DOCUMENT_REVISION_HISTORY",
    "DOCUMENT_REVISION_CHANGE_SUMMARY",
    "DOCUMENT_OPTIMISTIC_LOCKING",          // baseRevisionId conflict detection
    "DOCUMENT_DIFF_COMPARISON",
    "DOCUMENT_LEGACY_PLAN_EXTRACTION",      // <plan> tags from description
    "RICH_MARKDOWN_EDITING",
    "DOCUMENT_ATTACHMENT_TO_ISSUES",
    "DOCUMENT_KEY_BASED_LOOKUP",
    "WORK_PRODUCT_CREATION_FROM_RUNS",
    "WORK_PRODUCT_UPDATE_AND_TRACKING",
    "WORK_PRODUCT_DELIVERY_CONFIRMATION",
  ],

  COMPANY_SKILLS: [
    "COMPANY_SKILL_CREATION",
    "SKILL_DEFINITION_JSON_SCHEMA",
    "SKILL_HTTP_ENDPOINT_CONFIGURATION",
    "SKILL_SOURCE_TYPES",                   // local_path, github, url, catalog, skills_sh
    "SKILL_HIERARCHICAL_KEY_FORMAT",        // owner/repo/slug
    "SKILL_AGENT_EXECUTION",
    "SKILL_INVOCATION_TRACKING",
    "SKILL_VERSIONING_UPDATES",
    "SKILL_DEACTIVATION",
    "SKILL_PARAMETER_VALIDATION",
    "SKILL_IMPORT_FROM_REPO",
    "SKILL_IMPORT_COLLISION_RESOLUTION",    // replace, rename, skip
    "SKILL_PROJECT_SCANNING",               // 9+ directory root patterns (skills/, .agents/skills, .claude/skills, etc.)
    "SKILL_UPDATE_STATUS_CHECK",
    "SKILL_TRUST_LEVELS",                   // markdown_only, assets, scripts_executables
    "SKILL_COMPATIBILITY_STATES",           // compatible, unknown, invalid
    "SKILL_FILE_INVENTORY",                 // path + kind: skill, markdown, reference, script, asset, other
    "SKILL_FILE_LISTING",
  ],

  INBOX_AND_NOTIFICATIONS: [
    "INBOX_MESSAGE_MANAGEMENT",
    "INBOX_DISMISSALS",
    "INBOX_BADGE_COUNT",
    "INBOX_AGGREGATION",
    "SIDEBAR_BADGE_GENERATION",
    "APPROVAL_COUNT_BADGES",
  ],

  ASSETS_AND_STORAGE: [
    "ASSET_UPLOAD_AND_STORAGE",
    "ASSET_SERVING",
    "ASSET_HASH_DEDUPLICATION",
    "STORAGE_PROVIDER_ABSTRACTION",
    "ATTACHMENT_TYPE_VALIDATION",
    "INLINE_ATTACHMENT_HANDLING",
    "ASSET_METADATA_TRACKING",
    "COMPANY_LOGO_STORAGE",
  ],

  CLI: [
    "CLI_ONBOARD_WIZARD",
    "CLI_DOCTOR_DIAGNOSTICS",
    "CLI_ENV_EXPORT",
    "CLI_CONFIGURE",
    "CLI_DB_BACKUP",
    "CLI_ALLOWED_HOSTNAME",
    "CLI_HEARTBEAT_RUN",
    "CLI_RUN_AGENT_ROUTINE",
    "CLI_AUTH_BOOTSTRAP_CEO",
    "CLI_AUTH_LOGIN_LOGOUT_WHOAMI",
    "CLI_INIT",
    "CLI_RESEED",
    "CLI_CONTEXT_PROFILES",                 // show, list, use, set — multi-profile management
    "CLI_CONTEXT_SET_API_BASE",
    "CLI_CONTEXT_SET_API_KEY_ENV_VAR",
    "CLI_ISSUE_LIST_FILTERS",               // --status, --assignee-agent-id, --project-id, --match
    "CLI_ISSUE_GET_BY_ID_OR_IDENTIFIER",    // UUID or PAP-42 style
    "CLI_ISSUE_CREATE_WITH_ALL_FIELDS",
    "CLI_ISSUE_UPDATE_WITH_COMMENT",
    "CLI_ISSUE_CHECKOUT_RELEASE",
    "CLI_ISSUE_FEEDBACK_LIST_AND_EXPORT",   // ndjson/json format, date range, filters
    "CLI_APPROVAL_CRUD",                    // list, get, create, approve, reject, request-revision, resubmit, comment
    "CLI_AGENT_LIST_AND_GET",
    "CLI_AGENT_LOCAL_CLI_SETUP",            // API key + skill symlinks to ~/.codex/skills, ~/.claude/skills
    "CLI_COMPANY_EXPORT_SELECTIVE",         // --include, --expand-referenced-skills
    "CLI_COMPANY_IMPORT_INTERACTIVE",       // collision strategies, fine-grained selection UI
    "CLI_COMPANY_DELETE_BY_ID_OR_PREFIX",
    "CLI_COMPANY_FEEDBACK_LIST",
    "CLI_PLUGIN_INSTALL_NPM_OR_LOCAL",      // auto-detect path vs package
    "CLI_PLUGIN_LIST_STATUS_FILTER",
    "CLI_PLUGIN_ENABLE_DISABLE",
    "CLI_PLUGIN_UNINSTALL_WITH_FORCE_PURGE",
    "CLI_DASHBOARD_GET",
    "CLI_ROUTINE_CREATE_UPDATE_RUN",
    "CLI_ROUTINE_DISABLE_ALL_DRY_RUN",
    "CLI_ADAPTER_MANAGEMENT",
    "CLI_WORKTREE_MAKE_LIST_CLEANUP",
    "CLI_WORKTREE_MERGE_HISTORY",
    "CLI_WORKTREE_ENV_EXPORT",
  ],

  WORKTREE_SYSTEM: [
    "WORKTREE_CREATION",
    "WORKTREE_SEED_MODES",                  // full vs restricted (table exclusion/nullification)
    "WORKTREE_EMBEDDED_POSTGRESQL",
    "WORKTREE_DATABASE_BACKUP_RESTORE_SEEDING",
    "WORKTREE_PORT_CONFLICT_DETECTION",
    "WORKTREE_CONFIGURATION_PERSISTENCE",
    "WORKTREE_CWD_REBINDING",              // rebind project workspace paths to new worktree
    "WORKTREE_MERGE_HISTORY_TRACKING",
    "WORKTREE_MERGE_SELECTIVE_SCOPES",     // issue, attachment, comment, document scopes
    "WORKTREE_TO_MAIN_MERGE",
    "WORKTREE_RESEED",
    "ISSUE_REPLICATION_TO_WORKTREE",
    "WORKTREE_ISOLATION_ENFORCEMENT",
    "WORKTREE_COLOR_CODING",
    "WORKTREE_DATA_SYNCHRONIZATION",
    "WORKTREE_GIT_HOOK_PROPAGATION",
    "WORKTREE_ENV_SHELL_EXPORTS",          // PAPERCLIP_CONFIG, PAPERCLIP_HOME, PAPERCLIP_INSTANCE_ID
    "WORKTREE_SECRETS_KEY_COPYING",
    "WORKTREE_MIGRATION_AUTO_APPLY",
    "WORKTREE_LISTING_AND_CLEANUP",
  ],

  REALTIME_AND_LIVE_UPDATES: [
    "WEBSOCKET_LIVE_EVENT_STREAMING",
    "COMPANY_SCOPED_LIVE_EVENTS",
    "REALTIME_RUN_STATUS_UPDATES",
    "REALTIME_ISSUE_UPDATES",
    "LIVE_TRANSCRIPT_STREAMING",
  ],

  MCP_SERVER: [
    "MCP_SERVER_IMPLEMENTATION",
    "MCP_READ_TOOLS",
    "MCP_WRITE_TOOLS",
    "MCP_API_REQUEST_ESCAPE_HATCH",
    "MCP_CONTEXT_PROVISIONING",
  ],

  MIDDLEWARE_AND_INFRASTRUCTURE: [
    "AUTH_MIDDLEWARE",
    "ERROR_HANDLER_MIDDLEWARE",
    "HTTP_REQUEST_LOGGING_WITH_REDACTION",
    "REQUEST_BODY_VALIDATION",
    "BOARD_MUTATION_GUARD",
    "PRIVATE_HOSTNAME_GUARD",
  ],

  DATABASE_LAYER: [
    "DRIZZLE_ORM_SCHEMA_DEFINITIONS",
    "DATABASE_MIGRATIONS",
    "EMBEDDED_POSTGRESQL_SUPPORT",
    "EXTERNAL_POSTGRESQL_SUPPORT",
    "DATABASE_BACKUP_RESTORE",
    "MIGRATION_AUTO_APPLY",
    "MIGRATION_HISTORY_RECONCILIATION",
  ],

  TELEMETRY: [
    "TELEMETRY_EVENT_TRACKING",
    "TELEMETRY_CLIENT_INITIALIZATION",
    "TELEMETRY_OPTIONAL_CONFIGURATION",
    "TELEMETRY_CONSENT_MANAGEMENT",
  ],

  HEALTH_AND_STATUS: [
    "SYSTEM_HEALTH_ENDPOINT",
    "DEPENDENCY_HEALTH_CHECKS",
    "DEV_SERVER_STATUS_REPORTING",
  ],

  CRON_JOB_SYSTEM: [
    "SCHEDULED_BACKGROUND_JOBS",
    "TASK_QUEUE_MANAGEMENT",
    "JOB_PERSISTENCE_AND_RECOVERY",
  ],

  ORG_CHART: [
    "SVG_ORG_CHART_GENERATION",
    "PNG_RENDERING_SUPPORT",
    "TEAM_HIERARCHY_VISUALIZATION",
    "ORG_CHART_STYLES",                     // monochrome, nebula, circuit, warmth, schematic
    "ORG_CHART_OVERLAYS",                   // badges, metrics, highlights, dim per agent
    "ORG_CHART_ROLE_HIGHLIGHTING",
    "ORG_CHART_STATUS_DISPLAY",
  ],

  DEPLOYMENT: [
    "DEPLOYMENT_MODE_LOCAL",
    "DEPLOYMENT_MODE_DOCKER",
    "DEPLOYMENT_MODE_CLOUD",
    "DEPLOYMENT_EXPOSURE_PRIVATE",
    "DEPLOYMENT_EXPOSURE_PUBLIC",
    "DEPLOYMENT_EXPOSURE_LOCALHOST",
    "PRIVATE_MODE_HOSTNAME_WHITELIST",
  ],

  BUILT_IN_SKILLS: [
    "SKILL_PAPERCLIP_API_REFERENCE",
    "SKILL_PAPERCLIP_CREATE_AGENT",
    "SKILL_PAPERCLIP_CREATE_PLUGIN",
    "SKILL_PARA_MEMORY_FILES",
    "SKILL_OPENCODE_INTEGRATION",
    "SKILL_CLAUDE_INTEGRATION",
    "SKILL_CODEX_INTEGRATION",
  ],

  UI_INTERACTION: [
    "COMMAND_PALETTE_GLOBAL_SEARCH",
    "KEYBOARD_SHORTCUTS",
    "KANBAN_BOARD_DRAG_AND_DROP",
    "SWIPE_TO_ARCHIVE_MOBILE",
    "DARK_LIGHT_THEME_SWITCHING",
    "ISSUE_FILTERING_MULTI_FACET",
    "DOCUMENT_AUTOSAVE",
    "DOCUMENT_CONFLICT_RESOLUTION",
    "ONBOARDING_WIZARD",
    "DESIGN_GUIDE_PAGE",
    "BREADCRUMB_NAVIGATION",
    "MOBILE_BOTTOM_NAV",
    "TOAST_NOTIFICATIONS",
    "IMAGE_GALLERY_MODAL",
    "INLINE_EDITING",
    "EDITOR_AUTOCOMPLETE",
    "MY_ISSUES_VIEW",
    "ACTIVE_AGENTS_PANEL",
  ],

  LABELS: [
    "LABEL_CREATION",
    "LABEL_DELETION",
    "LABEL_LISTING",
    "ISSUE_LABEL_ASSIGNMENT",
  ],

  LLM_TEXT_REFLECTION: [
    "AGENT_CONFIGURATION_TEXT_INDEX",
    "ADAPTER_SPECIFIC_CONFIG_DOC",
    "AGENT_ICONS_TEXT_LIST",
  ],

  GITHUB_INTEGRATION: [
    "GITHUB_API_FETCH_SERVICE",
  ],
};
```

Total features: 577 across 41 groups

## Grouping Notes

- **AGENT_MANAGEMENT** covers the full lifecycle of AI agents: creation, configuration, instructions, API keys, sessions, and telemetry.
- **ISSUE_MANAGEMENT** is the largest domain — issues are the primary work unit with execution policies, approval chains, document versioning, and workspace isolation.
- **COMPANY_AND_ORGANIZATION** handles multi-tenancy, member management, data portability (import/export), and organizational visualization.
- **PROJECT_AND_WORKSPACE** manages project containers and execution workspaces — isolated environments where agents perform work.
- **ROUTINES_AND_SCHEDULING** provides cron-based automation with webhook triggers, variable interpolation, and agent assignment.
- **AUTH_AND_ACCESS_CONTROL** covers board (UI) auth, CLI challenge-response auth, agent JWT/API-key auth, RBAC permissions, and invite flows.
- **PLUGIN_*** groups (4 groups) reflect the extensive plugin platform: management lifecycle, job execution, host IPC services, and the SDK/examples ecosystem.
- **ADAPTER_*** groups (2 groups) cover the LLM integration layer — adapter management and the 9 built-in adapters (Claude, Codex, Cursor, Gemini, OpenCode, Pi, OpenClaw, HTTP, Process).
- **BUDGETS_AND_COSTS** provides financial controls: budget policies with hard stops, incident detection, cost event tracking, and spend reporting.
- **HEARTBEAT_AGENT_RUNTIME** is the core execution engine — scheduled agent invocation, task pickup, transcript capture, and run lifecycle management.
- **WORKTREE_SYSTEM** provides git-worktree-based isolated development environments for agents, with merge tracking and data sync.
- **REALTIME_AND_LIVE_UPDATES** delivers WebSocket-based live streaming for run status, issue updates, and transcripts.
- **MCP_SERVER** exposes Paperclip capabilities via the Model Context Protocol — 20+ read tools, 12+ write tools, plus an escape-hatch raw API request tool.
- **UI_INTERACTION** captures user-facing UX capabilities: command palette, keyboard shortcuts, kanban drag-and-drop, swipe gestures, theming, and document autosave/conflict resolution.
- **LABELS** is a standalone group for the label CRUD system used across issues.
- **LLM_TEXT_REFLECTION** provides text-format configuration endpoints designed for LLM consumption (agent config index, adapter docs, icon lists).
- **GITHUB_INTEGRATION** covers the GitHub API fetch service used for repository interactions.
