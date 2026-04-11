import type { AppDatabase } from "../domain/db/client.js";

export type HeartbeatRunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled" | "timed_out";
export type WakeupStatus = "queued" | "claimed" | "completed" | "failed" | "cancelled";

type EnsureQueuedArgs = {
  runId: string;
  companyId: string;
  agentId: string;
  issueId: string | null;
  projectId: string | null;
  source: string;
  triggerDetail: string | null;
  reason: string | null;
  wakeupRequestId: string | null;
  now: number;
};

type MarkRunningArgs = {
  runId: string;
  companyId: string;
  agentId: string;
  issueId: string | null;
  projectId: string | null;
  source: string;
  triggerDetail: string | null;
  reason: string | null;
  wakeupRequestId: string | null;
  now: number;
};

type FinalizeArgs = {
  runId: string;
  status: Extract<HeartbeatRunStatus, "succeeded" | "failed" | "cancelled" | "timed_out">;
  inputTokens: number;
  outputTokens: number;
  costCents: number;
  sessionId: string | null;
  error: string | null;
  now: number;
};

export function isTerminalHeartbeatStatus(status: string | null | undefined): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled" || status === "timed_out";
}

export function ensureHeartbeatRunQueued(db: AppDatabase, args: EnsureQueuedArgs) {
  db.prepare(`
    INSERT OR IGNORE INTO heartbeat_runs
    (id, company_id, agent_id, issue_id, project_id, source, trigger_detail, reason, status, wakeup_request_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)
  `).run(
    args.runId,
    args.companyId,
    args.agentId,
    args.issueId,
    args.projectId,
    args.source,
    args.triggerDetail,
    args.reason,
    args.wakeupRequestId,
    args.now,
    args.now,
  );
}

export function markHeartbeatRunRunning(db: AppDatabase, args: MarkRunningArgs) {
  db.prepare(`
    INSERT OR IGNORE INTO heartbeat_runs
    (id, company_id, agent_id, issue_id, project_id, source, trigger_detail, reason, status, wakeup_request_id, started_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)
  `).run(
    args.runId,
    args.companyId,
    args.agentId,
    args.issueId,
    args.projectId,
    args.source,
    args.triggerDetail,
    args.reason,
    args.wakeupRequestId,
    args.now,
    args.now,
    args.now,
  );

  db.prepare(`
    UPDATE heartbeat_runs
    SET status = 'running',
        issue_id = COALESCE(issue_id, ?),
        project_id = COALESCE(project_id, ?),
        started_at = COALESCE(started_at, ?),
        updated_at = ?
    WHERE id = ? AND status NOT IN ('succeeded', 'failed', 'cancelled', 'timed_out')
  `).run(args.issueId, args.projectId, args.now, args.now, args.runId);
}

export function finalizeHeartbeatRun(db: AppDatabase, args: FinalizeArgs): HeartbeatRunStatus {
  const existing = db
    .prepare("SELECT status FROM heartbeat_runs WHERE id = ?")
    .get(args.runId) as { status?: string } | undefined;

  if (existing?.status && isTerminalHeartbeatStatus(existing.status)) {
    return existing.status as HeartbeatRunStatus;
  }

  db.prepare(`
    UPDATE heartbeat_runs
    SET status = ?,
        input_tokens = ?,
        output_tokens = ?,
        cost_cents = ?,
        error = ?,
        session_id = ?,
        finished_at = COALESCE(finished_at, ?),
        updated_at = ?
    WHERE id = ?
  `).run(
    args.status,
    args.inputTokens,
    args.outputTokens,
    args.costCents,
    args.error,
    args.sessionId,
    args.now,
    args.now,
    args.runId,
  );

  return args.status;
}

export function setWakeupRequestStatus(
  db: AppDatabase,
  args: {
    wakeupRequestId: string | null | undefined;
    status: WakeupStatus;
    runId: string | null;
    now: number;
    error?: string | null;
  },
) {
  if (!args.wakeupRequestId) return;

  const terminal = args.status === "completed" || args.status === "failed" || args.status === "cancelled";
  const claimed = args.status === "claimed";
  db.prepare(`
    UPDATE wakeup_requests
    SET status = ?,
        claimed_by_run_id = COALESCE(claimed_by_run_id, ?),
        run_id = COALESCE(run_id, ?),
        claimed_at = CASE WHEN ? THEN COALESCE(claimed_at, ?) ELSE claimed_at END,
        updated_at = ?,
        finished_at = CASE WHEN ? THEN COALESCE(finished_at, ?) ELSE finished_at END,
        error = CASE WHEN ? IS NULL THEN error ELSE ? END
    WHERE id = ?
  `).run(
    args.status,
    args.runId,
    args.runId,
    claimed ? 1 : 0,
    args.now,
    args.now,
    terminal ? 1 : 0,
    args.now,
    args.error ?? null,
    args.error ?? null,
    args.wakeupRequestId,
  );
}
