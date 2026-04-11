import { describe, expect, it } from "vitest";
import {
  applyRuntimeSessionHint,
  loadRuntimeSessionHint,
  persistRuntimeSessionProjection,
  projectHeartbeatRunSession,
  runtimeTaskKey,
} from "./runtime-session.js";

type Row = Record<string, unknown>;

class MockDb {
  readonly tables: Record<string, Row[]>;
  readonly columns: Record<string, string[]>;

  constructor(args: { columns: Record<string, string[]>; rows?: Record<string, Row[]> }) {
    this.columns = args.columns;
    this.tables = {
      agent_task_sessions: args.rows?.agent_task_sessions ? [...args.rows.agent_task_sessions] : [],
      heartbeat_runs: args.rows?.heartbeat_runs ? [...args.rows.heartbeat_runs] : [],
    };
  }

  prepare(sql: string) {
    const normalized = sql.replace(/\s+/g, " ").trim();
    return {
      all: (...params: unknown[]) => this.all(normalized, params),
      get: (...params: unknown[]) => this.get(normalized, params),
      run: (...params: unknown[]) => this.run(normalized, params),
    };
  }

  private all(sql: string, _params: unknown[]): Row[] {
    const pragmaMatch = sql.match(/^PRAGMA table_info\(([^)]+)\)$/i);
    if (pragmaMatch) {
      const table = pragmaMatch[1] ?? "";
      return (this.columns[table] ?? []).map((name) => ({ name }));
    }
    return [];
  }

  private get(sql: string, params: unknown[]): Row | undefined {
    if (sql.includes("FROM agent_task_sessions") && sql.includes("agent_id = ?") && sql.includes("task_key = ?")) {
      const agentId = String(params[0] ?? "");
      const taskKey = String(params[1] ?? "");
      const row = this.tables.agent_task_sessions.find((item) => item.agent_id === agentId && item.task_key === taskKey);
      if (!row) return undefined;
      return {
        session_id: row.session_id ?? null,
        session_display_id: row.session_display_id ?? null,
        session_params: row.session_params ?? row.session_params_json ?? null,
      };
    }
    return undefined;
  }

  private run(sql: string, params: unknown[]): { changes: number } {
    if (sql.startsWith("INSERT OR IGNORE INTO agent_task_sessions")) {
      const [id, agentId, companyId, taskKey, createdAt, updatedAt] = params;
      const existing = this.tables.agent_task_sessions.find(
        (row) => row.agent_id === agentId && row.task_key === taskKey,
      );
      if (existing) return { changes: 0 };
      this.tables.agent_task_sessions.push({
        id,
        agent_id: agentId,
        company_id: companyId,
        task_key: taskKey,
        created_at: createdAt,
        updated_at: updatedAt,
        total_input_tokens: 0,
        total_cached_input_tokens: 0,
        total_output_tokens: 0,
        total_cost: 0,
      });
      return { changes: 1 };
    }

    if (sql.startsWith("UPDATE agent_task_sessions SET ")) {
      const match = sql.match(/^UPDATE agent_task_sessions SET (.+) WHERE agent_id = \? AND task_key = \?$/i);
      if (!match) return { changes: 0 };
      const setClause = match[1] ?? "";
      const agentId = params[params.length - 2];
      const taskKey = params[params.length - 1];
      const row = this.tables.agent_task_sessions.find(
        (item) => item.agent_id === agentId && item.task_key === taskKey,
      );
      if (!row) return { changes: 0 };

      const values = params.slice(0, -2);
      applyAssignments(row, setClause, values);
      return { changes: 1 };
    }

    if (sql.startsWith("UPDATE heartbeat_runs SET ")) {
      const match = sql.match(/^UPDATE heartbeat_runs SET (.+) WHERE id = \?$/i);
      if (!match) return { changes: 0 };
      const setClause = match[1] ?? "";
      const runId = params[params.length - 1];
      const row = this.tables.heartbeat_runs.find((item) => item.id === runId);
      if (!row) return { changes: 0 };

      const values = params.slice(0, -1);
      applyAssignments(row, setClause, values);
      return { changes: 1 };
    }

    return { changes: 0 };
  }
}

function splitAssignments(setClause: string): string[] {
  const entries: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < setClause.length; index += 1) {
    const char = setClause[index];
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (char === "," && depth === 0) {
      entries.push(setClause.slice(start, index).trim());
      start = index + 1;
    }
  }
  entries.push(setClause.slice(start).trim());
  return entries.filter(Boolean);
}

function applyAssignments(row: Row, setClause: string, values: unknown[]) {
  const assignments = splitAssignments(setClause);
  let valueIndex = 0;

  for (const assignment of assignments) {
    const [left, right] = assignment.split("=").map((part) => part.trim());
    if (!left || !right) continue;

    if (right.startsWith("COALESCE(?,")) {
      const value = values[valueIndex];
      valueIndex += 1;
      if (value !== null && value !== undefined) row[left] = value;
      continue;
    }

    if (right.startsWith("COALESCE(") && right.endsWith("+ ?")) {
      const value = Number(values[valueIndex] ?? 0);
      valueIndex += 1;
      row[left] = Number(row[left] ?? 0) + value;
      continue;
    }

    if (right === "?") {
      row[left] = values[valueIndex];
      valueIndex += 1;
    }
  }
}

function findTaskSession(db: MockDb, agentId: string, taskKey: string): Row {
  const row = db.tables.agent_task_sessions.find((item) => item.agent_id === agentId && item.task_key === taskKey);
  if (!row) {
    throw new Error(`Missing task session row for ${agentId}:${taskKey}`);
  }
  return row;
}

describe("runtime-session", () => {
  it("derives task keys with default fallback", () => {
    expect(runtimeTaskKey("issue-1")).toBe("issue-1");
    expect(runtimeTaskKey(" ")).toBe("__default__");
    expect(runtimeTaskKey(null)).toBe("__default__");
  });

  it("applies session hints without overriding explicit runtime config", () => {
    const hinted = applyRuntimeSessionHint({ model: "gpt-5" }, {
      taskKey: "issue-1",
      sessionId: "session-123",
      sessionDisplayId: "display-123",
      sessionParams: { branch: "main" },
    });
    expect(hinted.sessionId).toBe("session-123");
    expect(hinted.resumeSession).toBe("session-123");
    expect(hinted.sessionParams).toEqual({ branch: "main" });

    const explicit = applyRuntimeSessionHint({ sessionId: "explicit-session" }, {
      taskKey: "issue-1",
      sessionId: "session-123",
      sessionDisplayId: null,
      sessionParams: null,
    });
    expect(explicit.sessionId).toBe("explicit-session");
  });

  it("loads existing runtime session hints", () => {
    const db = new MockDb({
      columns: {
        agent_task_sessions: ["id", "agent_id", "task_key", "session_id", "session_display_id", "session_params"],
        heartbeat_runs: [],
      },
      rows: {
        agent_task_sessions: [{
          id: "task-1",
          agent_id: "agent-1",
          task_key: "issue-1",
          session_id: "session-abc",
          session_display_id: "display-abc",
          session_params: JSON.stringify({ branch: "feature/runtime" }),
        }],
      },
    });

    const hint = loadRuntimeSessionHint(db as any, { agentId: "agent-1", taskKey: "issue-1" });
    expect(hint.sessionId).toBe("session-abc");
    expect(hint.sessionDisplayId).toBe("display-abc");
    expect(hint.sessionParams).toEqual({ branch: "feature/runtime" });
  });

  it("persists runtime task session projections and accumulates totals", () => {
    const db = new MockDb({
      columns: {
        agent_task_sessions: [
          "id",
          "agent_id",
          "company_id",
          "task_key",
          "session_id",
          "session_display_id",
          "session_params",
          "last_run_id",
          "last_run_status",
          "total_input_tokens",
          "total_cached_input_tokens",
          "total_output_tokens",
          "total_cost",
          "last_error",
          "created_at",
          "updated_at",
          "adapter_type",
          "runtime_type",
        ],
        heartbeat_runs: [],
      },
    });

    persistRuntimeSessionProjection({
      db: db as any,
      companyId: "company-1",
      agentId: "agent-1",
      taskKey: "issue-1",
      runtimeType: "codex_local",
      runId: "run-1",
      runStatus: "succeeded",
      sessionIdAfter: "session-1",
      sessionDisplayIdAfter: "display-1",
      sessionParams: { branch: "main" },
      inputTokens: 10,
      cachedInputTokens: 3,
      outputTokens: 4,
      costCents: 25,
      error: null,
      now: 100,
    });

    persistRuntimeSessionProjection({
      db: db as any,
      companyId: "company-1",
      agentId: "agent-1",
      taskKey: "issue-1",
      runtimeType: "codex_local",
      runId: "run-2",
      runStatus: "failed",
      sessionIdAfter: null,
      sessionDisplayIdAfter: null,
      sessionParams: null,
      inputTokens: 5,
      cachedInputTokens: 0,
      outputTokens: 2,
      costCents: 10,
      error: "boom",
      now: 200,
    });

    const row = findTaskSession(db, "agent-1", "issue-1");
    expect(row.session_id).toBe("session-1");
    expect(row.last_run_id).toBe("run-2");
    expect(row.last_run_status).toBe("failed");
    expect(row.total_input_tokens).toBe(15);
    expect(row.total_cached_input_tokens).toBe(3);
    expect(row.total_output_tokens).toBe(6);
    expect(row.total_cost).toBe(35);
    expect(row.last_error).toBe("boom");
    expect(row.session_params).toBe(JSON.stringify({}));
  });

  it("projects heartbeat run session fields including legacy fallback", () => {
    const richDb = new MockDb({
      columns: {
        agent_task_sessions: [],
        heartbeat_runs: ["id", "session_id_before", "session_id_after", "session_display_id", "updated_at"],
      },
      rows: {
        heartbeat_runs: [{ id: "run-rich", updated_at: 0 }],
      },
    });

    projectHeartbeatRunSession({
      db: richDb as any,
      runId: "run-rich",
      sessionIdBefore: "before-1",
      sessionIdAfter: "after-1",
      sessionDisplayIdAfter: "display-1",
      now: 300,
    });

    const rich = richDb.tables.heartbeat_runs[0] as Row;
    expect(rich.session_id_before).toBe("before-1");
    expect(rich.session_id_after).toBe("after-1");
    expect(rich.session_display_id).toBe("display-1");

    const legacyDb = new MockDb({
      columns: {
        agent_task_sessions: [],
        heartbeat_runs: ["id", "session_id", "updated_at"],
      },
      rows: {
        heartbeat_runs: [{ id: "run-legacy", session_id: "legacy-0", updated_at: 0 }],
      },
    });

    projectHeartbeatRunSession({
      db: legacyDb as any,
      runId: "run-legacy",
      sessionIdBefore: "legacy-0",
      sessionIdAfter: "legacy-1",
      sessionDisplayIdAfter: null,
      now: 400,
    });

    const legacy = legacyDb.tables.heartbeat_runs[0] as Row;
    expect(legacy.session_id).toBe("legacy-1");
  });
});
