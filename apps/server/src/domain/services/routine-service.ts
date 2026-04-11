/**
 * Routine domain service.
 *
 * Manages routine CRUD, variable interpolation, trigger management,
 * concurrency/catch-up policies, and routine run history.
 */

import { randomBytes, randomUUID } from "node:crypto";
import type { SmithersWorkflow } from "smithers-orchestrator";
import { resolveConfig } from "../../config.js";
import { getSqlite } from "../db/client.js";
import { toCamel, parseJson, nowEpoch, buildSetClause } from "./helpers.js";
import { assertCompanyOwnership } from "./invariants.js";
import { stripSensitiveFields } from "./redaction.js";

function db() {
  return getSqlite();
}

function ensureEntityCompany(
  companyId: string,
  table: "routines" | "projects" | "goals" | "issues" | "company_secrets",
  id: string | null | undefined,
  entityLabel: string,
) {
  if (!id) return;
  const row = db()
    .prepare(`SELECT company_id FROM ${table} WHERE id = ?`)
    .get(id) as { company_id: string } | undefined;
  assertCompanyOwnership(companyId, row?.company_id, entityLabel);
}

function ensureRoutineAssignee(companyId: string, assigneeId: string | null | undefined) {
  if (!assigneeId) return;
  const row = db()
    .prepare("SELECT company_id, status FROM agents WHERE id = ?")
    .get(assigneeId) as { company_id: string; status: string | null } | undefined;
  assertCompanyOwnership(companyId, row?.company_id, "Routine assignee");
  if (row?.status === "terminated" || row?.status === "pending_approval") {
    throw new Error("Pending approval and terminated agents cannot be assigned to routines");
  }
}

function validateRoutineReferences(
  companyId: string,
  refs: {
    projectId?: string | null;
    goalId?: string | null;
    parentIssueId?: string | null;
    assigneeId?: string | null;
  },
) {
  ensureEntityCompany(companyId, "projects", refs.projectId ?? null, "Project");
  ensureEntityCompany(companyId, "goals", refs.goalId ?? null, "Goal");
  ensureEntityCompany(companyId, "issues", refs.parentIssueId ?? null, "Parent issue");
  ensureRoutineAssignee(companyId, refs.assigneeId ?? null);
}

const ROUTINE_CATCH_UP_CAP = Number.parseInt(process.env.ROUTINE_CATCH_UP_CAP ?? "5", 10) || 5;
const schemaEnsured = new WeakSet<object>();

type RoutineDispatchSource = "schedule" | "webhook" | "api" | "manual";

type RoutineDispatchRequest = {
  companyId: string;
  routineId: string;
  triggerId?: string | null;
  source: RoutineDispatchSource;
  payload?: Record<string, unknown>;
  idempotencyKey?: string | null;
  createdStatus?: string;
};

type RoutineDispatchResult = {
  run: Record<string, any>;
  runId: string;
  issueId: string;
  issueIdentifier: string;
  coalesced: boolean;
  skipped: boolean;
  wakeupQueued: boolean;
};

type CronField = {
  raw: string;
  wildcard: boolean;
  values: Set<number>;
};

type ParsedCron = {
  minute: CronField;
  hour: CronField;
  dayOfMonth: CronField;
  month: CronField;
  dayOfWeek: CronField;
};

type GatewayLike = {
  register: (
    key: string,
    workflow: SmithersWorkflow<any>,
    options?: { schedule?: string },
  ) => GatewayLike;
};

function hydrateRoutine(row: Record<string, any>): Record<string, any> {
  const routine = toCamel(row);
  routine.variables = parseJson(row.variables);
  return routine;
}

function hydrateRun(row: Record<string, any>): Record<string, any> {
  const run = toCamel(row);
  run.triggerPayload = parseJson(row.trigger_payload) ?? {};
  return run;
}

function redactTriggerSecret(trigger: Record<string, any>): Record<string, any> {
  // Trigger service responses used to include signingSecret, which can leak webhook verification secrets.
  return stripSensitiveFields(trigger, ["signingSecret", "signing_secret"]);
}

function tableColumns(table: string): Set<string> {
  const rows = db().prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

function addColumnIfMissing(table: string, columns: Set<string>, name: string, definition: string) {
  if (columns.has(name)) return;
  db().exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  columns.add(name);
}

function ensureRoutineSchedulingSchema() {
  const database = db();
  if (schemaEnsured.has(database)) return;

  const triggerColumns = tableColumns("routine_triggers");
  addColumnIfMissing("routine_triggers", triggerColumns, "label", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "type", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "kind", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "cron_expression", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "timezone", "TEXT DEFAULT 'UTC'");
  addColumnIfMissing("routine_triggers", triggerColumns, "enabled", "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing("routine_triggers", triggerColumns, "next_run_at", "INTEGER");
  addColumnIfMissing("routine_triggers", triggerColumns, "last_fired_at", "INTEGER");
  addColumnIfMissing("routine_triggers", triggerColumns, "last_result", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "public_trigger_id", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "public_id", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "signing_mode", "TEXT DEFAULT 'none'");
  addColumnIfMissing("routine_triggers", triggerColumns, "signing_secret", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "secret_id", "TEXT");
  addColumnIfMissing("routine_triggers", triggerColumns, "replay_window_sec", "INTEGER");
  addColumnIfMissing("routine_triggers", triggerColumns, "last_rotated_at", "INTEGER");

  const runColumns = tableColumns("routine_runs");
  addColumnIfMissing("routine_runs", runColumns, "triggered_at", "INTEGER");
  addColumnIfMissing("routine_runs", runColumns, "coalesced_into_run_id", "TEXT");

  db()
    .prepare("UPDATE routine_triggers SET enabled = 1 WHERE enabled IS NULL")
    .run();
  db()
    .prepare("UPDATE routine_triggers SET kind = type WHERE kind IS NULL AND type IS NOT NULL")
    .run();
  db()
    .prepare("UPDATE routine_triggers SET type = kind WHERE type IS NULL AND kind IS NOT NULL")
    .run();
  db()
    .prepare("UPDATE routine_triggers SET public_id = public_trigger_id WHERE public_id IS NULL AND public_trigger_id IS NOT NULL")
    .run();

  schemaEnsured.add(database);
}

function triggerKind(trigger: Record<string, any>): string {
  return trigger.type ?? trigger.kind;
}

function triggerWebhookPublicId(trigger: Record<string, any>): string | null {
  return trigger.public_id ?? trigger.public_trigger_id ?? null;
}

function scheduleCronId(triggerId: string): string {
  return `gateway:routine.${triggerId}`;
}

function gatewayRpcEndpoint(): string {
  const config = resolveConfig();
  const explicitPort = process.env.SMITHERS_GATEWAY_PORT;
  const port = explicitPort ? Number.parseInt(explicitPort, 10) : config.port + 1;
  return `http://127.0.0.1:${port}/rpc`;
}

async function gatewayRpc(method: string, params: Record<string, unknown>) {
  const token = process.env.SMITHERS_GATEWAY_TOKEN ?? "internal";
  const response = await fetch(gatewayRpcEndpoint(), {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Connection": "close",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      id: randomUUID(),
      method,
      params,
    }),
  });
  const body = await response.json().catch(() => null) as
    | { ok?: boolean; payload?: unknown; error?: { code?: string; message?: string } }
    | null;

  if (!response.ok || !body?.ok) {
    const message = body?.error?.message ?? `Gateway RPC failed with HTTP ${response.status}`;
    const error = new Error(message) as Error & { code?: string };
    error.code = body?.error?.code;
    throw error;
  }

  return body.payload;
}

function warnGatewaySync(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[paperclip-smithers] routine cron sync skipped: ${message}`);
}

function valueFromPath(source: Record<string, unknown>, path: string): unknown {
  if (Object.prototype.hasOwnProperty.call(source, path)) return source[path];
  let cursor: unknown = source;
  for (const part of path.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

function variableDefaults(variables: unknown): Record<string, unknown> {
  if (!variables) return {};
  if (Array.isArray(variables)) {
    const defaults: Record<string, unknown> = {};
    for (const variable of variables) {
      if (!variable || typeof variable !== "object") continue;
      const record = variable as Record<string, unknown>;
      const name = record.name;
      if (typeof name === "string") {
        defaults[name] = record.default ?? record.defaultValue ?? "";
      }
    }
    return defaults;
  }
  if (typeof variables === "object") {
    return variables as Record<string, unknown>;
  }
  return {};
}

function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function interpolateTemplate(
  template: string | null | undefined,
  payload: Record<string, unknown>,
  variables: unknown,
): string {
  if (!template) return "";
  const defaults = variableDefaults(variables);
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const payloadValue = valueFromPath(payload, key);
    const value = payloadValue !== undefined ? payloadValue : valueFromPath(defaults, key);
    return stringifyTemplateValue(value);
  });
}

function monthName(value: string): number | null {
  const names: Record<string, number> = {
    jan: 1,
    feb: 2,
    mar: 3,
    apr: 4,
    may: 5,
    jun: 6,
    jul: 7,
    aug: 8,
    sep: 9,
    oct: 10,
    nov: 11,
    dec: 12,
  };
  return names[value.toLowerCase()] ?? null;
}

function weekdayName(value: string): number | null {
  const names: Record<string, number> = {
    sun: 0,
    mon: 1,
    tue: 2,
    wed: 3,
    thu: 4,
    fri: 5,
    sat: 6,
  };
  return names[value.toLowerCase()] ?? null;
}

function parseCronNumber(value: string, min: number, max: number, nameParser?: (value: string) => number | null): number {
  const named = nameParser?.(value);
  const parsed = named ?? Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid cron value: ${value}`);
  }
  return parsed;
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  options: { normalize?: (value: number) => number; nameParser?: (value: string) => number | null } = {},
): CronField {
  const value = raw.trim().toLowerCase();
  const wildcard = value === "*" || value === "?";
  const values = new Set<number>();
  const normalize = options.normalize ?? ((item: number) => item);

  if (wildcard) {
    for (let current = min; current <= max; current += 1) values.add(normalize(current));
    return { raw, wildcard: true, values };
  }

  for (const segment of value.split(",")) {
    const [rangePart, stepPart] = segment.split("/");
    const step = stepPart ? Number.parseInt(stepPart, 10) : 1;
    if (!Number.isFinite(step) || step <= 0) throw new Error(`Invalid cron step: ${segment}`);

    let start: number;
    let end: number;
    if (rangePart === "*" || rangePart === "?") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [rangeStart, rangeEnd] = rangePart.split("-");
      start = parseCronNumber(rangeStart, min, max, options.nameParser);
      end = parseCronNumber(rangeEnd, min, max, options.nameParser);
    } else {
      start = parseCronNumber(rangePart, min, max, options.nameParser);
      end = stepPart ? max : start;
    }

    if (end < start) throw new Error(`Invalid cron range: ${segment}`);
    for (let current = start; current <= end; current += step) values.add(normalize(current));
  }

  return { raw, wildcard: false, values };
}

function parseCronExpression(expression: string): ParsedCron {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error("Only five-field cron expressions are supported");
  }
  return {
    minute: parseCronField(parts[0], 0, 59),
    hour: parseCronField(parts[1], 0, 23),
    dayOfMonth: parseCronField(parts[2], 1, 31),
    month: parseCronField(parts[3], 1, 12, { nameParser: monthName }),
    dayOfWeek: parseCronField(parts[4], 0, 7, {
      normalize: (value) => (value === 7 ? 0 : value),
      nameParser: weekdayName,
    }),
  };
}

function zonedParts(date: Date, timezone: string) {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
  }

  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const weekday = weekdayName(get("weekday")) ?? 0;
  return {
    minute: Number.parseInt(get("minute"), 10),
    hour: Number.parseInt(get("hour"), 10),
    dayOfMonth: Number.parseInt(get("day"), 10),
    month: Number.parseInt(get("month"), 10),
    dayOfWeek: weekday,
  };
}

function cronMatches(parsed: ParsedCron, parts: ReturnType<typeof zonedParts>): boolean {
  const monthMatches = parsed.month.values.has(parts.month);
  const hourMatches = parsed.hour.values.has(parts.hour);
  const minuteMatches = parsed.minute.values.has(parts.minute);
  const dayOfMonthMatches = parsed.dayOfMonth.values.has(parts.dayOfMonth);
  const dayOfWeekMatches = parsed.dayOfWeek.values.has(parts.dayOfWeek);
  const dayMatches =
    !parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard
      ? dayOfMonthMatches || dayOfWeekMatches
      : dayOfMonthMatches && dayOfWeekMatches;

  return monthMatches && dayMatches && hourMatches && minuteMatches;
}

function computeNextRunAt(
  cronExpression: string | null | undefined,
  timezone = "UTC",
  afterEpoch = nowEpoch(),
): number | null {
  if (!cronExpression) return null;
  const parsed = parseCronExpression(cronExpression);
  let candidate = Math.floor(afterEpoch / 60) * 60 + 60;
  const maxCandidate = candidate + 60 * 24 * 366 * 2 * 60;

  while (candidate <= maxCandidate) {
    if (cronMatches(parsed, zonedParts(new Date(candidate * 1000), timezone))) {
      return candidate;
    }
    candidate += 60;
  }
  return null;
}

function normalizePayload(payload: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!payload || typeof payload !== "object") return {};
  return payload;
}

function insertRoutineRun(params: {
  id: string;
  routineId: string;
  companyId: string;
  triggerId?: string | null;
  source: string;
  payload: Record<string, unknown>;
  idempotencyKey?: string | null;
  linkedIssueId?: string | null;
  coalescedRunId?: string | null;
  status: string;
  failureReason?: string | null;
  now: number;
}) {
  db()
    .prepare(
      `INSERT INTO routine_runs (
        id, routine_id, company_id, trigger_id, source, trigger_payload, idempotency_key,
        linked_issue_id, coalesced_run_id, coalesced_into_run_id, status, failure_reason,
        triggered_at, completed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.id,
      params.routineId,
      params.companyId,
      params.triggerId ?? null,
      params.source,
      JSON.stringify(params.payload),
      params.idempotencyKey ?? null,
      params.linkedIssueId ?? null,
      params.coalescedRunId ?? null,
      params.coalescedRunId ?? null,
      params.status,
      params.failureReason ?? null,
      params.now,
      params.status === "pending" ? null : params.now,
      params.now,
      params.now,
    );
}

function runResultFromRow(row: Record<string, any>, coalesced = false, skipped = false): RoutineDispatchResult {
  const issue = row.linked_issue_id
    ? db()
        .prepare("SELECT id, identifier FROM issues WHERE id = ?")
        .get(row.linked_issue_id) as Record<string, any> | undefined
    : undefined;
  const run = hydrateRun(row);
  return {
    run,
    runId: row.id,
    issueId: issue?.id ?? row.linked_issue_id ?? "",
    issueIdentifier: issue?.identifier ?? "",
    coalesced,
    skipped,
    wakeupQueued: false,
  };
}

export const routineService = {
  ensureRoutineSchedulingSchema,
  computeNextRunAt,
  interpolateTemplate,

  /** List routines for a company. */
  list(companyId: string) {
    ensureRoutineSchedulingSchema();
    const rows = db()
      .prepare("SELECT * FROM routines WHERE company_id = ? ORDER BY created_at DESC")
      .all(companyId) as Record<string, any>[];
    return rows.map(hydrateRoutine);
  },

  /** Fetch a routine by id for a company. */
  getById(companyId: string, id: string) {
    ensureRoutineSchedulingSchema();
    const row = db()
      .prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? hydrateRoutine(row) : null;
  },

  /** Create a routine for a company. */
  create(
    companyId: string,
    data: {
      title: string;
      description?: string;
      projectId?: string;
      goalId?: string;
      parentIssueId?: string;
      assigneeId?: string;
      priority?: string;
      status?: string;
      concurrencyPolicy?: string;
      catchUpPolicy?: string;
      variables?: any[];
      createdById?: string;
    },
  ) {
    ensureRoutineSchedulingSchema();
    const id = randomUUID();
    const now = nowEpoch();
    validateRoutineReferences(companyId, {
      projectId: data.projectId ?? null,
      goalId: data.goalId ?? null,
      parentIssueId: data.parentIssueId ?? null,
      assigneeId: data.assigneeId ?? null,
    });

    db()
      .prepare(
        `INSERT INTO routines (id, company_id, project_id, goal_id, parent_issue_id, title, description,
         assignee_id, priority, status, concurrency_policy, catch_up_policy, variables,
         created_by_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.projectId ?? null,
        data.goalId ?? null,
        data.parentIssueId ?? null,
        data.title,
        data.description ?? null,
        data.assigneeId ?? null,
        data.priority ?? "medium",
        data.status ?? "active",
        data.concurrencyPolicy ?? "coalesce_if_active",
        data.catchUpPolicy ?? "skip_missed",
        data.variables ? JSON.stringify(data.variables) : "[]",
        data.createdById ?? null,
        now,
        now,
      );

    return this.getById(companyId, id);
  },

  /** Update a routine for a company. */
  update(companyId: string, id: string, data: Record<string, any>) {
    ensureRoutineSchedulingSchema();
    const current = db()
      .prepare("SELECT project_id, goal_id, parent_issue_id, assignee_id FROM routines WHERE id = ? AND company_id = ?")
      .get(id, companyId) as
      | {
          project_id: string | null;
          goal_id: string | null;
          parent_issue_id: string | null;
          assignee_id: string | null;
        }
      | undefined;
    if (!current) return null;

    validateRoutineReferences(companyId, {
      projectId: "projectId" in data ? data.projectId ?? null : current.project_id,
      goalId: "goalId" in data ? data.goalId ?? null : current.goal_id,
      parentIssueId: "parentIssueId" in data ? data.parentIssueId ?? null : current.parent_issue_id,
      assigneeId: "assigneeId" in data ? data.assigneeId ?? null : current.assignee_id,
    });

    if ("variables" in data && Array.isArray(data.variables)) {
      data.variables = JSON.stringify(data.variables);
    }

    const { clause, params } = buildSetClause(data, [
      "title",
      "description",
      "projectId",
      "goalId",
      "parentIssueId",
      "assigneeId",
      "priority",
      "status",
      "concurrencyPolicy",
      "catchUpPolicy",
      "variables",
      "updatedById",
    ]);
    if (!clause) return this.getById(companyId, id);

    const now = nowEpoch();
    db()
      .prepare(`UPDATE routines SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
      .run(...params, now, id, companyId);

    return this.getById(companyId, id);
  },

  /** Delete a routine for a company. */
  delete(companyId: string, id: string) {
    ensureRoutineSchedulingSchema();
    db().prepare("DELETE FROM routines WHERE id = ? AND company_id = ?").run(id, companyId);
  },

  // ── Trigger management ──

  /** Add a trigger to a routine. */
  addTrigger(
    companyId: string,
    routineId: string,
    data: {
      type?: string;
      kind?: string;
      label?: string;
      enabled?: boolean;
      cronExpression?: string;
      timezone?: string;
      publicTriggerId?: string;
      publicId?: string;
      signingMode?: string;
      signingSecret?: string;
      replayWindowSec?: number;
      secretId?: string;
      lastRotatedAt?: number;
    },
  ) {
    ensureRoutineSchedulingSchema();
    ensureEntityCompany(companyId, "routines", routineId, "Routine");
    ensureEntityCompany(companyId, "company_secrets", data.secretId ?? null, "Secret");
    const type = data.type ?? data.kind;
    if (!type) {
      throw new Error("Trigger type is required");
    }

    const id = randomUUID();
    const now = nowEpoch();
    const publicTriggerId =
      data.publicTriggerId ?? data.publicId ?? (type === "webhook" ? randomUUID() : null);
    const signingMode = data.signingMode ?? "none";
    const nextRunAt =
      type === "schedule" ? computeNextRunAt(data.cronExpression, data.timezone ?? "UTC", now) : null;
    const signingSecret =
      data.signingSecret ??
      (type === "webhook" && signingMode !== "none" ? randomBytes(24).toString("hex") : null);
    const lastRotatedAt = signingSecret ? data.lastRotatedAt ?? now : null;

    db()
      .prepare(
        `INSERT INTO routine_triggers (
          id, routine_id, company_id, type, kind, label, enabled, cron_expression, timezone, next_run_at,
          public_trigger_id, public_id, signing_mode, signing_secret, secret_id, replay_window_sec, last_rotated_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        routineId,
        companyId,
        type,
        type,
        data.label ?? null,
        data.enabled ?? true ? 1 : 0,
        data.cronExpression ?? null,
        data.timezone ?? "UTC",
        nextRunAt,
        publicTriggerId,
        publicTriggerId,
        signingMode,
        signingSecret,
        data.secretId ?? null,
        data.replayWindowSec ?? null,
        lastRotatedAt,
        now,
        now,
      );

    const row = db().prepare("SELECT * FROM routine_triggers WHERE id = ?").get(id) as Record<string, any>;
    return redactTriggerSecret(toCamel(row));
  },

  /** Update a routine trigger. */
  updateTrigger(companyId: string, routineId: string, triggerId: string, data: Record<string, any>) {
    ensureRoutineSchedulingSchema();
    ensureEntityCompany(companyId, "routines", routineId, "Routine");
    if ("secretId" in data) {
      ensureEntityCompany(companyId, "company_secrets", data.secretId ?? null, "Secret");
    }
    if ("type" in data && !("kind" in data)) data.kind = data.type;
    if ("kind" in data && !("type" in data)) data.type = data.kind;
    if ("publicTriggerId" in data && !("publicId" in data)) data.publicId = data.publicTriggerId;
    if ("publicId" in data && !("publicTriggerId" in data)) data.publicTriggerId = data.publicId;

    const existing = db()
      .prepare("SELECT * FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?")
      .get(triggerId, routineId, companyId) as Record<string, any> | undefined;
    if (!existing) return null;

    const nextType = data.type ?? existing.type ?? existing.kind;
    const nextCron = data.cronExpression ?? existing.cron_expression;
    const nextTimezone = data.timezone ?? existing.timezone ?? "UTC";
    const nextEnabled = data.enabled ?? existing.enabled ?? 1;
    if (
      nextType === "schedule" &&
      ("cronExpression" in data || "timezone" in data || "type" in data || "kind" in data || "enabled" in data)
    ) {
      data.nextRunAt = nextEnabled ? computeNextRunAt(nextCron, nextTimezone, nowEpoch()) : null;
    }
    if (nextType !== "schedule" && ("type" in data || "kind" in data)) {
      data.nextRunAt = null;
    }
    if ("signingSecret" in data && !("lastRotatedAt" in data)) {
      data.lastRotatedAt = data.signingSecret ? nowEpoch() : null;
    }

    const { clause, params } = buildSetClause(data, [
      "label",
      "type",
      "kind",
      "enabled",
      "cronExpression",
      "timezone",
      "nextRunAt",
      "publicTriggerId",
      "publicId",
      "signingMode",
      "signingSecret",
      "secretId",
      "replayWindowSec",
      "lastRotatedAt",
    ]);
    if (!clause) {
      const row = db()
        .prepare("SELECT * FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?")
        .get(triggerId, routineId, companyId) as Record<string, any> | undefined;
      return row ? redactTriggerSecret(toCamel(row)) : null;
    }

    const now = nowEpoch();
    db()
      .prepare(
        `UPDATE routine_triggers SET ${clause}, updated_at = ? WHERE id = ? AND routine_id = ? AND company_id = ?`,
      )
      .run(...params, now, triggerId, routineId, companyId);

    const row = db()
      .prepare("SELECT * FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?")
      .get(triggerId, routineId, companyId) as Record<string, any> | undefined;
    return row ? redactTriggerSecret(toCamel(row)) : null;
  },

  /** Delete a routine trigger. */
  deleteTrigger(companyId: string, routineId: string, triggerId: string) {
    ensureRoutineSchedulingSchema();
    db()
      .prepare("DELETE FROM routine_triggers WHERE id = ? AND routine_id = ? AND company_id = ?")
      .run(triggerId, routineId, companyId);
  },

  /** Rotate webhook signing secret for a trigger. */
  rotateTriggerSecret(companyId: string, triggerId: string, signingSecret?: string) {
    ensureRoutineSchedulingSchema();
    const trigger = db()
      .prepare("SELECT * FROM routine_triggers WHERE id = ? AND company_id = ?")
      .get(triggerId, companyId) as Record<string, any> | undefined;
    if (!trigger) return null;
    if (triggerKind(trigger) !== "webhook") {
      throw new Error("Secret rotation is only supported for webhook triggers");
    }

    const nextSecret = signingSecret ?? randomBytes(24).toString("hex");
    const nextMode = trigger.signing_mode && trigger.signing_mode !== "none"
      ? trigger.signing_mode
      : "bearer";
    const now = nowEpoch();
    db()
      .prepare(
        `UPDATE routine_triggers
         SET signing_secret = ?, signing_mode = ?, last_rotated_at = ?, updated_at = ?
         WHERE id = ? AND company_id = ?`,
      )
      .run(nextSecret, nextMode, now, now, triggerId, companyId);

    const updated = db()
      .prepare("SELECT * FROM routine_triggers WHERE id = ? AND company_id = ?")
      .get(triggerId, companyId) as Record<string, any> | undefined;
    if (!updated) return null;

    return {
      trigger: redactTriggerSecret(toCamel(updated)),
      signingSecret: nextSecret,
      webhookPublicId: triggerWebhookPublicId(updated) ?? triggerId,
    };
  },

  /** Fetch a routine run by id. */
  getRunById(runId: string) {
    ensureRoutineSchedulingSchema();
    const row = db().prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any> | undefined;
    return row ? hydrateRun(row) : null;
  },

  /** List routine runs with linked issues. */
  listRunsWithIssues(companyId: string, routineId: string, limit = 50) {
    ensureRoutineSchedulingSchema();
    const rows = db()
      .prepare(
        `SELECT
          rr.*,
          i.id AS issue_id_ref,
          i.identifier AS issue_identifier_ref,
          i.title AS issue_title_ref,
          i.status AS issue_status_ref,
          i.priority AS issue_priority_ref,
          i.created_at AS issue_created_at_ref
        FROM routine_runs rr
        LEFT JOIN issues i ON i.id = rr.linked_issue_id
        WHERE rr.routine_id = ? AND rr.company_id = ?
        ORDER BY rr.created_at DESC
        LIMIT ?`,
      )
      .all(routineId, companyId, limit) as Record<string, any>[];

    return rows.map((row) => {
      const run = hydrateRun(row);
      if (row.issue_id_ref) {
        run.linkedIssue = {
          id: row.issue_id_ref,
          identifier: row.issue_identifier_ref,
          title: row.issue_title_ref,
          status: row.issue_status_ref,
          priority: row.issue_priority_ref,
          createdAt: row.issue_created_at_ref,
        };
        run.linkedIssues = [run.linkedIssue];
      } else {
        run.linkedIssue = null;
        run.linkedIssues = [];
      }
      delete run.issueIdRef;
      delete run.issueIdentifierRef;
      delete run.issueTitleRef;
      delete run.issueStatusRef;
      delete run.issuePriorityRef;
      delete run.issueCreatedAtRef;
      return run;
    });
  },

  /** Dispatch a routine run request. */
  dispatchRoutine(request: RoutineDispatchRequest): RoutineDispatchResult {
    ensureRoutineSchedulingSchema();
    const payload = normalizePayload(request.payload);
    const routine = db()
      .prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?")
      .get(request.routineId, request.companyId) as Record<string, any> | undefined;
    if (!routine || routine.status !== "active") {
      throw new Error("Routine not found or inactive");
    }
    validateRoutineReferences(request.companyId, {
      projectId: routine.project_id ?? null,
      goalId: routine.goal_id ?? null,
      parentIssueId: routine.parent_issue_id ?? null,
      assigneeId: routine.assignee_id ?? null,
    });

    if (request.idempotencyKey) {
      const existingRun = db()
        .prepare(
          "SELECT * FROM routine_runs WHERE routine_id = ? AND idempotency_key = ? ORDER BY created_at DESC LIMIT 1",
        )
        .get(request.routineId, request.idempotencyKey) as Record<string, any> | undefined;
      if (existingRun) {
        return runResultFromRow(
          existingRun,
          existingRun.status === "coalesced",
          existingRun.status === "skipped",
        );
      }
    }

    const activeIssue = db()
      .prepare(
        `SELECT id, identifier
         FROM issues
         WHERE company_id = ?
           AND origin_id = ?
           AND status NOT IN ('done', 'cancelled')
         ORDER BY created_at ASC
         LIMIT 1`,
      )
      .get(request.companyId, request.routineId) as Record<string, any> | undefined;

    const now = nowEpoch();
    const policy = routine.concurrency_policy ?? "coalesce_if_active";
    if (activeIssue && policy === "skip_if_active") {
      const runId = randomUUID();
      insertRoutineRun({
        id: runId,
        routineId: request.routineId,
        companyId: request.companyId,
        triggerId: request.triggerId,
        source: request.source,
        payload,
        idempotencyKey: request.idempotencyKey,
        linkedIssueId: activeIssue.id,
        status: "skipped",
        failureReason: "active_issue_exists",
        now,
      });
      db()
        .prepare("UPDATE routines SET last_triggered_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, request.routineId);
      const run = db().prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any>;
      return {
        run: hydrateRun(run),
        runId,
        issueId: activeIssue.id,
        issueIdentifier: activeIssue.identifier ?? "",
        coalesced: false,
        skipped: true,
        wakeupQueued: false,
      };
    }

    if (activeIssue && policy === "coalesce_if_active") {
      const runId = randomUUID();
      const coalescedRun = db()
        .prepare(
          "SELECT id FROM routine_runs WHERE routine_id = ? AND linked_issue_id = ? ORDER BY created_at DESC LIMIT 1",
        )
        .get(request.routineId, activeIssue.id) as Record<string, any> | undefined;
      insertRoutineRun({
        id: runId,
        routineId: request.routineId,
        companyId: request.companyId,
        triggerId: request.triggerId,
        source: request.source,
        payload,
        idempotencyKey: request.idempotencyKey,
        linkedIssueId: activeIssue.id,
        coalescedRunId: coalescedRun?.id ?? null,
        status: "coalesced",
        now,
      });
      db()
        .prepare("UPDATE routines SET last_triggered_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, request.routineId);
      const run = db().prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any>;
      return {
        run: hydrateRun(run),
        runId,
        issueId: activeIssue.id,
        issueIdentifier: activeIssue.identifier ?? "",
        coalesced: true,
        skipped: false,
        wakeupQueued: false,
      };
    }

    const runId = randomUUID();
    const issueId = randomUUID();
    let issueIdentifier = "";
    let wakeupQueued = false;
    const variables = parseJson(routine.variables) ?? [];
    const title = interpolateTemplate(routine.title, payload, variables);
    const description = interpolateTemplate(routine.description ?? "", payload, variables);

    const createRunAndIssue = db().transaction(() => {
      db()
        .prepare("UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ?")
        .run(now, request.companyId);
      const company = db()
        .prepare("SELECT issue_prefix, issue_counter FROM companies WHERE id = ?")
        .get(request.companyId) as Record<string, any> | undefined;
      if (!company) throw new Error(`Company not found: ${request.companyId}`);

      issueIdentifier = `${company.issue_prefix}-${company.issue_counter}`;

      db()
        .prepare(
          `INSERT INTO issues (
            id, company_id, project_id, goal_id, parent_id, title, description, status, priority,
            agent_assignee_id, issue_number, identifier, origin_kind, origin_id, origin_run_id,
            assignee_runtime_overrides, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, 'routine_execution', ?, ?, '{}', ?, ?)`,
        )
        .run(
          issueId,
          request.companyId,
          routine.project_id ?? null,
          routine.goal_id ?? null,
          routine.parent_issue_id ?? null,
          title,
          description || null,
          routine.priority ?? "medium",
          routine.assignee_id ?? null,
          company.issue_counter,
          issueIdentifier,
          request.routineId,
          runId,
          now,
          now,
        );

      insertRoutineRun({
        id: runId,
        routineId: request.routineId,
        companyId: request.companyId,
        triggerId: request.triggerId,
        source: request.source,
        payload,
        idempotencyKey: request.idempotencyKey,
        linkedIssueId: issueId,
        status: request.createdStatus ?? "completed",
        now,
      });

      if (routine.assignee_id) {
        db()
          .prepare(
            `INSERT INTO wakeup_requests (
              id, company_id, agent_id, source, trigger_detail, reason, status, created_at, updated_at
            ) VALUES (?, ?, ?, 'assignment', 'system', ?, 'pending', ?, ?)`,
          )
          .run(randomUUID(), request.companyId, routine.assignee_id, `Routine: ${title}`, now, now);
        wakeupQueued = true;
      }

      db()
        .prepare("UPDATE routines SET last_triggered_at = ?, last_enqueued_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, now, request.routineId);
    });

    createRunAndIssue();
    const run = db().prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any>;
    return {
      run: hydrateRun(run),
      runId,
      issueId,
      issueIdentifier,
      coalesced: false,
      skipped: false,
      wakeupQueued,
    };
  },

  /** Record that a routine trigger fired. */
  markTriggerFired(triggerId: string, result: string, firedAt = nowEpoch()) {
    ensureRoutineSchedulingSchema();
    const trigger = db()
      .prepare("SELECT * FROM routine_triggers WHERE id = ?")
      .get(triggerId) as Record<string, any> | undefined;
    const nextRunAt =
      triggerKind(trigger ?? {}) === "schedule"
        ? computeNextRunAt(trigger?.cron_expression, trigger?.timezone ?? "UTC", firedAt)
        : trigger?.next_run_at ?? null;

    db()
      .prepare("UPDATE routine_triggers SET last_fired_at = ?, next_run_at = ?, last_result = ?, updated_at = ? WHERE id = ?")
      .run(firedAt, nextRunAt, result, firedAt, triggerId);
    return nextRunAt;
  },

  /** Dispatch due scheduled routine triggers. */
  dispatchDueScheduleTriggers(now = nowEpoch()) {
    ensureRoutineSchedulingSchema();
    const rows = db()
      .prepare(
        `SELECT
          t.*,
          r.catch_up_policy AS routine_catch_up_policy,
          r.status AS routine_status
        FROM routine_triggers t
        JOIN routines r ON r.id = t.routine_id AND r.company_id = t.company_id
        WHERE r.status = 'active'
          AND COALESCE(t.enabled, 1) != 0
          AND COALESCE(t.type, t.kind) = 'schedule'
          AND t.cron_expression IS NOT NULL
          AND (t.next_run_at IS NULL OR t.next_run_at <= ?)`,
      )
      .all(now) as Record<string, any>[];

    let dispatched = 0;
    let coalesced = 0;
    let skipped = 0;
    let wakeupQueued = 0;
    let lastIssueId = "";
    let lastIssueIdentifier = "";

    for (const trigger of rows) {
      let nextRunAt = trigger.next_run_at as number | null;
      if (!nextRunAt) {
        nextRunAt = computeNextRunAt(trigger.cron_expression, trigger.timezone ?? "UTC", now - 60);
        db()
          .prepare("UPDATE routine_triggers SET next_run_at = ?, updated_at = ? WHERE id = ?")
          .run(nextRunAt, now, trigger.id);
      }
      if (!nextRunAt || nextRunAt > now) continue;

      const scheduledTimes: number[] = [];
      if (trigger.routine_catch_up_policy === "enqueue_missed_with_cap") {
        let cursor: number | null = nextRunAt;
        for (let index = 0; cursor !== null && cursor <= now && index < ROUTINE_CATCH_UP_CAP; index += 1) {
          scheduledTimes.push(cursor);
          cursor = computeNextRunAt(trigger.cron_expression, trigger.timezone ?? "UTC", cursor);
        }
      } else {
        scheduledTimes.push(nextRunAt);
      }

      let triggerCoalesced = false;
      let triggerSkipped = false;
      for (const scheduledAt of scheduledTimes) {
        const result = this.dispatchRoutine({
          companyId: trigger.company_id,
          routineId: trigger.routine_id,
          triggerId: trigger.id,
          source: "schedule",
          payload: {
            scheduledAt: new Date(scheduledAt * 1000).toISOString(),
            triggerId: trigger.id,
          },
          idempotencyKey: `${trigger.id}:${scheduledAt}`,
        });
        dispatched += 1;
        if (result.coalesced) {
          coalesced += 1;
          triggerCoalesced = true;
        }
        if (result.skipped) {
          skipped += 1;
          triggerSkipped = true;
        }
        if (result.wakeupQueued) wakeupQueued += 1;
        lastIssueId = result.issueId;
        lastIssueIdentifier = result.issueIdentifier;
      }

      const resultLabel = triggerSkipped ? "skipped" : triggerCoalesced ? "coalesced" : "fired";
      this.markTriggerFired(trigger.id, resultLabel, now);
    }

    return {
      dispatched,
      coalesced,
      skipped,
      wakeupQueued,
      lastIssueId,
      lastIssueIdentifier,
    };
  },

  /** List active scheduled routine triggers. */
  listActiveScheduleTriggers() {
    ensureRoutineSchedulingSchema();
    const rows = db()
      .prepare(
        `SELECT t.*
         FROM routine_triggers t
         JOIN routines r ON r.id = t.routine_id AND r.company_id = t.company_id
         WHERE r.status = 'active'
           AND COALESCE(t.enabled, 1) != 0
           AND COALESCE(t.type, t.kind) = 'schedule'
           AND t.cron_expression IS NOT NULL`,
      )
      .all() as Record<string, any>[];
    return rows;
  },

  /** Register active scheduled routine triggers with a gateway. */
  registerActiveScheduleTriggers(gateway: GatewayLike, workflow: SmithersWorkflow<any>) {
    ensureRoutineSchedulingSchema();
    const now = nowEpoch();
    for (const trigger of this.listActiveScheduleTriggers()) {
      try {
        if (!trigger.next_run_at) {
          const nextRunAt = computeNextRunAt(trigger.cron_expression, trigger.timezone ?? "UTC", now);
          db()
            .prepare("UPDATE routine_triggers SET next_run_at = ?, updated_at = ? WHERE id = ?")
            .run(nextRunAt, now, trigger.id);
        }
        gateway.register(scheduleCronId(trigger.id), workflow, { schedule: trigger.cron_expression });
      } catch (error) {
        warnGatewaySync(error);
      }
    }
  },

  /** Synchronize gateway cron state for a routine trigger. */
async syncGatewayCronForTrigger(triggerId: string) {
    ensureRoutineSchedulingSchema();
    const trigger = db()
      .prepare(
        `SELECT t.*, r.status AS routine_status
         FROM routine_triggers t
         JOIN routines r ON r.id = t.routine_id AND r.company_id = t.company_id
         WHERE t.id = ?`,
      )
      .get(triggerId) as Record<string, any> | undefined;

    const cronId = scheduleCronId(triggerId);
    if (
      !trigger ||
      trigger.routine_status !== "active" ||
      triggerKind(trigger) !== "schedule" ||
      trigger.enabled === 0 ||
      !trigger.cron_expression
    ) {
      try {
        await gatewayRpc("cron.remove", { cronId });
      } catch (error: any) {
        if (error?.code !== "NOT_FOUND" && !String(error?.message ?? "").includes("Cron not found")) {
          warnGatewaySync(error);
        }
      }
      return;
    }

    try {
      await gatewayRpc("cron.add", {
        workflow: "routine.scheduler-tick",
        pattern: trigger.cron_expression,
        cronId,
        enabled: true,
      });
    } catch (error) {
      warnGatewaySync(error);
    }
  },

  /** Synchronize gateway cron state for a routine. */
async syncGatewayCronForRoutine(companyId: string, routineId: string) {
    ensureRoutineSchedulingSchema();
    const triggers = db()
      .prepare("SELECT id FROM routine_triggers WHERE routine_id = ? AND company_id = ?")
      .all(routineId, companyId) as Array<{ id: string }>;
    for (const trigger of triggers) {
      await this.syncGatewayCronForTrigger(trigger.id);
    }
  },

  /** Remove gateway cron state for a routine trigger. */
async removeGatewayCronForTrigger(triggerId: string) {
    const cronId = scheduleCronId(triggerId);
    try {
      await gatewayRpc("cron.remove", { cronId });
    } catch (error: any) {
      if (error?.code !== "NOT_FOUND" && !String(error?.message ?? "").includes("Cron not found")) {
        warnGatewaySync(error);
      }
    }
  },

  /** Remove gateway cron state for a routine. */
async removeGatewayCronForRoutine(companyId: string, routineId: string) {
    ensureRoutineSchedulingSchema();
    const triggers = db()
      .prepare("SELECT id FROM routine_triggers WHERE routine_id = ? AND company_id = ?")
      .all(routineId, companyId) as Array<{ id: string }>;
    for (const trigger of triggers) {
      await this.removeGatewayCronForTrigger(trigger.id);
    }
  },

  /** Create a manual routine run. */
  manualRun(companyId: string, routineId: string) {
    const routine = this.getById(companyId, routineId);
    if (!routine) throw new Error("Routine not found");
    validateRoutineReferences(companyId, {
      projectId: routine.projectId ?? null,
      goalId: routine.goalId ?? null,
      parentIssueId: routine.parentIssueId ?? null,
      assigneeId: routine.assigneeId ?? null,
    });

    const now = nowEpoch();
    const runId = randomUUID();

    // Create routine run
    db()
      .prepare(
        `INSERT INTO routine_runs (id, routine_id, company_id, source, trigger_payload, status, created_at, updated_at)
         VALUES (?, ?, ?, 'manual', '{}', 'pending', ?, ?)`,
      )
      .run(runId, routineId, companyId, now, now);

    // Create linked issue
    // Get company for issue numbering
    const counterRow = db()
      .prepare(
        "UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ? RETURNING issue_counter, issue_prefix",
      )
      .get(now, companyId) as { issue_counter: number; issue_prefix: string } | undefined;

    if (!counterRow) throw new Error(`Company not found: ${companyId}`);

    const issueId = randomUUID();
    const issueNumber = counterRow.issue_counter;
    const identifier = `${counterRow.issue_prefix}-${issueNumber}`;

    db()
      .prepare(
        `INSERT INTO issues (id, company_id, project_id, parent_id, title, description, status, priority,
         agent_assignee_id, issue_number, identifier, origin_kind, origin_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?, 'routine', ?, ?, ?)`,
      )
      .run(
        issueId,
        companyId,
        routine.projectId ?? null,
        routine.parentIssueId ?? null,
        routine.title,
        routine.description ?? null,
        routine.priority ?? "medium",
        routine.assigneeId ?? null,
        issueNumber,
        identifier,
        routineId,
        now,
        now,
      );

    // Link the run to the issue
    db()
      .prepare("UPDATE routine_runs SET linked_issue_id = ?, updated_at = ? WHERE id = ?")
      .run(issueId, now, runId);

    // Update routine last triggered
    db()
      .prepare("UPDATE routines SET last_triggered_at = ?, last_enqueued_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, now, routineId);

    const runRow = db().prepare("SELECT * FROM routine_runs WHERE id = ?").get(runId) as Record<string, any>;
    return toCamel(runRow);
  },
};
