import { z } from "zod";

const timestampSchema = z.union([z.string().datetime(), z.date()]);
const jsonValueSchema = z.unknown();
const jsonObjectSchema = z.record(z.string(), z.unknown());
const jsonStringObjectSchema = z.record(z.string(), z.string());
const jsonArraySchema = z.array(z.unknown());

const nullable = <T extends z.ZodTypeAny>(schema: T) => schema.optional().nullable();

// Instance

export const instanceSettingsSchema = z.object({
  id: z.string(),
  key: z.string(),
  value: nullable(jsonValueSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const sessionSchema = z.object({
  id: z.string(),
  userId: z.string(),
  token: z.string(),
  expiresAt: timestampSchema,
  createdAt: timestampSchema,
});

export const boardApiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  keyHash: z.string(),
  keyPrefix: z.string(),
  createdAt: timestampSchema,
  revokedAt: nullable(timestampSchema),
});

export const cliAuthChallengeSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: z.enum(["pending", "approved", "denied"]),
  userId: nullable(z.string()),
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
});

export const instanceUserRoleGrantSchema = z.object({
  id: z.string(),
  userId: z.string(),
  role: z.string(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Access

export const companyMembershipSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  principalType: z.enum(["user", "agent"]),
  principalId: z.string(),
  status: z.enum(["pending", "active", "suspended"]),
  membershipRole: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const permissionGrantSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  principalType: z.enum(["user", "agent"]),
  principalId: z.string(),
  permissionKey: z.string(),
  scope: nullable(jsonValueSchema),
  grantedByUserId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const inviteSchema = z.object({
  id: z.string(),
  companyId: nullable(z.string()),
  inviteType: z.enum(["company_join", "bootstrap_ceo"]),
  tokenHash: z.string(),
  allowedJoinTypes: z.enum(["human", "agent", "both"]),
  defaultsPayload: nullable(jsonValueSchema),
  expiresAt: timestampSchema,
  invitedByUserId: nullable(z.string()),
  revokedAt: nullable(timestampSchema),
  acceptedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const joinRequestSchema = z.object({
  id: z.string(),
  inviteId: z.string(),
  companyId: z.string(),
  requestType: z.enum(["human", "agent"]),
  status: z.enum(["pending_approval", "approved", "rejected"]),
  requestIp: z.string(),
  requestingUserId: nullable(z.string()),
  requestEmailSnapshot: nullable(z.string()),
  agentName: nullable(z.string()),
  adapterType: nullable(z.string()),
  capabilities: nullable(z.string()),
  agentDefaultsPayload: nullable(jsonValueSchema),
  claimSecretExpiresAt: nullable(timestampSchema),
  claimSecretConsumedAt: nullable(timestampSchema),
  createdAgentId: nullable(z.string()),
  approvedByUserId: nullable(z.string()),
  approvedAt: nullable(timestampSchema),
  rejectedByUserId: nullable(z.string()),
  rejectedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Company

export const companySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: nullable(z.string()),
  status: z.enum(["active", "paused", "archived"]),
  pauseReason: nullable(z.enum(["manual", "budget", "system"])),
  pausedAt: nullable(timestampSchema),
  issuePrefix: z.string(),
  issueCounter: z.number().int(),
  budgetMonthlyCents: z.number().int(),
  spentMonthlyCents: z.number().int(),
  requireBoardApprovalForNewAgents: z.boolean(),
  feedbackDataSharingEnabled: z.boolean(),
  feedbackDataSharingConsentAt: nullable(timestampSchema),
  feedbackDataSharingConsentByUserId: nullable(z.string()),
  feedbackDataSharingTermsVersion: nullable(z.string()),
  brandColor: nullable(z.string()),
  logoAssetId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Agents

export const agentSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  name: z.string(),
  urlKey: z.string(),
  role: z.string(),
  title: nullable(z.string()),
  icon: nullable(z.string()),
  status: z.enum(["active", "paused", "idle", "running", "error", "pending_approval", "terminated"]),
  reportsTo: nullable(z.string()),
  capabilities: nullable(z.string()),
  adapterType: z.string(),
  adapterConfig: jsonObjectSchema,
  runtimeConfig: jsonObjectSchema,
  budgetMonthlyCents: z.number().int(),
  spentMonthlyCents: z.number().int(),
  pauseReason: nullable(z.enum(["manual", "budget", "system"])),
  pausedAt: nullable(timestampSchema),
  permissions: jsonObjectSchema,
  lastHeartbeatAt: nullable(timestampSchema),
  metadata: nullable(jsonObjectSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const agentApiKeySchema = z.object({
  id: z.string(),
  agentId: z.string(),
  companyId: z.string(),
  name: z.string(),
  keyHash: z.string(),
  keyPrefix: z.string(),
  createdAt: timestampSchema,
  revokedAt: nullable(timestampSchema),
});

export const agentConfigRevisionSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  companyId: z.string(),
  createdByAgentId: nullable(z.string()),
  createdByUserId: nullable(z.string()),
  source: z.string(),
  rolledBackFromRevisionId: nullable(z.string()),
  changedKeys: z.array(z.string()),
  beforeConfig: jsonObjectSchema,
  afterConfig: jsonObjectSchema,
  createdAt: timestampSchema,
});

export const agentTaskSessionSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  agentId: z.string(),
  adapterType: z.string(),
  taskKey: z.string(),
  sessionParamsJson: nullable(jsonObjectSchema),
  sessionDisplayId: nullable(z.string()),
  lastRunId: nullable(z.string()),
  lastError: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const wakeupRequestSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  agentId: z.string(),
  source: z.string(),
  triggerDetail: nullable(z.string()),
  reason: nullable(z.string()),
  payload: nullable(jsonObjectSchema),
  status: z.enum([
    "queued",
    "deferred_issue_execution",
    "claimed",
    "coalesced",
    "skipped",
    "completed",
    "failed",
    "cancelled",
  ]),
  coalescedCount: z.number().int(),
  requestedByActorType: nullable(z.enum(["user", "agent", "system"])),
  requestedByActorId: nullable(z.string()),
  idempotencyKey: nullable(z.string()),
  runId: nullable(z.string()),
  requestedAt: timestampSchema,
  claimedAt: nullable(timestampSchema),
  finishedAt: nullable(timestampSchema),
  error: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Goals

export const goalSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  title: z.string(),
  description: nullable(z.string()),
  level: z.enum(["company", "team", "agent", "task"]),
  status: z.enum(["planned", "active", "achieved", "cancelled"]),
  parentId: nullable(z.string()),
  ownerAgentId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const projectGoalSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  goalId: z.string(),
});

// Projects

export const projectSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  urlKey: z.string(),
  name: z.string(),
  description: nullable(z.string()),
  status: z.enum(["backlog", "planned", "in_progress", "completed", "cancelled"]),
  leadAgentId: nullable(z.string()),
  targetDate: nullable(z.string()),
  color: nullable(z.string()),
  envBindings: nullable(jsonObjectSchema),
  pauseReason: nullable(z.enum(["manual", "budget", "system"])),
  pausedAt: nullable(timestampSchema),
  executionWorkspacePolicy: nullable(jsonObjectSchema),
  codebaseSummary: nullable(z.string()),
  primaryWorkspaceId: nullable(z.string()),
  archivedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const projectWorkspaceSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  companyId: z.string(),
  name: z.string(),
  sourceType: z.enum(["local_path", "git_repo", "remote_managed", "non_git_path"]),
  cwd: nullable(z.string()),
  repoUrl: nullable(z.string()),
  repoRef: nullable(z.string()),
  defaultRef: nullable(z.string()),
  visibility: z.enum(["default", "advanced"]),
  setupCommand: nullable(z.string()),
  cleanupCommand: nullable(z.string()),
  remoteProvider: nullable(z.string()),
  remoteWorkspaceRef: nullable(z.string()),
  sharedWorkspaceKey: nullable(z.string()),
  metadata: nullable(jsonObjectSchema),
  runtimeConfig: nullable(jsonObjectSchema),
  isPrimary: z.boolean(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const runtimeServiceSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  projectId: nullable(z.string()),
  projectWorkspaceId: nullable(z.string()),
  executionWorkspaceId: nullable(z.string()),
  issueId: nullable(z.string()),
  scopeType: z.enum(["project_workspace", "execution_workspace", "run", "agent"]),
  scopeId: nullable(z.string()),
  serviceName: z.string(),
  status: z.enum(["starting", "running", "stopped", "failed"]),
  lifecycle: z.enum(["shared", "ephemeral"]),
  reuseKey: nullable(z.string()),
  command: nullable(z.string()),
  cwd: nullable(z.string()),
  port: nullable(z.number().int()),
  url: nullable(z.string()),
  provider: z.enum(["local_process", "adapter_managed"]),
  providerRef: nullable(z.string()),
  ownerAgentId: nullable(z.string()),
  startedByRunId: nullable(z.string()),
  lastUsedAt: timestampSchema,
  startedAt: timestampSchema,
  stoppedAt: nullable(timestampSchema),
  stopPolicy: nullable(jsonObjectSchema),
  healthStatus: z.enum(["unknown", "healthy", "unhealthy"]),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Issues

export const issueSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  projectId: nullable(z.string()),
  projectWorkspaceId: nullable(z.string()),
  goalId: nullable(z.string()),
  parentId: nullable(z.string()),
  ancestors: nullable(jsonArraySchema),
  title: z.string(),
  description: nullable(z.string()),
  status: z.enum(["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"]),
  priority: z.enum(["critical", "high", "medium", "low"]),
  assigneeAgentId: nullable(z.string()),
  assigneeUserId: nullable(z.string()),
  checkoutRunId: nullable(z.string()),
  executionRunId: nullable(z.string()),
  executionAgentNameKey: nullable(z.string()),
  executionLockedAt: nullable(timestampSchema),
  createdByAgentId: nullable(z.string()),
  createdByUserId: nullable(z.string()),
  issueNumber: nullable(z.number().int()),
  identifier: nullable(z.string()),
  originKind: nullable(z.enum(["manual", "routine_execution"])),
  originId: nullable(z.string()),
  originRunId: nullable(z.string()),
  requestDepth: z.number().int(),
  billingCode: nullable(z.string()),
  assigneeAdapterOverrides: nullable(jsonObjectSchema),
  executionPolicy: nullable(jsonObjectSchema),
  executionState: nullable(jsonObjectSchema),
  executionWorkspaceId: nullable(z.string()),
  executionWorkspacePreference: nullable(z.string()),
  executionWorkspaceSettings: nullable(jsonObjectSchema),
  startedAt: nullable(timestampSchema),
  completedAt: nullable(timestampSchema),
  cancelledAt: nullable(timestampSchema),
  hiddenAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const labelSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  name: z.string(),
  color: z.string(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const issueLabelSchema = z.object({
  id: z.string(),
  issueId: z.string(),
  labelId: z.string(),
});

export const issueRelationSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  sourceIssueId: z.string(),
  targetIssueId: z.string(),
  relationType: z.enum(["blocks"]),
  createdAt: timestampSchema,
});

export const commentSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  issueId: z.string(),
  authorAgentId: nullable(z.string()),
  authorUserId: nullable(z.string()),
  body: z.string(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const issueReadStateSchema = z.object({
  id: z.string(),
  issueId: z.string(),
  userId: z.string(),
  readAt: timestampSchema,
});

export const inboxArchiveSchema = z.object({
  id: z.string(),
  issueId: z.string(),
  userId: z.string(),
  archivedAt: timestampSchema,
});

export const inboxDismissalSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  userId: z.string(),
  itemKey: z.string(),
  dismissedAt: timestampSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const documentSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  issueId: z.string(),
  key: z.string(),
  title: nullable(z.string()),
  format: z.enum(["markdown"]),
  body: z.string(),
  latestRevisionId: nullable(z.string()),
  latestRevisionNumber: z.number().int(),
  createdByAgentId: nullable(z.string()),
  createdByUserId: nullable(z.string()),
  updatedByAgentId: nullable(z.string()),
  updatedByUserId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const documentRevisionSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  documentId: z.string(),
  issueId: z.string(),
  key: z.string(),
  revisionNumber: z.number().int(),
  title: nullable(z.string()),
  format: z.enum(["markdown"]),
  body: z.string(),
  changeSummary: nullable(z.string()),
  createdByAgentId: nullable(z.string()),
  createdByUserId: nullable(z.string()),
  createdAt: timestampSchema,
});

export const attachmentSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  issueId: z.string(),
  issueCommentId: nullable(z.string()),
  assetId: z.string(),
  createdAt: timestampSchema,
});

export const workProductSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  projectId: nullable(z.string()),
  issueId: z.string(),
  executionWorkspaceId: nullable(z.string()),
  runtimeServiceId: nullable(z.string()),
  type: z.string(),
  provider: z.string(),
  externalId: nullable(z.string()),
  title: z.string(),
  url: nullable(z.string()),
  status: z.string(),
  reviewState: z.enum(["none", "needs_board_review", "approved", "changes_requested"]),
  isPrimary: z.boolean(),
  healthStatus: z.enum(["unknown", "healthy", "unhealthy"]),
  summary: nullable(z.string()),
  metadata: nullable(jsonObjectSchema),
  createdByRunId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const executionDecisionSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  issueId: z.string(),
  stageId: z.string(),
  stageType: z.enum(["review", "approval"]),
  actorAgentId: nullable(z.string()),
  actorUserId: nullable(z.string()),
  outcome: z.enum(["approved", "changes_requested"]),
  body: z.string(),
  createdByRunId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Runs

export const heartbeatRunSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  agentId: z.string(),
  invocationSource: z.string(),
  triggerDetail: nullable(z.string()),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled", "timed_out"]),
  wakeupRequestId: nullable(z.string()),
  exitCode: nullable(z.number().int()),
  signal: nullable(z.string()),
  usageJson: nullable(jsonObjectSchema),
  resultJson: nullable(jsonObjectSchema),
  sessionIdBefore: nullable(z.string()),
  sessionIdAfter: nullable(z.string()),
  logStore: nullable(z.string()),
  logRef: nullable(z.string()),
  logBytes: nullable(z.number().int()),
  logSha256: nullable(z.string()),
  logCompressed: z.boolean(),
  stdoutExcerpt: nullable(z.string()),
  stderrExcerpt: nullable(z.string()),
  error: nullable(z.string()),
  errorCode: nullable(z.string()),
  externalRunId: nullable(z.string()),
  processPid: nullable(z.number().int()),
  processStartedAt: nullable(timestampSchema),
  retryOfRunId: nullable(z.string()),
  processLossRetryCount: z.number().int(),
  contextSnapshot: nullable(jsonObjectSchema),
  startedAt: nullable(timestampSchema),
  finishedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const heartbeatRunEventSchema = z.object({
  id: z.number().int(),
  companyId: z.string(),
  runId: z.string(),
  agentId: z.string(),
  seq: z.number().int(),
  eventType: z.string(),
  stream: nullable(z.enum(["system", "stdout", "stderr"])),
  level: nullable(z.enum(["info", "warn", "error"])),
  color: nullable(z.string()),
  message: nullable(z.string()),
  payload: nullable(jsonObjectSchema),
  createdAt: timestampSchema,
});

export const runLogSchema = z.object({
  id: z.string(),
  runId: z.string(),
  companyId: z.string(),
  level: z.string(),
  message: z.string(),
  data: nullable(jsonObjectSchema),
  createdAt: timestampSchema,
});

// Costs

export const costEventSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  agentId: z.string(),
  issueId: nullable(z.string()),
  projectId: nullable(z.string()),
  goalId: nullable(z.string()),
  heartbeatRunId: nullable(z.string()),
  billingCode: nullable(z.string()),
  provider: z.string(),
  biller: z.string(),
  billingType: z.string(),
  model: z.string(),
  inputTokens: z.number().int(),
  cachedInputTokens: z.number().int(),
  outputTokens: z.number().int(),
  costCents: z.number(),
  occurredAt: timestampSchema,
  createdAt: timestampSchema,
});

export const financeEventSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  agentId: nullable(z.string()),
  issueId: nullable(z.string()),
  projectId: nullable(z.string()),
  goalId: nullable(z.string()),
  heartbeatRunId: nullable(z.string()),
  costEventId: nullable(z.string()),
  billingCode: nullable(z.string()),
  description: nullable(z.string()),
  eventKind: z.string(),
  direction: z.enum(["debit", "credit"]),
  biller: z.string(),
  provider: nullable(z.string()),
  executionAdapterType: nullable(z.string()),
  pricingTier: nullable(z.string()),
  region: nullable(z.string()),
  model: nullable(z.string()),
  quantity: nullable(z.number()),
  unit: nullable(z.string()),
  amountCents: z.number(),
  currency: z.string(),
  estimated: z.boolean(),
  externalInvoiceId: nullable(z.string()),
  metadataJson: nullable(jsonObjectSchema),
  occurredAt: timestampSchema,
  createdAt: timestampSchema,
});

export const budgetPolicySchema = z.object({
  id: z.string(),
  companyId: z.string(),
  scopeType: z.enum(["company", "agent", "project"]),
  scopeId: z.string(),
  metric: z.enum(["billed_cents"]),
  windowKind: z.enum(["calendar_month_utc", "lifetime"]),
  amount: z.number(),
  warnPercent: z.number(),
  hardStopEnabled: z.boolean(),
  notifyEnabled: z.boolean(),
  isActive: z.boolean(),
  createdByUserId: nullable(z.string()),
  updatedByUserId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const budgetIncidentSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  policyId: z.string(),
  scopeType: z.enum(["company", "agent", "project"]),
  scopeId: z.string(),
  scopeName: z.string(),
  metric: z.string(),
  windowKind: z.string(),
  windowStart: timestampSchema,
  windowEnd: timestampSchema,
  thresholdType: z.enum(["soft", "hard"]),
  amountLimit: z.number(),
  amountObserved: z.number(),
  status: z.enum(["open", "resolved", "dismissed"]),
  approvalId: nullable(z.string()),
  approvalStatus: nullable(z.string()),
  resolvedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Routines

export const routineSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  projectId: nullable(z.string()),
  goalId: nullable(z.string()),
  parentIssueId: nullable(z.string()),
  title: z.string(),
  description: nullable(z.string()),
  assigneeAgentId: nullable(z.string()),
  priority: z.string(),
  status: z.enum(["active", "paused", "archived"]),
  concurrencyPolicy: z.enum(["coalesce_if_active", "always_enqueue", "skip_if_active"]),
  catchUpPolicy: z.enum(["skip_missed", "enqueue_missed_with_cap"]),
  variables: nullable(jsonArraySchema),
  createdByAgentId: nullable(z.string()),
  createdByUserId: nullable(z.string()),
  updatedByAgentId: nullable(z.string()),
  updatedByUserId: nullable(z.string()),
  lastTriggeredAt: nullable(timestampSchema),
  lastEnqueuedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const routineTriggerSchema = z.object({
  id: z.string(),
  routineId: z.string(),
  companyId: z.string(),
  kind: z.enum(["schedule", "webhook", "api"]),
  label: nullable(z.string()),
  enabled: z.boolean(),
  cronExpression: nullable(z.string()),
  timezone: nullable(z.string()),
  nextRunAt: nullable(timestampSchema),
  lastFiredAt: nullable(timestampSchema),
  publicId: nullable(z.string()),
  secretId: nullable(z.string()),
  signingMode: nullable(z.enum(["bearer", "hmac_sha256", "github_hmac", "none"])),
  replayWindowSec: nullable(z.number().int()),
  lastRotatedAt: nullable(timestampSchema),
  lastResult: nullable(z.string()),
  createdByAgentId: nullable(z.string()),
  createdByUserId: nullable(z.string()),
  updatedByAgentId: nullable(z.string()),
  updatedByUserId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const routineRunSchema = z.object({
  id: z.string(),
  routineId: z.string(),
  companyId: z.string(),
  triggerId: nullable(z.string()),
  source: z.string(),
  status: z.enum(["received", "coalesced", "skipped", "issue_created", "completed", "failed"]),
  triggeredAt: timestampSchema,
  idempotencyKey: nullable(z.string()),
  triggerPayload: nullable(jsonObjectSchema),
  linkedIssueId: nullable(z.string()),
  coalescedIntoRunId: nullable(z.string()),
  failureReason: nullable(z.string()),
  completedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Approvals

export const approvalSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  type: z.enum(["hire_agent", "approve_ceo_strategy", "budget_override_required", "request_board_approval"]),
  requestedByAgentId: nullable(z.string()),
  requestedByUserId: nullable(z.string()),
  status: z.enum(["pending", "revision_requested", "approved", "rejected", "cancelled"]),
  payload: jsonObjectSchema,
  decisionNote: nullable(z.string()),
  decidedByUserId: nullable(z.string()),
  decidedAt: nullable(timestampSchema),
  linkedIssueId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const approvalCommentSchema = z.object({
  id: z.string(),
  approvalId: z.string(),
  companyId: z.string(),
  authorAgentId: nullable(z.string()),
  authorUserId: nullable(z.string()),
  body: z.string(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Assets

export const assetSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  provider: z.string(),
  objectKey: z.string(),
  contentType: z.string(),
  byteSize: z.number().int(),
  sha256: z.string(),
  originalFilename: nullable(z.string()),
  createdByAgentId: nullable(z.string()),
  createdByUserId: nullable(z.string()),
  contentPath: z.string(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Secrets

export const companySecretSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  name: z.string(),
  provider: z.enum(["local_encrypted", "aws_secrets_manager", "gcp_secret_manager", "vault"]),
  externalRef: nullable(z.string()),
  latestVersion: z.number().int(),
  description: nullable(z.string()),
  createdByAgentId: nullable(z.string()),
  createdByUserId: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const secretVersionSchema = z.object({
  id: z.string(),
  secretId: z.string(),
  companyId: z.string(),
  encryptedValue: z.string(),
  fingerprint: z.string(),
  version: z.number().int(),
  createdAt: timestampSchema,
});

// Skills

export const companySkillSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  key: z.string(),
  slug: z.string(),
  name: z.string(),
  description: nullable(z.string()),
  markdown: z.string(),
  sourceType: z.string(),
  sourceLocator: nullable(z.string()),
  sourceRef: nullable(z.string()),
  trustLevel: z.enum(["markdown_only", "assets", "scripts_executables"]),
  compatibility: z.enum(["compatible", "unknown", "invalid"]),
  fileInventory: nullable(jsonArraySchema),
  metadata: nullable(jsonObjectSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Plugins

export const pluginSchema = z.object({
  id: z.string(),
  pluginKey: z.string(),
  packageName: z.string(),
  version: z.string(),
  apiVersion: z.number().int(),
  categories: nullable(z.array(z.string())),
  manifestJson: jsonObjectSchema,
  status: z.enum(["installed", "ready", "disabled", "error", "upgrade_pending", "uninstalled"]),
  installOrder: nullable(z.number().int()),
  packagePath: nullable(z.string()),
  lastError: nullable(z.string()),
  installedAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const pluginConfigSchema = z.object({
  id: z.string(),
  pluginId: z.string(),
  configJson: jsonObjectSchema,
  lastError: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const pluginStateSchema = z.object({
  id: z.string(),
  pluginId: z.string(),
  scopeKind: z.string(),
  scopeId: nullable(z.string()),
  namespace: z.string(),
  stateKey: z.string(),
  valueJson: nullable(jsonValueSchema),
  updatedAt: timestampSchema,
});

export const pluginJobSchema = z.object({
  id: z.string(),
  pluginId: z.string(),
  jobKey: z.string(),
  schedule: z.string(),
  status: z.enum(["active", "paused", "failed"]),
  lastRunAt: nullable(timestampSchema),
  nextRunAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const pluginJobRunSchema = z.object({
  id: z.string(),
  jobId: z.string(),
  pluginId: z.string(),
  trigger: z.enum(["schedule", "manual", "retry"]),
  status: z.enum(["pending", "queued", "running", "succeeded", "failed", "cancelled"]),
  durationMs: nullable(z.number().int()),
  error: nullable(z.string()),
  logs: nullable(z.array(z.string())),
  startedAt: nullable(timestampSchema),
  finishedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
});

export const pluginWebhookDeliverySchema = z.object({
  id: z.string(),
  pluginId: z.string(),
  webhookKey: z.string(),
  externalId: nullable(z.string()),
  status: z.enum(["pending", "success", "failed"]),
  durationMs: nullable(z.number().int()),
  error: nullable(z.string()),
  payload: jsonObjectSchema,
  headers: jsonStringObjectSchema,
  startedAt: nullable(timestampSchema),
  finishedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
});

export const pluginUiSlotSchema = z.object({
  id: z.string(),
  pluginId: z.string(),
  slotType: z.string(),
  slotId: z.string(),
  displayName: z.string(),
  exportName: z.string(),
  entityTypes: nullable(z.array(z.string())),
  routePath: nullable(z.string()),
  order: nullable(z.number().int()),
  createdAt: timestampSchema,
});

export const pluginEntitySchema = z.object({
  id: z.string(),
  pluginId: z.string(),
  entityType: z.string(),
  scopeKind: z.string(),
  scopeId: nullable(z.string()),
  externalId: nullable(z.string()),
  title: nullable(z.string()),
  status: nullable(z.string()),
  data: jsonObjectSchema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

// Feedback

export const feedbackVoteSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  issueId: z.string(),
  targetType: z.enum(["issue_comment", "issue_document_revision"]),
  targetId: z.string(),
  authorUserId: z.string(),
  vote: z.enum(["up", "down"]),
  reason: nullable(z.string()),
  sharedWithLabs: z.boolean(),
  sharedAt: nullable(timestampSchema),
  consentVersion: nullable(z.string()),
  redactionSummary: nullable(jsonObjectSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const feedbackTraceSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  feedbackVoteId: z.string(),
  issueId: z.string(),
  projectId: nullable(z.string()),
  issueIdentifier: nullable(z.string()),
  issueTitle: z.string(),
  authorUserId: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  vote: z.enum(["up", "down"]),
  status: z.enum(["local_only", "pending", "sent", "failed"]),
  destination: nullable(z.string()),
  exportId: nullable(z.string()),
  consentVersion: nullable(z.string()),
  schemaVersion: z.string(),
  bundleVersion: z.string(),
  payloadVersion: z.string(),
  payloadDigest: nullable(z.string()),
  payloadSnapshot: nullable(jsonObjectSchema),
  targetSummary: jsonObjectSchema,
  redactionSummary: nullable(jsonObjectSchema),
  attemptCount: z.number().int(),
  lastAttemptedAt: nullable(timestampSchema),
  exportedAt: nullable(timestampSchema),
  failureReason: nullable(z.string()),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const feedbackExportSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  status: z.enum(["pending", "in_progress", "completed", "failed"]),
  bundleData: nullable(jsonObjectSchema),
  error: nullable(z.string()),
  createdAt: timestampSchema,
  completedAt: nullable(timestampSchema),
});

// Activity

export const activityEventSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  actorType: z.enum(["agent", "user", "system"]),
  actorId: z.string(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  agentId: nullable(z.string()),
  runId: nullable(z.string()),
  details: nullable(jsonObjectSchema),
  createdAt: timestampSchema,
});

// Execution Workspaces

export const executionWorkspaceSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  projectId: z.string(),
  projectWorkspaceId: nullable(z.string()),
  sourceIssueId: nullable(z.string()),
  mode: z.string(),
  strategyType: z.string(),
  name: z.string(),
  status: z.enum(["active", "idle", "in_review", "archived", "cleanup_failed"]),
  cwd: nullable(z.string()),
  repoUrl: nullable(z.string()),
  baseRef: nullable(z.string()),
  branchName: nullable(z.string()),
  providerType: z.string(),
  providerRef: nullable(z.string()),
  derivedFromExecutionWorkspaceId: nullable(z.string()),
  lastUsedAt: timestampSchema,
  openedAt: timestampSchema,
  closedAt: nullable(timestampSchema),
  cleanupEligibleAt: nullable(timestampSchema),
  cleanupReason: nullable(z.string()),
  config: nullable(jsonObjectSchema),
  metadata: nullable(jsonObjectSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});

export const workspaceOperationSchema = z.object({
  id: z.string(),
  companyId: z.string(),
  executionWorkspaceId: nullable(z.string()),
  heartbeatRunId: nullable(z.string()),
  phase: z.enum(["worktree_prepare", "workspace_provision", "workspace_teardown", "worktree_cleanup"]),
  command: nullable(z.string()),
  cwd: nullable(z.string()),
  status: z.enum(["running", "succeeded", "failed", "skipped"]),
  exitCode: nullable(z.number().int()),
  logStore: nullable(z.string()),
  logRef: nullable(z.string()),
  logBytes: nullable(z.number().int()),
  logSha256: nullable(z.string()),
  logCompressed: z.boolean(),
  stdoutExcerpt: nullable(z.string()),
  stderrExcerpt: nullable(z.string()),
  metadata: nullable(jsonObjectSchema),
  startedAt: timestampSchema,
  finishedAt: nullable(timestampSchema),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
