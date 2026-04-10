/**
 * Agent heartbeat execution engine.
 *
 * Manages the lifecycle of agent runs: preflight checks, execution,
 * cost tracking, and postprocessing.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../domain/db/client.js";
import { emitRunStatus, emitRunQueued, emitAgentStatus, emitActivity } from "../events/live-events.js";

function db() { return getSqlite(); }
function nowEpoch() { return Math.floor(Date.now() / 1000); }

export interface HeartbeatInput {
  companyId: string;
  agentId: string;
  wakeupRequestId?: string | null;
  source: "timer" | "assignment" | "on_demand" | "automation";
  triggerDetail?: "manual" | "ping" | "callback" | "system" | null;
  reason?: string | null;
  issueId?: string | null;
}

export interface HeartbeatResult {
  runId: string;
  status: "succeeded" | "failed" | "cancelled" | "timed_out";
  error?: string;
  inputTokens: number;
  outputTokens: number;
  costCents: number;
}

/** Create a queued heartbeat run */
export function createHeartbeatRun(input: HeartbeatInput): string {
  const runId = randomUUID();
  const now = nowEpoch();

  db().prepare(`
    INSERT INTO heartbeat_runs (id, company_id, agent_id, issue_id, source, trigger_detail, reason, status, wakeup_request_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)
  `).run(runId, input.companyId, input.agentId, input.issueId || null, input.source, input.triggerDetail || null, input.reason || null, input.wakeupRequestId || null, now, now);

  // Claim wakeup request if provided
  if (input.wakeupRequestId) {
    db().prepare(`
      UPDATE wakeup_requests SET status = 'claimed', claimed_by_run_id = ?, updated_at = ? WHERE id = ?
    `).run(runId, now, input.wakeupRequestId);
  }

  emitRunQueued(input.companyId, runId, input.agentId);
  return runId;
}

/** Preflight: check agent status, budget, concurrency */
export function preflightCheck(companyId: string, agentId: string): { allowed: boolean; reason?: string } {
  const agent = db().prepare(`SELECT status, monthly_budget, current_month_spend FROM agents WHERE id = ? AND company_id = ?`).get(agentId, companyId) as any;
  if (!agent) return { allowed: false, reason: "Agent not found" };
  if (agent.status === "paused") return { allowed: false, reason: "Agent is paused" };
  if (agent.status === "terminated") return { allowed: false, reason: "Agent is terminated" };
  if (agent.status === "pending_approval") return { allowed: false, reason: "Agent is pending approval" };

  // Check budget
  if (agent.monthly_budget && agent.current_month_spend >= agent.monthly_budget) {
    // Check for hard stop
    const policy = db().prepare(`
      SELECT hard_stop FROM budget_policies WHERE company_id = ? AND scope = 'agent' AND scope_id = ? AND active = 1
    `).get(companyId, agentId) as any;
    if (policy?.hard_stop) {
      return { allowed: false, reason: "Agent budget hard stop exceeded" };
    }
  }

  // Check company budget
  const company = db().prepare(`SELECT monthly_budget, current_month_spend, status FROM companies WHERE id = ?`).get(companyId) as any;
  if (company?.status === "paused") return { allowed: false, reason: "Company is paused" };

  // Check concurrency (max 1 running per agent by default)
  const runningCount = db().prepare(`
    SELECT COUNT(*) as cnt FROM heartbeat_runs WHERE agent_id = ? AND company_id = ? AND status = 'running'
  `).get(agentId, companyId) as any;
  if (runningCount?.cnt > 0) return { allowed: false, reason: "Agent has an active run" };

  return { allowed: true };
}

/** Start a run (move from queued to running) */
export function startRun(runId: string, companyId: string, agentId: string) {
  const now = nowEpoch();
  db().prepare(`
    UPDATE heartbeat_runs SET status = 'running', started_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'
  `).run(now, now, runId);

  // Update agent status
  db().prepare(`UPDATE agents SET status = 'running', last_heartbeat_at = ?, updated_at = ? WHERE id = ?`).run(now, now, agentId);

  emitRunStatus(companyId, runId, "running", agentId);
  emitAgentStatus(companyId, agentId, "running");
}

/** Complete a run */
export function completeRun(runId: string, companyId: string, agentId: string, result: Partial<HeartbeatResult>) {
  const now = nowEpoch();
  const status = result.status || "succeeded";

  db().prepare(`
    UPDATE heartbeat_runs
    SET status = ?, input_tokens = ?, cached_input_tokens = 0, output_tokens = ?, cost_cents = ?, error = ?, finished_at = ?, updated_at = ?
    WHERE id = ?
  `).run(status, result.inputTokens || 0, result.outputTokens || 0, result.costCents || 0, result.error || null, now, now, runId);

  // Update agent status back to active/idle
  const newStatus = status === "failed" ? "error" : "active";
  db().prepare(`UPDATE agents SET status = ?, updated_at = ? WHERE id = ?`).run(newStatus, now, agentId);

  // Record cost
  if (result.costCents && result.costCents > 0) {
    const run = db().prepare(`SELECT issue_id, project_id FROM heartbeat_runs WHERE id = ?`).get(runId) as any;
    db().prepare(`
      INSERT INTO cost_events (id, company_id, agent_id, issue_id, project_id, heartbeat_run_id, cost_cents, input_tokens, output_tokens, occurred_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), companyId, agentId, run?.issue_id || null, run?.project_id || null, runId, result.costCents, result.inputTokens || 0, result.outputTokens || 0, now, now);

    // Update spend
    db().prepare(`UPDATE agents SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?`).run(result.costCents, now, agentId);
    db().prepare(`UPDATE companies SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?`).run(result.costCents, now, companyId);
  }

  // Complete wakeup request
  db().prepare(`UPDATE wakeup_requests SET status = 'completed', updated_at = ? WHERE claimed_by_run_id = ?`).run(now, runId);

  emitRunStatus(companyId, runId, status, agentId);
  emitAgentStatus(companyId, agentId, newStatus);
}

/** Cancel a run */
export function cancelRun(runId: string, companyId: string) {
  const run = db().prepare(`SELECT agent_id, status FROM heartbeat_runs WHERE id = ? AND company_id = ?`).get(runId, companyId) as any;
  if (!run) return;
  if (run.status !== "queued" && run.status !== "running") return;

  completeRun(runId, companyId, run.agent_id, { status: "cancelled" });
}

/** Add a log entry for a run */
export function addRunLog(runId: string, companyId: string, level: string, message: string, data?: Record<string, unknown>) {
  db().prepare(`
    INSERT INTO run_logs (id, run_id, company_id, level, message, data, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), runId, companyId, level, message, JSON.stringify(data || {}), nowEpoch());
}

/** Execute a full heartbeat cycle */
export async function executeHeartbeat(input: HeartbeatInput): Promise<HeartbeatResult> {
  // Preflight
  const check = preflightCheck(input.companyId, input.agentId);
  if (!check.allowed) {
    throw new Error(`Preflight failed: ${check.reason}`);
  }

  // Create run
  const runId = createHeartbeatRun(input);

  try {
    // Start
    startRun(runId, input.companyId, input.agentId);
    addRunLog(runId, input.companyId, "info", "Heartbeat started", { source: input.source, triggerDetail: input.triggerDetail });

    // Get agent config for runtime execution
    const agent = db().prepare(`SELECT * FROM agents WHERE id = ? AND company_id = ?`).get(input.agentId, input.companyId) as any;
    if (!agent) throw new Error("Agent not found");

    // Issue checkout if specified
    if (input.issueId) {
      const now = nowEpoch();
      const result = db().prepare(`
        UPDATE issues SET agent_assignee_id = ?, checkout_run_id = ?, execution_run_id = ?, status = 'in_progress',
        started_at = COALESCE(started_at, ?), updated_at = ?
        WHERE id = ? AND company_id = ? AND (status IN ('backlog', 'todo') OR (agent_assignee_id = ? AND checkout_run_id = ?))
      `).run(input.agentId, runId, runId, now, now, input.issueId, input.companyId, input.agentId, runId);

      if (result.changes === 0) {
        addRunLog(runId, input.companyId, "warn", "Could not checkout issue", { issueId: input.issueId });
      }
    }

    // Execute agent (placeholder for real runtime execution)
    // In a real implementation, this would invoke ClaudeCodeAgent, CodexAgent, etc.
    const executionResult = await executeAgentRuntime(agent, input, runId);

    // Post-process
    const heartbeatResult: HeartbeatResult = {
      runId,
      status: "succeeded",
      inputTokens: executionResult.inputTokens || 0,
      outputTokens: executionResult.outputTokens || 0,
      costCents: executionResult.costCents || 0,
    };

    completeRun(runId, input.companyId, input.agentId, heartbeatResult);

    // Release issue checkout
    if (input.issueId) {
      const now = nowEpoch();
      db().prepare(`
        UPDATE issues SET checkout_run_id = NULL, execution_run_id = NULL, updated_at = ? WHERE id = ? AND checkout_run_id = ?
      `).run(now, input.issueId, runId);
    }

    // Log activity
    emitActivity(input.companyId, "heartbeat.completed", "heartbeat_run", runId, {
      agentId: input.agentId,
      status: "succeeded",
    });

    return heartbeatResult;
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    addRunLog(runId, input.companyId, "error", `Heartbeat failed: ${errMsg}`);
    completeRun(runId, input.companyId, input.agentId, { status: "failed", error: errMsg });

    return {
      runId,
      status: "failed",
      error: errMsg,
      inputTokens: 0,
      outputTokens: 0,
      costCents: 0,
    };
  }
}

/** Execute the agent runtime (placeholder — real implementation in ticket 008) */
async function executeAgentRuntime(
  agent: any,
  input: HeartbeatInput,
  runId: string,
): Promise<{ inputTokens: number; outputTokens: number; costCents: number; output?: string }> {
  const runtimeType = agent.runtime_type;

  addRunLog(runId, input.companyId, "info", `Executing runtime: ${runtimeType}`, {
    model: JSON.parse(agent.runtime_config || "{}").model,
  });

  // For now, simulate a successful run
  // Real implementation will use the agent factory to invoke ClaudeCodeAgent, CodexAgent, etc.
  await new Promise((resolve) => setTimeout(resolve, 100));

  addRunLog(runId, input.companyId, "info", "Agent execution completed");

  return {
    inputTokens: 0,
    outputTokens: 0,
    costCents: 0,
    output: "Heartbeat completed (simulated)",
  };
}
