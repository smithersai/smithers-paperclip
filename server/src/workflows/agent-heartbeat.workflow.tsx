/** @jsxImportSource smithers-orchestrator */
import { randomUUID } from "node:crypto";
import { Workflow, Task, Sequence, smithers, outputs } from "./schemas.js";
import { TryCatchFinally } from "smithers-orchestrator";
import { fromAgentRecord } from "../agents/factory.js";
import { getSqlite } from "../domain/db/client.js";
import { agentInstructionService } from "../domain/services/agent-instruction-service.js";

// Input type
type HeartbeatInput = {
  companyId: string;
  agentId: string;
  issueId?: string | null;
  source: "timer" | "assignment" | "on_demand" | "automation";
  triggerDetail?: string | null;
  reason?: string | null;
  wakeupRequestId?: string | null;
};

export default smithers((ctx: any) => {
  const input = ctx.input as HeartbeatInput;
  const preflight = ctx.outputMaybe(outputs.preflight, { nodeId: "preflight" });
  const checkout = ctx.outputMaybe(outputs.checkout, { nodeId: "checkout" });
  const execution = ctx.outputMaybe(outputs.execution, { nodeId: "execute" });
  const checkoutRequired = Boolean(preflight && !preflight.blocked && preflight.issueId);
  const checkoutReady = !checkoutRequired || checkout?.acquired === true;
  const checkoutFailed = Boolean(checkoutRequired && checkout && !checkout.acquired);
  const shouldExecute = Boolean(preflight && !preflight.blocked && checkoutReady);
  const shouldFinalizeWithoutExecution = Boolean(preflight?.blocked || checkoutFailed);

  return (
    <Workflow name="agent.heartbeat">
      <TryCatchFinally
        try={
          <Sequence>
            {/* Step 1: Preflight — verify agent status, budget, concurrency */}
            <Task key="preflight" id="preflight" output={outputs.preflight}>
              {() => {
                const db = getSqlite();
                const agent = db.prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?").get(input.agentId, input.companyId) as any;
                if (!agent) {
                  return blockedPreflight(input, "Agent not found", {
                    runtimeType: "unknown",
                    runtimeConfig: {},
                  });
                }

                const config = parseRuntimeConfig(agent.runtime_config);
                const issue = input.issueId
                  ? db.prepare("SELECT id, project_id FROM issues WHERE id = ? AND company_id = ?").get(input.issueId, input.companyId) as any
                  : null;
                if (input.issueId && !issue) {
                  return blockedPreflight(input, "Issue not found", {
                    runtimeType: agent.runtime_type,
                    runtimeConfig: config,
                  });
                }

                if (agent.status === "paused" || agent.status === "terminated" || agent.status === "pending_approval" || agent.status === "running") {
                  return blockedPreflight(input, `Agent is ${agent.status}`, {
                    projectId: issue?.project_id || null,
                    runtimeType: agent.runtime_type,
                    runtimeConfig: config,
                  });
                }
                // Check company status
                const company = db.prepare("SELECT status FROM companies WHERE id = ?").get(input.companyId) as any;
                if (!company) {
                  return blockedPreflight(input, "Company not found", {
                    projectId: issue?.project_id || null,
                    runtimeType: agent.runtime_type,
                    runtimeConfig: config,
                  });
                }
                if (company.status === "paused") {
                  return blockedPreflight(input, "Company is paused", {
                    projectId: issue?.project_id || null,
                    runtimeType: agent.runtime_type,
                    runtimeConfig: config,
                  });
                }

                // Check budget hard stop
                const incident = db.prepare("SELECT id FROM budget_incidents WHERE company_id = ? AND status = 'active'").get(input.companyId) as any;
                if (incident) {
                  return blockedPreflight(input, "Budget hard stop active", {
                    projectId: issue?.project_id || null,
                    runtimeType: agent.runtime_type,
                    runtimeConfig: config,
                  });
                }

                // Update agent to running
                const now = Math.floor(Date.now() / 1000);
                ensureHeartbeatRun(db, ctx.runId, input, issue?.project_id || null, now);
                db.prepare("UPDATE agents SET status = 'running', last_heartbeat_at = ?, updated_at = ? WHERE id = ?").run(now, now, input.agentId);

                return {
                  blocked: false,
                  agentId: input.agentId,
                  companyId: input.companyId,
                  issueId: input.issueId || null,
                  projectId: issue?.project_id || null,
                  runtimeType: agent.runtime_type,
                  runtimeConfig: config,
                  timeoutMs: typeof config.timeoutMs === "number" ? config.timeoutMs : 30 * 60 * 1000,
                };
              }}
            </Task>

            {/* Step 2: Issue checkout (only if not blocked and issue specified) */}
            {preflight && !preflight.blocked && preflight.issueId ? (
              <Task key="checkout" id="checkout" output={outputs.checkout}>
                {() => {
                  const db = getSqlite();
                  const now = Math.floor(Date.now() / 1000);
                  const result = db.prepare(`
                    UPDATE issues SET agent_assignee_id = ?, status = 'in_progress',
                    started_at = COALESCE(started_at, ?), execution_lock_at = ?,
                    checkout_run_id = COALESCE(checkout_run_id, ?),
                    execution_run_id = COALESCE(execution_run_id, ?),
                    updated_at = ?
                    WHERE id = ? AND company_id = ? AND status IN ('backlog', 'todo')
                  `).run(input.agentId, now, now, ctx.runId, ctx.runId, now, preflight.issueId, input.companyId);
                  return {
                    issueId: preflight.issueId,
                    acquired: result.changes > 0,
                    conflict: result.changes === 0 ? "Issue not available for checkout" : undefined,
                  };
                }}
              </Task>
            ) : null}

            {/* Step 3: Execute agent */}
            {shouldExecute ? (
              <Task
                key="execute"
                id="execute"
                output={outputs.execution}
                agent={fromAgentRecord({
                  runtimeType: preflight.runtimeType,
                  runtimeConfig: preflight.runtimeConfig,
                  name: input.agentId,
                })}
                timeoutMs={preflight.timeoutMs}
              >
                {buildPrompt(input, preflight, checkout)}
              </Task>
            ) : null}

            {/* Step 4: Post-process — record costs, update state */}
            {shouldFinalizeWithoutExecution ? (
              <Task key="postprocess-blocked" id="postprocess" output={outputs.runResult}>
                {() => {
                  const db = getSqlite();
                  const now = Math.floor(Date.now() / 1000);
                  const error = preflight?.reason || checkout?.conflict || "Heartbeat did not run";

                  if (preflight?.issueId && checkout?.acquired) {
                    db.prepare("UPDATE issues SET execution_lock_at = NULL, updated_at = ? WHERE id = ?").run(now, preflight.issueId);
                  }
                  if (checkoutFailed) {
                    db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ? AND status = 'running'").run(now, input.agentId);
                  }
                  finishHeartbeatRun(db, ctx.runId, {
                    status: "failed",
                    inputTokens: 0,
                    outputTokens: 0,
                    costCents: 0,
                    sessionId: null,
                    error,
                    now,
                  });
                  updateWakeupStatus(db, input.wakeupRequestId, "failed", ctx.runId, now);

                  return {
                    status: "failed" as const,
                    summary: error,
                    costCents: 0,
                    error,
                  };
                }}
              </Task>
            ) : execution ? (
              <Task key="postprocess" id="postprocess" output={outputs.runResult}>
                {() => {
                  const db = getSqlite();
                  const now = Math.floor(Date.now() / 1000);
                  const status = execution.error ? "failed" : "succeeded";

                  // Record cost
                  if (execution.costCents > 0) {
                    db.prepare(`INSERT INTO cost_events (id, company_id, agent_id, issue_id, project_id, heartbeat_run_id, cost_cents, input_tokens, output_tokens, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                      randomUUID(), input.companyId, input.agentId, preflight?.issueId || null, preflight?.projectId || null,
                      ctx.runId, execution.costCents, execution.inputTokens, execution.outputTokens, now, now
                    );
                    db.prepare("UPDATE agents SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?").run(execution.costCents, now, input.agentId);
                    db.prepare("UPDATE companies SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?").run(execution.costCents, now, input.companyId);
                  }

                  // Release issue lock
                  if (preflight?.issueId && checkout?.acquired) {
                    db.prepare("UPDATE issues SET execution_lock_at = NULL, updated_at = ? WHERE id = ?").run(now, preflight.issueId);
                  }

                  // Update agent status
                  db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ?").run(now, input.agentId);
                  finishHeartbeatRun(db, ctx.runId, {
                    status,
                    inputTokens: execution.inputTokens,
                    outputTokens: execution.outputTokens,
                    costCents: execution.costCents,
                    sessionId: execution.sessionId ?? null,
                    error: execution.error ?? null,
                    now,
                  });
                  updateWakeupStatus(db, input.wakeupRequestId, status === "succeeded" ? "completed" : "failed", ctx.runId, now);

                  return {
                    status: status as "succeeded" | "failed",
                    summary: execution.output?.slice(0, 500),
                    costCents: execution.costCents,
                    error: execution.error ?? null,
                  };
                }}
              </Task>
            ) : null}
          </Sequence>
        }
        catch={(error: any) => (
          <Task id="handle-error" output={outputs.runResult}>
            {() => {
              // Ensure agent returns to active on failure
              const db = getSqlite();
              const now = Math.floor(Date.now() / 1000);
              const message = error instanceof Error ? error.message : String(error);
              if (input.issueId) {
                db.prepare("UPDATE issues SET execution_lock_at = NULL, updated_at = ? WHERE id = ? AND agent_assignee_id = ?").run(now, input.issueId, input.agentId);
              }
              finishHeartbeatRun(db, ctx.runId, {
                status: "failed",
                inputTokens: 0,
                outputTokens: 0,
                costCents: 0,
                sessionId: null,
                error: message,
                now,
              });
              updateWakeupStatus(db, input.wakeupRequestId, "failed", ctx.runId, now);
              db.prepare("UPDATE agents SET status = 'error', updated_at = ? WHERE id = ?").run(now, input.agentId);
              return { status: "failed" as const, costCents: 0, error: message };
            }}
          </Task>
        )}
      />
    </Workflow>
  );
});

function parseRuntimeConfig(value: unknown): Record<string, any> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, any>;
  }
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function blockedPreflight(
  input: HeartbeatInput,
  reason: string,
  details: {
    projectId?: string | null;
    runtimeType: string;
    runtimeConfig: Record<string, unknown>;
  },
) {
  return {
    blocked: true,
    reason,
    agentId: input.agentId,
    companyId: input.companyId,
    issueId: input.issueId || null,
    projectId: details.projectId ?? null,
    runtimeType: details.runtimeType,
    runtimeConfig: details.runtimeConfig,
    timeoutMs: 0,
  };
}

function ensureHeartbeatRun(
  db: any,
  runId: string,
  input: HeartbeatInput,
  projectId: string | null,
  now: number,
) {
  db.prepare(`
    INSERT OR IGNORE INTO heartbeat_runs
    (id, company_id, agent_id, issue_id, project_id, source, trigger_detail, reason, status, wakeup_request_id, started_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)
  `).run(
    runId,
    input.companyId,
    input.agentId,
    input.issueId || null,
    projectId,
    input.source,
    input.triggerDetail || null,
    input.reason || null,
    input.wakeupRequestId || null,
    now,
    now,
    now,
  );
  db.prepare(`
    UPDATE heartbeat_runs
    SET status = 'running', project_id = COALESCE(project_id, ?), started_at = COALESCE(started_at, ?), updated_at = ?
    WHERE id = ?
  `).run(projectId, now, now, runId);
  updateWakeupStatus(db, input.wakeupRequestId, "claimed", runId, now);
}

function finishHeartbeatRun(
  db: any,
  runId: string,
  result: {
    status: "succeeded" | "failed" | "cancelled";
    inputTokens: number;
    outputTokens: number;
    costCents: number;
    sessionId: string | null;
    error: string | null;
    now: number;
  },
) {
  db.prepare(`
    UPDATE heartbeat_runs
    SET status = ?, input_tokens = ?, output_tokens = ?, cost_cents = ?, error = ?,
        session_id = ?, finished_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    result.status,
    result.inputTokens,
    result.outputTokens,
    result.costCents,
    result.error,
    result.sessionId,
    result.now,
    result.now,
    runId,
  );
}

function updateWakeupStatus(
  db: any,
  wakeupRequestId: string | null | undefined,
  status: "claimed" | "completed" | "failed",
  runId: string,
  now: number,
) {
  if (!wakeupRequestId) return;
  db.prepare(`
    UPDATE wakeup_requests
    SET status = ?, claimed_by_run_id = COALESCE(claimed_by_run_id, ?), updated_at = ?
    WHERE id = ?
  `).run(status, runId, now, wakeupRequestId);
}

function buildPrompt(input: HeartbeatInput, preflight: any, checkout: any): string {
  const db = getSqlite();
  const parts: string[] = [];

  const entryInstructions = agentInstructionService.getEntryInstructions(input.companyId, input.agentId);
  if (entryInstructions?.content.trim()) {
    parts.push(`## Agent Instructions\n${entryInstructions.content.trim()}`);
  }

  // Company context
  const company = db.prepare("SELECT name, description FROM companies WHERE id = ?").get(input.companyId) as any;
  if (company) parts.push(`You work at ${company.name}. ${company.description || ""}`);

  // Issue context
  if (preflight?.issueId) {
    const issue = db.prepare("SELECT title, description, status, priority FROM issues WHERE id = ?").get(preflight.issueId) as any;
    if (issue) {
      parts.push(`\n## Current Task\nTitle: ${issue.title}\nPriority: ${issue.priority}\n${issue.description || ""}`);
      // Include recent comments
      const comments = db.prepare("SELECT author_type, body FROM comments WHERE issue_id = ? ORDER BY created_at DESC LIMIT 5").all(preflight.issueId) as any[];
      if (comments.length) {
        parts.push("\n## Recent Comments");
        for (const c of comments.reverse()) parts.push(`[${c.author_type}]: ${c.body}`);
      }
    }
  }

  if (!parts.length) parts.push(input.reason || "Heartbeat check-in. Review your current work and report status.");
  return parts.join("\n");
}
