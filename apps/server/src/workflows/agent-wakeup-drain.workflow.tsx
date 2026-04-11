/** @jsxImportSource smithers-orchestrator */
import { resolveConfig } from "../config.js";
import { getSqlite } from "../domain/db/client.js";
import { heartbeatRunIdFromWakeupRequest } from "./ids.js";
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { ensureHeartbeatRunQueued, finalizeHeartbeatRun, setWakeupRequestStatus } from "./run-finalizers.js";
import { startWorkflowRun } from "./run-service.js";

type WakeupDrainInput = {
  companyId?: string | null;
  agentId?: string | null;
  wakeupRequestId?: string | null;
  limit?: number;
};

type WakeupRow = {
  id: string;
  company_id: string;
  agent_id: string;
  source: string;
  trigger_detail: string | null;
  reason: string | null;
  payload: unknown;
};

export default smithers((ctx: any) => {
  const input = (ctx.input ?? {}) as WakeupDrainInput;

  return (
    <Workflow name="agent.wakeup-drain">
      <Task id="drain.claim-and-dispatch" output={outputs.wakeupDrain}>
        {async () => drainQueuedWakeups(input)}
      </Task>
    </Workflow>
  );
});

async function drainQueuedWakeups(input: WakeupDrainInput) {
  const db = getSqlite();
  const config = resolveConfig();
  const now = Math.floor(Date.now() / 1000);
  const limit = Math.max(1, Math.min(input.limit ?? 10, 100));

  const where: string[] = ["status IN ('queued', 'pending')"];
  const params: any[] = [];

  if (input.companyId) {
    where.push("company_id = ?");
    params.push(input.companyId);
  }
  if (input.agentId) {
    where.push("agent_id = ?");
    params.push(input.agentId);
  }
  if (input.wakeupRequestId) {
    where.push("id = ?");
    params.push(input.wakeupRequestId);
  }

  params.push(limit);

  const rows = db
    .prepare(
      `SELECT id, company_id, agent_id, source, trigger_detail, reason, payload
       FROM wakeup_requests
       WHERE ${where.join(" AND ")}
       ORDER BY created_at ASC
       LIMIT ?`,
    )
    .all(...params) as WakeupRow[];

  let claimed = 0;
  let launched = 0;
  let skipped = 0;
  let failed = 0;
  const runIds: string[] = [];

  for (const row of rows) {
    const runId = heartbeatRunIdFromWakeupRequest(row.id);
    const claim = db
      .prepare(
        `UPDATE wakeup_requests
         SET status = 'claimed',
             claimed_by_run_id = COALESCE(claimed_by_run_id, ?),
             run_id = COALESCE(run_id, ?),
             claimed_at = COALESCE(claimed_at, ?),
             updated_at = ?
         WHERE id = ? AND status IN ('queued', 'pending')`,
      )
      .run(runId, runId, now, now, row.id);

    if (claim.changes === 0) {
      skipped += 1;
      continue;
    }

    claimed += 1;

    const payload = parsePayload(row.payload);
    const issueId = stringOrNull(payload.issueId);
    const issue = issueId
      ? db.prepare("SELECT project_id FROM issues WHERE id = ? AND company_id = ?").get(issueId, row.company_id) as { project_id: string | null } | undefined
      : undefined;
    const projectId = issue?.project_id ?? stringOrNull(payload.projectId);

    ensureHeartbeatRunQueued(db, {
      runId,
      companyId: row.company_id,
      agentId: row.agent_id,
      issueId,
      projectId,
      source: row.source,
      triggerDetail: row.trigger_detail,
      reason: row.reason,
      wakeupRequestId: row.id,
      now,
    });
    setWakeupRequestStatus(db, {
      wakeupRequestId: row.id,
      status: "claimed",
      runId,
      now,
    });

    try {
      await startWorkflowRun(config, {
        workflow: "agent.heartbeat",
        runId,
        auth: workflowAuthSystem(),
        input: {
          companyId: row.company_id,
          agentId: row.agent_id,
          issueId,
          source: normalizeHeartbeatSource(row.source),
          triggerDetail: row.trigger_detail,
          reason: row.reason,
          wakeupRequestId: row.id,
        },
      });
      launched += 1;
      runIds.push(runId);
    } catch (error) {
      if (isDuplicateRunError(error)) {
        launched += 1;
        runIds.push(runId);
        continue;
      }

      failed += 1;
      const message = error instanceof Error ? error.message : String(error);
      setWakeupRequestStatus(db, {
        wakeupRequestId: row.id,
        status: "failed",
        runId,
        now,
        error: message,
      });
      finalizeHeartbeatRun(db, {
        runId,
        status: "failed",
        inputTokens: 0,
        outputTokens: 0,
        costCents: 0,
        sessionId: null,
        error: message,
        now,
      });
    }
  }

  return {
    scanned: rows.length,
    claimed,
    launched,
    skipped,
    failed,
    runIds,
    summary: `scanned=${rows.length} claimed=${claimed} launched=${launched} skipped=${skipped} failed=${failed}`,
  };
}

function workflowAuthSystem() {
  return {
    actorType: "system",
    actorId: "wakeup-drain",
    companyIds: [] as string[],
  };
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed payloads and continue draining.
  }
  return {};
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function normalizeHeartbeatSource(value: string): "timer" | "assignment" | "on_demand" | "automation" {
  if (value === "timer" || value === "assignment" || value === "automation") {
    return value;
  }
  return "on_demand";
}

function isDuplicateRunError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /run already exists|RUN_EXISTS|already running|duplicate/i.test(message);
}
