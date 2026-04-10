import { createSmithers } from "smithers-orchestrator";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

const smithersDbPath =
  process.env.SMITHERS_DB_PATH ??
  `${process.env.INSTANCE_DIR ?? ".paperclip"}/smithers.db`;
mkdirSync(dirname(smithersDbPath), { recursive: true });

// All workflow input/output schemas in one registry
export const {
  Workflow, Task, Sequence, Parallel, Loop, Branch,
  smithers, outputs,
} = createSmithers({
  // Heartbeat workflow outputs
  preflight: z.object({
    blocked: z.boolean(),
    reason: z.string().optional(),
    agentId: z.string(),
    companyId: z.string(),
    issueId: z.string().nullable(),
    projectId: z.string().nullable(),
    runtimeType: z.string(),
    runtimeConfig: z.record(z.unknown()),
    timeoutMs: z.number(),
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

  // Approval workflow outputs
  approvalDecision: z.object({
    approved: z.boolean(),
    note: z.string().nullable(),
    decidedBy: z.string().nullable(),
  }),

  // Routine dispatch outputs
  routineDispatch: z.object({
    issueId: z.string(),
    issueIdentifier: z.string(),
    coalesced: z.boolean(),
    wakeupQueued: z.boolean(),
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
    entityCounts: z.record(z.number()),
  }),
}, {
  dbPath: smithersDbPath,
});
