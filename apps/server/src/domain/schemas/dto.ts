/**
 * DTO serializers for Paperclip-compatible UI consumption.
 *
 * Each serializer converts a raw database row (snake_case) into the
 * camelCase shape the copied Paperclip UI expects, applying field
 * renames, JSON parsing, timestamp normalization, defaults, and
 * secret redaction in a single pass.
 */

import { enrichRow, epochToIso, parseJsonField } from "../../api/helpers.js";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const SENSITIVE_DTO_FIELDS = [
  "passwordHash",
  "keyHash",
  "tokenHash",
  "encryptedValue",
  "signingSecret",
  "executionAgentKey",
  "apiKeyClaimSecret",
] as const;

function stripSecrets<T extends Record<string, unknown>>(row: T): Omit<T, (typeof SENSITIVE_DTO_FIELDS)[number]> {
  const out = { ...row };
  for (const key of SENSITIVE_DTO_FIELDS) {
    if (key in out) delete (out as Record<string, unknown>)[key];
  }
  return out as Omit<T, (typeof SENSITIVE_DTO_FIELDS)[number]>;
}

function ensureIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value > 0 ? epochToIso(value) : null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return null;
}

function ensureJson(value: unknown, fallback: unknown = null): unknown {
  if (typeof value === "string") return parseJsonField(value) ?? fallback;
  if (value === null || value === undefined) return fallback;
  return value;
}

// ---------------------------------------------------------------------------
// Entity-specific DTO serializers
// ---------------------------------------------------------------------------

/** Company DTO — UI expects budgetMonthlyCents, logoUrl, etc. */
export function companyToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row, "company");
  dto.budgetMonthlyCents = Math.round(Number(dto.budgetMonthlyCents ?? 0));
  dto.spentMonthlyCents = Math.round(Number(dto.spentMonthlyCents ?? 0));
  dto.requireBoardApprovalForNewAgents = !!dto.requireBoardApprovalForNewAgents;
  dto.feedbackDataSharingEnabled = !!dto.feedbackDataSharingEnabled;
  dto.feedbackDataSharingConsentAt = ensureIsoTimestamp(dto.feedbackDataSharingConsentAt);
  dto.feedbackDataSharingConsentByUserId = dto.feedbackDataSharingConsentByUserId ?? null;
  dto.feedbackDataSharingTermsVersion = dto.feedbackDataSharingTermsVersion ?? null;
  dto.logoUrl = dto.logoAssetId ? `/api/assets/${dto.logoAssetId}/content` : null;
  return stripSecrets(dto);
}

/** Agent DTO — UI expects adapterType/adapterConfig, budget fields. */
export function agentToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row, "agent");
  dto.adapterType = dto.adapterType ?? dto.runtimeType ?? "process";
  dto.adapterConfig = ensureJson(dto.adapterConfig, {});
  dto.runtimeConfig = ensureJson(dto.runtimeConfig, {});
  dto.permissions = ensureJson(dto.permissions, {});
  dto.metadata = ensureJson(dto.metadata, null);
  dto.budgetMonthlyCents = Math.round(Number(dto.budgetMonthlyCents ?? 0));
  dto.spentMonthlyCents = Math.round(Number(dto.spentMonthlyCents ?? 0));
  dto.capabilities = ensureJson(dto.capabilities, null);
  return stripSecrets(dto);
}

/** Project DTO. */
export function projectToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.envBindings = ensureJson(dto.envBindings, null);
  dto.executionWorkspacePolicy = ensureJson(dto.executionWorkspacePolicy, null);
  return stripSecrets(dto);
}

/** Goal DTO. */
export function goalToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

/** Issue DTO — UI expects assigneeAgentId, assigneeUserId, etc. */
export function issueToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row, "issue");
  dto.assigneeAgentId = dto.assigneeAgentId ?? null;
  dto.assigneeUserId = dto.assigneeUserId ?? null;
  dto.assigneeAdapterOverrides = ensureJson(dto.assigneeAdapterOverrides, null);
  dto.executionPolicy = ensureJson(dto.executionPolicy, null);
  dto.executionState = ensureJson(dto.executionState, null);
  dto.executionWorkspaceSettings = ensureJson(dto.executionWorkspaceSettings, null);
  dto.ancestors = ensureJson(dto.ancestors, null);
  dto.executionWorkspaceId = dto.executionWorkspaceId ?? null;
  dto.executionWorkspacePreference = dto.executionWorkspacePreference ?? null;
  return stripSecrets(dto);
}

/** Comment DTO. */
export function commentToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

/** Heartbeat run (run) DTO. */
export function runToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.usageJson = ensureJson(dto.usageJson, null);
  dto.resultJson = ensureJson(dto.resultJson, null);
  dto.contextSnapshot = ensureJson(dto.contextSnapshot, null);
  return stripSecrets(dto);
}

/** Approval DTO — redact payload secrets. */
export function approvalToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.payload = ensureJson(dto.payload, {});
  // Redact sensitive keys within the approval payload
  if (dto.payload && typeof dto.payload === "object") {
    const payload = { ...(dto.payload as Record<string, unknown>) };
    for (const key of Object.keys(payload)) {
      if (/(?:secret|token|key|password|credential|encrypted)/i.test(key)) {
        payload[key] = "[REDACTED]";
      }
    }
    dto.payload = payload;
  }
  return stripSecrets(dto);
}

/** Run projection DTO (UI run list). */
export function runProjectionToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

/** Run summary projection DTO. */
export function runSummaryToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.costCents = Number(dto.costCents ?? 0);
  dto.inputTokens = Number(dto.inputTokens ?? 0);
  dto.cachedInputTokens = Number(dto.cachedInputTokens ?? 0);
  dto.outputTokens = Number(dto.outputTokens ?? 0);
  return stripSecrets(dto);
}

/** Approval summary projection DTO. */
export function approvalSummaryToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

/** Cost summary projection DTO. */
export function costSummaryToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.spendCents = Number(dto.spendCents ?? 0);
  dto.budgetCents = Number(dto.budgetCents ?? 0);
  dto.utilizationPercent = Number(dto.utilizationPercent ?? 0);
  return stripSecrets(dto);
}

/** Activity feed entry projection DTO. */
export function activityFeedEntryToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

/** Dashboard summary projection DTO. */
export function dashboardSummaryToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  for (const key of [
    "activeAgents", "runningAgents", "pausedAgents", "errorAgents",
    "openIssues", "inProgressIssues", "blockedIssues", "doneIssues",
    "pendingApprovals", "activeBudgetIncidents",
  ]) {
    dto[key] = Number(dto[key] ?? 0);
  }
  dto.monthSpendCents = Number(dto.monthSpendCents ?? 0);
  dto.monthBudgetCents = Number(dto.monthBudgetCents ?? 0);
  return stripSecrets(dto);
}

/** Instance settings DTO. */
export function settingsToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.value = ensureJson(dto.value, null);
  return stripSecrets(dto);
}

/** Document DTO. */
export function documentToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

/** Work product DTO. */
export function workProductToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.metadata = ensureJson(dto.metadata, null);
  return stripSecrets(dto);
}

/** Routine DTO. */
export function routineToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.variables = ensureJson(dto.variables, null);
  return stripSecrets(dto);
}

/** Routine trigger DTO — strip signing secret. */
export function routineTriggerToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

/** Budget policy DTO. */
export function budgetPolicyToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

/** Plugin DTO — parse manifest. */
export function pluginToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.manifestJson = ensureJson(dto.manifestJson, {});
  dto.categories = ensureJson(dto.categories, null);
  return stripSecrets(dto);
}

/** Secret DTO — never expose encrypted value. */
export function secretToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  delete dto.encryptedValue;
  return stripSecrets(dto);
}

/** Feedback vote DTO. */
export function feedbackVoteToDto(row: Record<string, unknown>): Record<string, unknown> {
  const dto = enrichRow(row);
  dto.redactionSummary = ensureJson(dto.redactionSummary, null);
  return stripSecrets(dto);
}

/** Asset DTO. */
export function assetToDto(row: Record<string, unknown>): Record<string, unknown> {
  return stripSecrets(enrichRow(row));
}

// ---------------------------------------------------------------------------
// Batch serializer
// ---------------------------------------------------------------------------

export function mapToDto<T extends Record<string, unknown>>(
  rows: T[],
  serializer: (row: T) => Record<string, unknown>,
): Record<string, unknown>[] {
  return rows.map(serializer);
}
