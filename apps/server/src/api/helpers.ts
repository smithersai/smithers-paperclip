/**
 * API helper utilities.
 *
 * Provides common functions used across all route handlers:
 * snake_case → camelCase conversion, JSON field parsing,
 * standardized error responses, and pagination.
 */

import type { Context } from "hono";
import type { Actor } from "./middleware/auth.js";

/** Convert a snake_case DB row object to camelCase. */
function camelizeRow(row: any): any {
  if (row === null || row === undefined) return row;
  if (Array.isArray(row)) return row.map(camelizeRow);
  if (row instanceof Date) return row.toISOString();
  if (typeof row !== "object") return row;

  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(row)) {
    const camelKey = key.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());
    out[camelKey] = value;
  }
  return out;
}

/** Convert a snake_case DB row object to the UI JSON shape. */
export function toJson(row: any): any {
  return enrichRow(row);
}

/** Parse a JSON text column, returning null on failure. */
export function parseJsonField(val: any): any {
  if (val === null || val === undefined) return null;
  if (typeof val !== "string") return val;
  try {
    return JSON.parse(val);
  } catch {
    return null;
  }
}

/** Return a standardized HTTP error response. */
export function httpError(c: Context, status: number, code: string, message: string) {
  return c.json({ error: { code, message } }, status as any);
}

/** Check whether an actor is allowed to access a company-scoped resource. */
export function canActorAccessCompany(actor: Actor | undefined, companyId: string): boolean {
  // Anonymous actors were previously treated inconsistently by route helpers.
  if (!actor || actor.type === "none") return false;
  if (actor.type === "board" && actor.id === "__local_board__") return true;
  return actor.companyIds.includes(companyId);
}

/** Return an auth/scoping error response when the current actor cannot access a company. */
export function requireCompanyAccess(c: Context, companyId: string) {
  const actor = c.get("actor") as Actor | undefined;
  if (canActorAccessCompany(actor, companyId)) return null;
  const status = !actor || actor.type === "none" ? 401 : 403;
  const code = status === 401 ? "UNAUTHORIZED" : "FORBIDDEN";
  const message = status === 401 ? "Authentication required" : "Access denied";
  return httpError(c, status, code, message);
}

/** Extract pagination params from query string. */
export function paginate(c: Context): { limit: number; offset: number } {
  const limit = Math.min(Math.max(parseInt(c.req.query("limit") ?? "50", 10) || 50, 1), 200);
  const offset = Math.max(parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);
  return { limit, offset };
}

/** Convert a camelCase or mixed object to snake_case for DB inserts. */
export function toSnake(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    const snakeKey = key.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
    out[snakeKey] = value;
  }
  return out;
}

/** Get current Unix epoch seconds. */
export function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/** Convert Unix epoch seconds/milliseconds to an ISO string. */
export function epochToIso(value: number): string {
  const millis = value > 1_000_000_000_000 ? value : value * 1000;
  return new Date(millis).toISOString();
}

function isTimestampField(key: string): boolean {
  return key === "timestamp" ? false : /(?:At|Start|End)$/.test(key);
}

/** Recursively normalize timestamp-like fields in ad hoc response objects. */
export function normalizeResponseTimestamps(value: any): any {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(normalizeResponseTimestamps);
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "object") return value;

  const out: Record<string, any> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "number" && isTimestampField(key)) {
      out[key] = item > 0 ? epochToIso(item) : null;
    } else {
      out[key] = normalizeResponseTimestamps(item);
    }
  }
  return out;
}

/** Generate a URL-safe slug from a name. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

/** Enrich a DB row by parsing known JSON text columns into objects. */
export function enrichRow(row: any, entityType?: string): any {
  if (!row) return row;
  if (Array.isArray(row)) return row.map((item) => enrichRow(item, entityType));
  const jsonFields = [
    "adapterConfig", "capabilities", "runtimeConfig", "permissions", "metadata",
    "envBindings", "payload", "variables", "details", "config", "data",
    "schema", "categories", "mentionedAgents", "mentionedProjects",
    "ancestors", "refs", "sessionParams", "sessionParamsJson", "stateJson",
    "defaultGrants", "assigneeRuntimeOverrides", "executionPolicy",
    "executionState", "providerMeta", "configSchema",
    "triggerPayload", "bundleData", "logs", "result", "usageJson",
    "resultJson", "contextSnapshot", "metadataJson", "stopPolicy",
    "manifestJson", "configJson", "valueJson", "headers", "changedKeys",
    "beforeConfig", "afterConfig",
    "targetSummary", "payloadSnapshot", "redactionSummary", "privacy", "integrity",
  ];
  const out = { ...camelizeRow(row) };
  for (const field of jsonFields) {
    if (field in out && typeof out[field] === "string") {
      out[field] = parseJsonField(out[field]);
    }
  }

  // Redact sensitive storage columns so SELECT * responses cannot leak secrets.
  const sensitiveFields = [
    "passwordHash",
    "keyHash",
    "tokenHash",
    "encryptedValue",
    "signingSecret",
    "executionAgentKey",
    "apiKeyClaimSecret",
  ];
  for (const field of sensitiveFields) {
    if (field in out) delete out[field];
  }

  // Map DB field names to UI-expected field names
  if (entityType === "company" || out.issuePrefix !== undefined) {
    if (!("budgetMonthlyCents" in out) && "monthlyBudget" in out) {
      out.budgetMonthlyCents = out.monthlyBudget ?? 0;
    }
    if (!("spentMonthlyCents" in out) && "currentMonthSpend" in out) {
      out.spentMonthlyCents = out.currentMonthSpend ?? 0;
    }
    if (!("requireBoardApprovalForNewAgents" in out) && "requireBoardApproval" in out) {
      out.requireBoardApprovalForNewAgents = !!out.requireBoardApproval;
    }
    if (!("feedbackDataSharingEnabled" in out) && "feedbackSharing" in out) {
      out.feedbackDataSharingEnabled = !!out.feedbackSharing;
    }
    if (!("feedbackDataSharingConsentAt" in out)) {
      out.feedbackDataSharingConsentAt = out.consentAt ? epochToIso(out.consentAt) : null;
    }
    if (!("feedbackDataSharingConsentByUserId" in out)) {
      out.feedbackDataSharingConsentByUserId = out.consentByUserId || null;
    }
    if (!("feedbackDataSharingTermsVersion" in out)) {
      out.feedbackDataSharingTermsVersion = out.termsVersion || null;
    }
    if ("logoAssetId" in out) {
      out.logoUrl = out.logoAssetId ? `/api/assets/${out.logoAssetId}/content` : null;
    }
    out.budgetMonthlyCents = Math.round(Number(out.budgetMonthlyCents ?? 0));
    out.spentMonthlyCents = Math.round(Number(out.spentMonthlyCents ?? 0));
    out.requireBoardApprovalForNewAgents = !!out.requireBoardApprovalForNewAgents;
    out.feedbackDataSharingEnabled = !!out.feedbackDataSharingEnabled;
  }

  if (entityType === "agent" || out.runtimeType !== undefined || out.adapterType !== undefined) {
    if (!("adapterType" in out) && "runtimeType" in out) {
      out.adapterType = out.runtimeType;
    }
    if (!("adapterConfig" in out)) {
      out.adapterConfig = out.runtimeConfig || {};
    }
    if (!("runtimeConfig" in out)) {
      out.runtimeConfig = {};
    }
    if (!("budgetMonthlyCents" in out) && "monthlyBudget" in out) {
      out.budgetMonthlyCents = out.monthlyBudget ?? 0;
    }
    if (!("spentMonthlyCents" in out) && "currentMonthSpend" in out) {
      out.spentMonthlyCents = out.currentMonthSpend ?? 0;
    }
    out.adapterConfig = out.adapterConfig || {};
    out.runtimeConfig = out.runtimeConfig || {};
    out.permissions = out.permissions || {};
    out.budgetMonthlyCents = Math.round(Number(out.budgetMonthlyCents ?? 0));
    out.spentMonthlyCents = Math.round(Number(out.spentMonthlyCents ?? 0));
  }

  if (entityType === "issue" || out.issueNumber !== undefined || out.identifier !== undefined) {
    if (!("assigneeAgentId" in out) && "agentAssigneeId" in out) {
      out.assigneeAgentId = out.agentAssigneeId ?? null;
    }
    if (!("assigneeUserId" in out) && "humanAssigneeId" in out) {
      out.assigneeUserId = out.humanAssigneeId ?? null;
    }
    if (!("assigneeAdapterOverrides" in out) && "assigneeRuntimeOverrides" in out) {
      out.assigneeAdapterOverrides = out.assigneeRuntimeOverrides ?? null;
    }
    if (!("executionAgentNameKey" in out) && "executionAgentKey" in out) {
      out.executionAgentNameKey = out.executionAgentKey ?? null;
    }
    if (!("executionLockedAt" in out) && "executionLockAt" in out) {
      out.executionLockedAt = out.executionLockAt ?? null;
    }
    if (!("createdByAgentId" in out)) {
      out.createdByAgentId = out.creatorType === "agent" ? out.creatorId ?? null : null;
    }
    if (!("createdByUserId" in out)) {
      out.createdByUserId = out.creatorType !== "agent" ? out.creatorId ?? null : null;
    }
    if (!("executionWorkspaceSettings" in out)) {
      out.executionWorkspaceSettings = null;
    }
    out.assigneeAgentId = out.assigneeAgentId ?? null;
    out.assigneeUserId = out.assigneeUserId ?? null;
    out.assigneeAdapterOverrides = out.assigneeAdapterOverrides ?? null;
    out.executionAgentNameKey = out.executionAgentNameKey ?? null;
    out.executionLockedAt = out.executionLockedAt ?? null;
    out.executionWorkspaceId = out.executionWorkspaceId ?? null;
    out.executionWorkspacePreference = out.executionWorkspacePreference ?? null;
  }

  // Convert epoch timestamps to ISO strings for the UI
  const timestampFields = [
    "createdAt", "updatedAt", "pausedAt", "startedAt", "completedAt",
    "cancelledAt", "hiddenAt", "lastHeartbeatAt", "finishedAt",
    "expiresAt", "claimedAt", "revokedAt", "decidedAt", "decisionAt",
    "archivedAt", "stoppedAt", "lastTriggeredAt", "lastEnqueuedAt",
    "lastRunAt", "lastDeliveryAt", "lastInvokedAt", "occurredAt",
    "resolvedAt", "readAt", "installedAt", "nextRunAt", "lastFiredAt",
    "triggeredAt", "requestedAt", "lastUsedAt", "openedAt", "closedAt",
    "cleanupEligibleAt", "processStartedAt", "executionLockAt",
    "approvedAt", "lastCrashAt", "nextRestartAt", "windowStart", "windowEnd",
  ];
  for (const field of timestampFields) {
    if (field in out && typeof out[field] === "number") {
      out[field] = out[field] > 0 ? epochToIso(out[field]) : null;
    }
  }

  if ("executionLockAt" in out && !("executionLockedAt" in out)) {
    out.executionLockedAt = out.executionLockAt;
  }

  return out;
}
