/** @jsxImportSource smithers-orchestrator */
import { randomUUID } from "node:crypto";
import { Workflow, Task, Sequence, smithers, outputs } from "./schemas.js";
import { TryCatchFinally } from "smithers-orchestrator";
import { fromAgentRecord } from "../agents/factory.js";
import {
  applyRuntimeSessionHint,
  loadRuntimeSessionHint,
  persistRuntimeSessionProjection,
  projectHeartbeatRunSession,
  runtimeTaskKey,
} from "../agents/runtime-session.js";
import { resolveConfig } from "../config.js";
import { getSqlite } from "../domain/db/client.js";
import { agentInstructionService } from "../domain/services/agent-instruction-service.js";
import { budgetService } from "../domain/services/budget-service.js";
import { paperclipProductToolNames, registerTools } from "../tools/registry.js";
import { pluginRegistryService } from "../plugins/registry.js";
import {
  finalizeHeartbeatRun,
  markHeartbeatRunRunning,
  setWakeupRequestStatus,
} from "./run-finalizers.js";
import { withWorkflowTaskIdempotency } from "./task-idempotency.js";
import type { AgentLike } from "smithers-orchestrator";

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

const paperclipProductTools = registerTools();
const baseHeartbeatAllowTools = ["read", "write", "edit", "grep", "bash"];

function heartbeatAllowTools(): string[] {
  const pluginToolNames = Object.keys(pluginRegistryService.runtimeToolMapSync());
  return Array.from(new Set([...baseHeartbeatAllowTools, ...paperclipProductToolNames, ...pluginToolNames]));
}

function attachRuntimeTools(agent: AgentLike): AgentLike {
  const pluginTools = pluginRegistryService.runtimeToolMapSync();
  Object.defineProperty(agent, "tools", {
    value: {
      ...(agent.tools ?? {}),
      ...paperclipProductTools,
      ...pluginTools,
    },
    configurable: true,
    enumerable: true,
    writable: true,
  });
  return agent;
}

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
                budgetService.ensureCurrentMonthSpendWindow(input.companyId);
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
                const taskSessionKey = runtimeTaskKey(input.issueId);
                const sessionHint = loadRuntimeSessionHint(db, {
                  agentId: input.agentId,
                  taskKey: taskSessionKey,
                });
                const runtimeConfig = applyRuntimeSessionHint(config, sessionHint);
                if (input.issueId && !issue) {
                  return blockedPreflight(input, "Issue not found", {
                    runtimeType: agent.runtime_type,
                    runtimeConfig,
                    taskSessionKey,
                    sessionIdBefore: sessionHint.sessionId,
                    sessionDisplayIdBefore: sessionHint.sessionDisplayId,
                  });
                }

                if (agent.status === "paused" || agent.status === "terminated" || agent.status === "pending_approval" || agent.status === "running") {
                  return blockedPreflight(input, `Agent is ${agent.status}`, {
                    projectId: issue?.project_id || null,
                    runtimeType: agent.runtime_type,
                    runtimeConfig,
                    taskSessionKey,
                    sessionIdBefore: sessionHint.sessionId,
                    sessionDisplayIdBefore: sessionHint.sessionDisplayId,
                  });
                }
                // Check company status
                const company = db.prepare("SELECT status FROM companies WHERE id = ?").get(input.companyId) as any;
                if (!company) {
                  return blockedPreflight(input, "Company not found", {
                    projectId: issue?.project_id || null,
                    runtimeType: agent.runtime_type,
                    runtimeConfig,
                    taskSessionKey,
                    sessionIdBefore: sessionHint.sessionId,
                    sessionDisplayIdBefore: sessionHint.sessionDisplayId,
                  });
                }
                if (company.status === "paused") {
                  return blockedPreflight(input, "Company is paused", {
                    projectId: issue?.project_id || null,
                    runtimeType: agent.runtime_type,
                    runtimeConfig,
                    taskSessionKey,
                    sessionIdBefore: sessionHint.sessionId,
                    sessionDisplayIdBefore: sessionHint.sessionDisplayId,
                  });
                }

                // Check budget hard stop for the concrete invocation scope.
                const budgetGuard = budgetService.checkInvocationAllowed(
                  input.companyId,
                  input.agentId,
                  issue?.project_id || null,
                );
                if (!budgetGuard.allowed) {
                  return blockedPreflight(input, budgetGuard.reason ?? "Budget hard stop active", {
                    projectId: issue?.project_id || null,
                    runtimeType: agent.runtime_type,
                    runtimeConfig,
                    taskSessionKey,
                    sessionIdBefore: sessionHint.sessionId,
                    sessionDisplayIdBefore: sessionHint.sessionDisplayId,
                  });
                }

                // Update agent to running
                const now = Math.floor(Date.now() / 1000);
                markHeartbeatRunRunning(db, {
                  runId: ctx.runId,
                  companyId: input.companyId,
                  agentId: input.agentId,
                  issueId: input.issueId || null,
                  projectId: issue?.project_id || null,
                  source: input.source,
                  triggerDetail: input.triggerDetail || null,
                  reason: input.reason || null,
                  wakeupRequestId: input.wakeupRequestId || null,
                  now,
                });
                setWakeupRequestStatus(db, {
                  wakeupRequestId: input.wakeupRequestId,
                  status: "claimed",
                  runId: ctx.runId,
                  now,
                });
                db.prepare("UPDATE agents SET status = 'running', last_heartbeat_at = ?, updated_at = ? WHERE id = ?").run(now, now, input.agentId);

                return {
                  blocked: false,
                  agentId: input.agentId,
                  companyId: input.companyId,
                  issueId: input.issueId || null,
                  projectId: issue?.project_id || null,
                  runtimeType: agent.runtime_type,
                  runtimeConfig,
                  timeoutMs: typeof runtimeConfig.timeoutMs === "number" ? runtimeConfig.timeoutMs : 30 * 60 * 1000,
                  taskSessionKey,
                  sessionIdBefore: sessionHint.sessionId,
                  sessionDisplayIdBefore: sessionHint.sessionDisplayId,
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
                agent={attachRuntimeTools(
                  fromAgentRecord({
                    runtimeType: preflight.runtimeType,
                    runtimeConfig: preflight.runtimeConfig,
                    name: input.agentId,
                  }),
                )}
                allowTools={heartbeatAllowTools()}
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
                  const taskSessionKey = preflight?.taskSessionKey ?? runtimeTaskKey(preflight?.issueId ?? input.issueId ?? null);
                  const sessionIdBefore = nullableString(preflight?.sessionIdBefore);
                  const sessionDisplayIdBefore = nullableString(preflight?.sessionDisplayIdBefore);
                  const sessionIdAfter = sessionIdBefore;
                  const sessionDisplayIdAfter = sessionDisplayIdBefore ?? sessionIdAfter;
                  finalizeHeartbeatRun(db, {
                    runId: ctx.runId,
                    status: "failed",
                    inputTokens: 0,
                    outputTokens: 0,
                    costCents: 0,
                    sessionId: null,
                    error,
                    now,
                  });
                  persistRuntimeSessionProjection({
                    db,
                    companyId: input.companyId,
                    agentId: input.agentId,
                    taskKey: taskSessionKey,
                    runtimeType: preflight?.runtimeType ?? "unknown",
                    runId: ctx.runId,
                    runStatus: "failed",
                    sessionIdAfter,
                    sessionDisplayIdAfter,
                    inputTokens: 0,
                    outputTokens: 0,
                    costCents: 0,
                    error,
                    now,
                  });
                  projectHeartbeatRunSession({
                    db,
                    runId: ctx.runId,
                    sessionIdBefore,
                    sessionIdAfter,
                    sessionDisplayIdAfter,
                    now,
                  });
                  setWakeupRequestStatus(db, {
                    wakeupRequestId: input.wakeupRequestId,
                    status: "failed",
                    runId: ctx.runId,
                    now,
                    error,
                  });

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
                    withWorkflowTaskIdempotency(db, `heartbeat:${ctx.runId}:cost`, () => {
                      const costEventId = randomUUID();
                      db.prepare(`INSERT INTO cost_events (id, company_id, agent_id, issue_id, project_id, heartbeat_run_id, cost_cents, input_tokens, output_tokens, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                        costEventId, input.companyId, input.agentId, preflight?.issueId || null, preflight?.projectId || null,
                        ctx.runId, execution.costCents, execution.inputTokens, execution.outputTokens, now, now
                      );
                      db.prepare("UPDATE agents SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?").run(execution.costCents, now, input.agentId);
                      db.prepare("UPDATE companies SET current_month_spend = current_month_spend + ?, updated_at = ? WHERE id = ?").run(execution.costCents, now, input.companyId);
                      budgetService.evaluate(input.companyId, { costEventId });
                    });
                  }

                  // Release issue lock
                  if (preflight?.issueId && checkout?.acquired) {
                    db.prepare("UPDATE issues SET execution_lock_at = NULL, updated_at = ? WHERE id = ?").run(now, preflight.issueId);
                  }

                  // Update agent status
                  db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ?").run(now, input.agentId);
                  const taskSessionKey = preflight?.taskSessionKey ?? runtimeTaskKey(preflight?.issueId ?? input.issueId ?? null);
                  const sessionIdBefore = nullableString(preflight?.sessionIdBefore);
                  const sessionDisplayIdBefore = nullableString(preflight?.sessionDisplayIdBefore);
                  const sessionIdAfter = nullableString(execution.sessionId) ?? sessionIdBefore;
                  const sessionDisplayIdAfter =
                    nullableString(execution.sessionDisplayId) ??
                    sessionDisplayIdBefore ??
                    sessionIdAfter;
                  const finalStatus = finalizeHeartbeatRun(db, {
                    runId: ctx.runId,
                    status,
                    inputTokens: execution.inputTokens,
                    outputTokens: execution.outputTokens,
                    costCents: execution.costCents,
                    sessionId: sessionIdAfter,
                    error: execution.error ?? null,
                    now,
                  });
                  persistRuntimeSessionProjection({
                    db,
                    companyId: input.companyId,
                    agentId: input.agentId,
                    taskKey: taskSessionKey,
                    runtimeType: preflight?.runtimeType ?? "unknown",
                    runId: ctx.runId,
                    runStatus: finalStatus,
                    sessionIdAfter,
                    sessionDisplayIdAfter,
                    sessionParams: parseRuntimeObject(execution.sessionParams),
                    inputTokens: Number(execution.inputTokens ?? 0),
                    cachedInputTokens: Number(execution.cachedInputTokens ?? 0),
                    outputTokens: Number(execution.outputTokens ?? 0),
                    costCents: Number(execution.costCents ?? 0),
                    error: nullableString(execution.error),
                    now,
                  });
                  projectHeartbeatRunSession({
                    db,
                    runId: ctx.runId,
                    sessionIdBefore,
                    sessionIdAfter,
                    sessionDisplayIdAfter,
                    now,
                  });
                  setWakeupRequestStatus(db, {
                    wakeupRequestId: input.wakeupRequestId,
                    status: finalStatus === "succeeded" ? "completed" : "failed",
                    runId: ctx.runId,
                    now,
                    error: execution.error ?? null,
                  });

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
              const taskSessionKey = preflight?.taskSessionKey ?? runtimeTaskKey(preflight?.issueId ?? input.issueId ?? null);
              const hintedSession = preflight
                ? {
                    sessionId: nullableString(preflight.sessionIdBefore),
                    sessionDisplayId: nullableString(preflight.sessionDisplayIdBefore),
                  }
                : loadRuntimeSessionHint(db, {
                    agentId: input.agentId,
                    taskKey: taskSessionKey,
                  });
              const sessionIdBefore = hintedSession.sessionId ?? null;
              const sessionDisplayIdBefore = hintedSession.sessionDisplayId ?? null;
              finalizeHeartbeatRun(db, {
                runId: ctx.runId,
                status: "failed",
                inputTokens: 0,
                outputTokens: 0,
                costCents: 0,
                sessionId: sessionIdBefore,
                error: message,
                now,
              });
              persistRuntimeSessionProjection({
                db,
                companyId: input.companyId,
                agentId: input.agentId,
                taskKey: taskSessionKey,
                runtimeType: preflight?.runtimeType ?? "unknown",
                runId: ctx.runId,
                runStatus: "failed",
                sessionIdAfter: sessionIdBefore,
                sessionDisplayIdAfter: sessionDisplayIdBefore ?? sessionIdBefore,
                inputTokens: 0,
                outputTokens: 0,
                costCents: 0,
                error: message,
                now,
              });
              projectHeartbeatRunSession({
                db,
                runId: ctx.runId,
                sessionIdBefore,
                sessionIdAfter: sessionIdBefore,
                sessionDisplayIdAfter: sessionDisplayIdBefore ?? sessionIdBefore,
                now,
              });
              setWakeupRequestStatus(db, {
                wakeupRequestId: input.wakeupRequestId,
                status: "failed",
                runId: ctx.runId,
                now,
                error: message,
              });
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
    taskSessionKey?: string;
    sessionIdBefore?: string | null;
    sessionDisplayIdBefore?: string | null;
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
    taskSessionKey: details.taskSessionKey ?? runtimeTaskKey(input.issueId),
    sessionIdBefore: details.sessionIdBefore ?? null,
    sessionDisplayIdBefore: details.sessionDisplayIdBefore ?? null,
  };
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function parseRuntimeObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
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

function buildPrompt(input: HeartbeatInput, preflight: any, checkout: any): string {
  const db = getSqlite();
  const parts: string[] = [];

  const entryInstructions = agentInstructionService.getEntryInstructions(input.companyId, input.agentId, {
    instanceDir: resolveConfig().instanceDir,
  });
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
