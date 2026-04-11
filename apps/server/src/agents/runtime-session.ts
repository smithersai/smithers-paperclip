import { randomUUID } from "node:crypto";
import type { AppDatabase as SqliteDb } from "../domain/db/client.js";

const tableColumnCache = new WeakMap<object, Map<string, Set<string>>>();

export type RuntimeSessionHint = {
  taskKey: string;
  sessionId: string | null;
  sessionDisplayId: string | null;
  sessionParams: Record<string, unknown> | null;
};

export type RuntimeSessionProjectionArgs = {
  db: SqliteDb;
  companyId: string;
  agentId: string;
  taskKey: string;
  runtimeType: string;
  runId: string;
  runStatus: string;
  sessionIdAfter: string | null;
  sessionDisplayIdAfter?: string | null;
  sessionParams?: Record<string, unknown> | null;
  inputTokens: number;
  cachedInputTokens?: number;
  outputTokens: number;
  costCents: number;
  error: string | null;
  now: number;
};

export type HeartbeatRunSessionProjectionArgs = {
  db: SqliteDb;
  runId: string;
  sessionIdBefore: string | null;
  sessionIdAfter: string | null;
  sessionDisplayIdAfter?: string | null;
  now: number;
};

function tableColumns(db: SqliteDb, table: string): Set<string> {
  const cache = tableColumnCache.get(db as object) ?? new Map<string, Set<string>>();
  tableColumnCache.set(db as object, cache);

  const cached = cache.get(table);
  if (cached) return cached;

  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  const columns = new Set(rows.map((row) => row.name));
  cache.set(table, columns);
  return columns;
}

function parseJsonRecord(value: unknown): Record<string, unknown> | null {
  if (!value) return null;
  if (typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function jsonString(value: Record<string, unknown> | null | undefined): string {
  return JSON.stringify(value ?? {});
}

export function runtimeTaskKey(issueId?: string | null): string {
  const id = asNonEmptyString(issueId);
  return id ?? "__default__";
}

export function loadRuntimeSessionHint(
  db: SqliteDb,
  args: { agentId: string; issueId?: string | null; taskKey?: string },
): RuntimeSessionHint {
  const key = args.taskKey ?? runtimeTaskKey(args.issueId);
  const columns = tableColumns(db, "agent_task_sessions");
  if (columns.size === 0) {
    return {
      taskKey: key,
      sessionId: null,
      sessionDisplayId: null,
      sessionParams: null,
    };
  }

  const paramsColumn = columns.has("session_params")
    ? "session_params"
    : columns.has("session_params_json")
      ? "session_params_json"
      : null;

  const selectParts = ["session_id", "session_display_id"];
  if (paramsColumn) {
    selectParts.push(`${paramsColumn} AS session_params`);
  }

  const row = db
    .prepare(
      `SELECT ${selectParts.join(", ")} FROM agent_task_sessions WHERE agent_id = ? AND task_key = ? LIMIT 1`,
    )
    .get(args.agentId, key) as
    | {
        session_id?: unknown;
        session_display_id?: unknown;
        session_params?: unknown;
      }
    | undefined;

  return {
    taskKey: key,
    sessionId: asNonEmptyString(row?.session_id) ?? null,
    sessionDisplayId: asNonEmptyString(row?.session_display_id) ?? null,
    sessionParams: parseJsonRecord(row?.session_params),
  };
}

export function applyRuntimeSessionHint(
  runtimeConfig: Record<string, unknown>,
  hint: RuntimeSessionHint,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...runtimeConfig,
  };
  if (!hint.sessionId) return out;

  const assignIfMissing = (key: string, value: unknown) => {
    if (!(key in out) || out[key] == null || out[key] === "") {
      out[key] = value;
    }
  };

  assignIfMissing("sessionId", hint.sessionId);
  assignIfMissing("resumeSession", hint.sessionId);
  assignIfMissing("resume", hint.sessionId);
  assignIfMissing("session", hint.sessionId);
  assignIfMissing("conversationId", hint.sessionId);

  if (hint.sessionParams) {
    assignIfMissing("sessionParams", hint.sessionParams);
  }

  return out;
}

export function persistRuntimeSessionProjection(args: RuntimeSessionProjectionArgs): void {
  const { db } = args;
  const columns = tableColumns(db, "agent_task_sessions");
  if (columns.size === 0) return;

  const now = args.now;
  db
    .prepare(
      "INSERT OR IGNORE INTO agent_task_sessions (id, agent_id, company_id, task_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(randomUUID(), args.agentId, args.companyId, args.taskKey, now, now);

  const sets: string[] = [
    "session_id = COALESCE(?, session_id)",
    "session_display_id = COALESCE(?, session_display_id)",
    "last_run_id = ?",
    "last_run_status = ?",
    "total_input_tokens = COALESCE(total_input_tokens, 0) + ?",
    "total_output_tokens = COALESCE(total_output_tokens, 0) + ?",
    "total_cached_input_tokens = COALESCE(total_cached_input_tokens, 0) + ?",
    "total_cost = COALESCE(total_cost, 0) + ?",
    "last_error = ?",
    "updated_at = ?",
  ];
  const values: any[] = [
    args.sessionIdAfter,
    args.sessionDisplayIdAfter ?? args.sessionIdAfter,
    args.runId,
    args.runStatus,
    Math.max(0, Math.round(args.inputTokens || 0)),
    Math.max(0, Math.round(args.outputTokens || 0)),
    Math.max(0, Math.round(args.cachedInputTokens || 0)),
    Number.isFinite(args.costCents) ? args.costCents : 0,
    args.error,
    now,
  ];

  const paramsColumn = columns.has("session_params")
    ? "session_params"
    : columns.has("session_params_json")
      ? "session_params_json"
      : null;
  if (paramsColumn && args.sessionParams !== undefined) {
    sets.push(`${paramsColumn} = ?`);
    values.push(jsonString(args.sessionParams));
  }

  if (columns.has("adapter_type")) {
    sets.push("adapter_type = ?");
    values.push(args.runtimeType);
  }
  if (columns.has("runtime_type")) {
    sets.push("runtime_type = ?");
    values.push(args.runtimeType);
  }

  values.push(args.agentId, args.taskKey);

  db.prepare(`UPDATE agent_task_sessions SET ${sets.join(", ")} WHERE agent_id = ? AND task_key = ?`).run(...values);
}

export function projectHeartbeatRunSession(args: HeartbeatRunSessionProjectionArgs): void {
  const { db } = args;
  const columns = tableColumns(db, "heartbeat_runs");
  if (columns.size === 0) return;

  const sets: string[] = ["updated_at = ?"];
  const values: any[] = [args.now];

  if (columns.has("session_id_before")) {
    sets.push("session_id_before = ?");
    values.push(args.sessionIdBefore);
  }
  if (columns.has("session_id_after")) {
    sets.push("session_id_after = ?");
    values.push(args.sessionIdAfter);
  }
  if (columns.has("session_display_id") && args.sessionDisplayIdAfter !== undefined) {
    sets.push("session_display_id = ?");
    values.push(args.sessionDisplayIdAfter ?? null);
  }

  if (sets.length === 1 && !columns.has("session_id")) {
    return;
  }

  if (!columns.has("session_id_after") && columns.has("session_id")) {
    sets.push("session_id = COALESCE(?, session_id)");
    values.push(args.sessionIdAfter);
  }

  values.push(args.runId);
  db.prepare(`UPDATE heartbeat_runs SET ${sets.join(", ")} WHERE id = ?`).run(...values);
}
