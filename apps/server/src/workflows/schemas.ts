import { createSmithers } from "smithers-orchestrator";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { DEFAULT_INSTANCE_DIR } from "../instance.js";

const smithersDbPath =
  process.env.SMITHERS_DB_PATH ??
  `${process.env.INSTANCE_DIR ?? DEFAULT_INSTANCE_DIR}/smithers.db`;
mkdirSync(dirname(smithersDbPath), { recursive: true });

// All workflow input/output schemas in one registry
export const {
  Workflow, Task, Sequence, Parallel, Loop, Branch,
  smithers, outputs,
} = createSmithers({
  workflowRoute: z.object({
    name: z.enum([
      "agent.heartbeat",
      "issue.create",
      "issue.update",
      "issue.checkout",
      "issue.executionPolicy",
      "agent.create",
      "company.create",
      "routine.dispatch",
      "routine.schedulerTick",
      "approval.bridge",
      "approval.decide",
      "budget.evaluate",
      "company.export",
      "company.importPreview",
      "company.importApply",
      "workspace.realize",
    ]),
    triggerKind: z.enum([
      "timer",
      "assignment",
      "webhook",
      "manual",
      "cron",
      "api",
      "cost_event",
      "approval",
      "signal",
      "system",
    ]),
    source: z.string().nullable(),
    detail: z.string().nullable(),
    idempotencyKey: z.string().nullable(),
    payload: z.record(z.string(), z.unknown()),
  }),

  // Heartbeat workflow outputs
  preflight: z.object({
    blocked: z.boolean(),
    reason: z.string().optional(),
    agentId: z.string(),
    companyId: z.string(),
    issueId: z.string().nullable(),
    projectId: z.string().nullable(),
    runtimeType: z.string(),
    runtimeConfig: z.record(z.string(), z.unknown()),
    timeoutMs: z.number(),
    taskSessionKey: z.string().optional(),
    sessionIdBefore: z.string().nullable().optional(),
    sessionDisplayIdBefore: z.string().nullable().optional(),
  }),
  heartbeatPreflightCheck: z.object({
    check: z.enum(["agent_status", "budget", "wake_policy", "concurrency"]),
    allowed: z.boolean(),
    reason: z.string().nullable(),
    data: z.string(),
  }),
  checkout: z.object({
    issueId: z.string().nullable(),
    acquired: z.boolean(),
    conflict: z.string().optional(),
  }),
  execution: z.object({
    output: z.string(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    costCents: z.number(),
    sessionId: z.string().nullable(),
    error: z.string().nullable(),
  }),
  runResult: z.object({
    status: z.enum(["succeeded", "failed", "cancelled"]),
    summary: z.string().optional(),
    costCents: z.number(),
    error: z.string().nullable(),
  }),

  entityResult: z.object({
    status: z.enum(["succeeded", "failed", "cancelled"]),
    entityType: z.string(),
    entityId: z.string().nullable(),
    summary: z.string().optional(),
    data: z.string(),
    error: z.string().nullable(),
  }),

  // Approval workflow outputs
  approvalDecision: z.object({
    approved: z.boolean(),
    note: z.string().nullable(),
    decidedBy: z.string().nullable(),
    decidedAt: z.string().nullable().optional(),
  }),

  executionDecision: z.object({
    outcome: z.enum(["approved", "changes_requested"]),
    note: z.string(),
    actorType: z.string().nullable(),
    actorId: z.string().nullable(),
    actorAgentId: z.string().nullable(),
    actorUserId: z.string().nullable(),
  }),

  // Routine dispatch outputs
  routineDispatch: z.object({
    issueId: z.string(),
    issueIdentifier: z.string(),
    coalesced: z.boolean(),
    wakeupQueued: z.boolean(),
  }),
  routineSchedulerPoll: z.object({
    satisfied: z.boolean(),
    scanned: z.number(),
    dispatched: z.number(),
    coalesced: z.number(),
    skipped: z.number(),
    wakeupQueued: z.number(),
    lastIssueId: z.string(),
    lastIssueIdentifier: z.string(),
    summary: z.string().optional(),
  }),
  wakeupDrain: z.object({
    scanned: z.number(),
    claimed: z.number(),
    launched: z.number(),
    skipped: z.number(),
    failed: z.number(),
    runIds: z.array(z.string()),
    summary: z.string().optional(),
  }),

  // Budget evaluation outputs
  budgetResult: z.object({
    breached: z.boolean(),
    scope: z.string(),
    scopeId: z.string(),
    observed: z.number(),
    threshold: z.number(),
    incidentId: z.string().nullable(),
  }),

  // Company export/import outputs
  exportPackage: z.object({
    companyId: z.string(),
    packageData: z.string(),
    fileCount: z.number(),
  }),
  importPreview: z.object({
    valid: z.boolean(),
    warnings: z.array(z.string()),
    entityCounts: z.record(z.string(), z.number()),
  }),
  companyImportApply: z.object({
    valid: z.boolean(),
    companyId: z.string().nullable(),
    summary: z.string(),
    data: z.string(),
  }),
  workspaceRealize: z.object({
    workspaceId: z.string().nullable(),
    workspace: z.record(z.string(), z.unknown()).nullable(),
  }),
}, {
  dbPath: smithersDbPath,
});
