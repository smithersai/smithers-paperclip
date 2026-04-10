/**
 * API helper utilities.
 *
 * Provides common functions used across all route handlers:
 * snake_case → camelCase conversion, JSON field parsing,
 * standardized error responses, and pagination.
 */

import type { Context } from "hono";

/** Convert a snake_case DB row object to camelCase for JSON output. */
export function toJson(row: any): any {
  if (row === null || row === undefined) return row;
  if (Array.isArray(row)) return row.map(toJson);
  if (typeof row !== "object") return row;

  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(row)) {
    const camelKey = key.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());
    out[camelKey] = value;
  }
  return out;
}

/** Parse a JSON text column, returning null on failure. */
export function parseJsonField(val: string | null | undefined): any {
  if (val === null || val === undefined) return null;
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
  const jsonFields = [
    "capabilities", "runtimeConfig", "permissions", "metadata",
    "envBindings", "payload", "variables", "details", "config",
    "schema", "categories", "mentionedAgents", "mentionedProjects",
    "ancestors", "refs", "sessionParams",
    "defaultGrants", "assigneeRuntimeOverrides", "executionPolicy",
    "executionState", "providerMeta", "configSchema",
    "triggerPayload", "bundleData", "logs", "result",
  ];
  const out = { ...row };
  for (const field of jsonFields) {
    if (field in out && typeof out[field] === "string") {
      out[field] = parseJsonField(out[field]);
    }
  }

  // Map DB field names to UI-expected field names
  if (entityType === "company" || out.issuePrefix !== undefined) {
    // Company: monthlyBudget (real) -> budgetMonthlyCents (cents integer)
    if ("monthlyBudget" in out) {
      out.budgetMonthlyCents = out.monthlyBudget ? Math.round(out.monthlyBudget * 100) : 0;
    }
    if ("currentMonthSpend" in out) {
      out.spentMonthlyCents = out.currentMonthSpend ? Math.round(out.currentMonthSpend * 100) : 0;
    }
    if ("requireBoardApproval" in out) {
      out.requireBoardApprovalForNewAgents = !!out.requireBoardApproval;
    }
    if ("feedbackSharing" in out) {
      out.feedbackDataSharingEnabled = !!out.feedbackSharing;
      out.feedbackDataSharingConsentAt = out.consentAt ? new Date(out.consentAt * 1000).toISOString() : null;
      out.feedbackDataSharingConsentByUserId = out.consentByUserId || null;
      out.feedbackDataSharingTermsVersion = out.termsVersion || null;
    }
    if ("logoAssetId" in out) {
      out.logoUrl = out.logoAssetId ? `/api/assets/${out.logoAssetId}/content` : null;
    }
  }

  if (entityType === "agent" || out.runtimeType !== undefined) {
    // Agent: runtimeType -> adapterType, runtimeConfig -> adapterConfig
    if ("runtimeType" in out) {
      out.adapterType = out.runtimeType;
      out.adapterConfig = out.runtimeConfig || {};
    }
    if ("monthlyBudget" in out) {
      out.budgetMonthlyCents = out.monthlyBudget ? Math.round(out.monthlyBudget * 100) : 0;
    }
    if ("currentMonthSpend" in out) {
      out.spentMonthlyCents = out.currentMonthSpend ? Math.round(out.currentMonthSpend * 100) : 0;
    }
  }

  // Convert epoch timestamps to ISO strings for the UI
  const timestampFields = [
    "createdAt", "updatedAt", "pausedAt", "startedAt", "completedAt",
    "cancelledAt", "hiddenAt", "lastHeartbeatAt", "finishedAt",
    "expiresAt", "claimedAt", "revokedAt", "decidedAt", "decisionAt",
    "archivedAt", "stoppedAt", "lastTriggeredAt", "lastEnqueuedAt",
    "lastRunAt", "lastDeliveryAt", "lastInvokedAt", "occurredAt",
    "resolvedAt", "readAt",
  ];
  for (const field of timestampFields) {
    if (field in out && typeof out[field] === "number" && out[field] > 0) {
      out[field] = new Date(out[field] * 1000).toISOString();
    }
  }

  return out;
}
