import { enrichRow } from "./helpers.js";

export type CompatibilityEntityType =
  | "company"
  | "agent"
  | "project"
  | "goal"
  | "issue"
  | "comment"
  | "heartbeatRun"
  | "approval";

const SENSITIVE_DTO_KEYS = new Set([
  "passwordhash",
  "keyhash",
  "tokenhash",
  "encryptedvalue",
  "signingsecret",
  "executionagentkey",
  "apikeyclaimsecret",
  "secretvalue",
  "rawsecret",
  "privatekey",
  "apikey",
]);

const DEFAULT_FEEDBACK_SHARING_PREFERENCE = "prompt";
const DEFAULT_BACKUP_RETENTION = {
  dailyDays: 7,
  weeklyWeeks: 4,
  monthlyMonths: 1,
};

type DashboardSummaryProjectionInput = Partial<{
  companyId: string;
  activeAgents: number;
  runningAgents: number;
  pausedAgents: number;
  errorAgents: number;
  openIssues: number;
  inProgressIssues: number;
  blockedIssues: number;
  doneIssues: number;
  monthSpendCents: number;
  monthBudgetCents: number;
  pendingApprovals: number;
  activeBudgetIncidents: number;
  pausedProjects: number;
}>;

function normalizeSensitiveKey(key: string): string {
  return key.replace(/[_-]/g, "").toLowerCase();
}

function isSensitiveDtoKey(key: string): boolean {
  return SENSITIVE_DTO_KEYS.has(normalizeSensitiveKey(key));
}

function stripSensitiveDtoFieldsDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value.toISOString() as T;
  if (Array.isArray(value)) {
    return value.map((entry) => stripSensitiveDtoFieldsDeep(entry)) as T;
  }
  if (typeof value !== "object") return value;

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveDtoKey(key)) continue;
    out[key] = stripSensitiveDtoFieldsDeep(entry);
  }
  return out as T;
}

function serializeRow(row: unknown, entityType: CompatibilityEntityType): Record<string, unknown> {
  return stripSensitiveDtoFieldsDeep(enrichRow(row, entityType));
}

export function serializeCompanyDto(row: unknown): Record<string, unknown> {
  return serializeRow(row, "company");
}

export function serializeAgentDto(row: unknown): Record<string, unknown> {
  return serializeRow(row, "agent");
}

export function serializeProjectDto(row: unknown): Record<string, unknown> {
  return serializeRow(row, "project");
}

export function serializeGoalDto(row: unknown): Record<string, unknown> {
  return serializeRow(row, "goal");
}

export function serializeIssueDto(row: unknown): Record<string, unknown> {
  return serializeRow(row, "issue");
}

export function serializeCommentDto(row: unknown): Record<string, unknown> {
  return serializeRow(row, "comment");
}

export function serializeRunDto(row: unknown): Record<string, unknown> {
  return serializeRow(row, "heartbeatRun");
}

export function serializeApprovalDto(row: unknown): Record<string, unknown> {
  return serializeRow(row, "approval");
}

export function serializeDashboardSummaryDto(input: DashboardSummaryProjectionInput): Record<string, unknown> {
  const activeAgents = Number(input.activeAgents ?? 0);
  const runningAgents = Number(input.runningAgents ?? 0);
  const pausedAgents = Number(input.pausedAgents ?? 0);
  const errorAgents = Number(input.errorAgents ?? 0);
  const openIssues = Number(input.openIssues ?? 0);
  const inProgressIssues = Number(input.inProgressIssues ?? 0);
  const blockedIssues = Number(input.blockedIssues ?? 0);
  const doneIssues = Number(input.doneIssues ?? 0);
  const monthSpendCents = Math.round(Number(input.monthSpendCents ?? 0));
  const monthBudgetCents = Math.round(Number(input.monthBudgetCents ?? 0));
  const pendingApprovals = Number(input.pendingApprovals ?? 0);
  const activeBudgetIncidents = Number(input.activeBudgetIncidents ?? 0);
  const pausedProjects = Number(input.pausedProjects ?? 0);
  const monthUtilizationPercent =
    monthBudgetCents > 0 ? Math.round((monthSpendCents / monthBudgetCents) * 100) : 0;

  return {
    companyId: input.companyId ?? null,
    agents: {
      active: activeAgents,
      running: runningAgents,
      paused: pausedAgents,
      error: errorAgents,
      total: activeAgents + runningAgents + pausedAgents + errorAgents,
    },
    tasks: {
      open: openIssues,
      inProgress: inProgressIssues,
      blocked: blockedIssues,
      done: doneIssues,
    },
    costs: {
      monthSpendCents,
      monthBudgetCents,
      monthUtilizationPercent,
    },
    pendingApprovals,
    budgets: {
      activeIncidents: activeBudgetIncidents,
      activeIncidentCount: activeBudgetIncidents,
      utilizationPercent: monthUtilizationPercent,
      pendingApprovals,
      pausedAgents,
      pausedProjects,
    },
  };
}

export function serializeSettingsDto(settings: Record<string, unknown>): Record<string, unknown> {
  const cleaned = stripSensitiveDtoFieldsDeep(settings);

  const keyboardShortcuts =
    cleaned.keyboard_shortcuts === true || cleaned.keyboardShortcuts === true;
  const censorUsernameInLogs =
    cleaned.censor_username_in_logs === true || cleaned.censorUsernameInLogs === true;

  const feedbackPreferenceRaw =
    cleaned.feedback_data_sharing_preference ?? cleaned.feedbackDataSharingPreference;
  const feedbackDataSharingPreference =
    feedbackPreferenceRaw === "allowed" ||
    feedbackPreferenceRaw === "not_allowed" ||
    feedbackPreferenceRaw === "prompt"
      ? feedbackPreferenceRaw
      : DEFAULT_FEEDBACK_SHARING_PREFERENCE;

  const backupRetentionRaw = cleaned.backup_retention ?? cleaned.backupRetention;
  const backupRetention =
    backupRetentionRaw && typeof backupRetentionRaw === "object"
      ? {
          dailyDays: Number((backupRetentionRaw as Record<string, unknown>).dailyDays ?? DEFAULT_BACKUP_RETENTION.dailyDays),
          weeklyWeeks: Number((backupRetentionRaw as Record<string, unknown>).weeklyWeeks ?? DEFAULT_BACKUP_RETENTION.weeklyWeeks),
          monthlyMonths: Number((backupRetentionRaw as Record<string, unknown>).monthlyMonths ?? DEFAULT_BACKUP_RETENTION.monthlyMonths),
        }
      : DEFAULT_BACKUP_RETENTION;

  return {
    ...cleaned,
    keyboardShortcuts,
    keyboard_shortcuts: keyboardShortcuts,
    censorUsernameInLogs,
    censor_username_in_logs: censorUsernameInLogs,
    feedbackDataSharingPreference,
    feedback_data_sharing_preference: feedbackDataSharingPreference,
    backupRetention,
    backup_retention: backupRetention,
  };
}

export function serializeProjectionDto(row: unknown, projectionType: "run" | "approval" | "cost" | "activity" | "plugin" | "budget") {
  switch (projectionType) {
    case "run":
      return serializeRunDto(row);
    case "approval":
      return serializeApprovalDto(row);
    default:
      return stripSensitiveDtoFieldsDeep(enrichRow(row));
  }
}
