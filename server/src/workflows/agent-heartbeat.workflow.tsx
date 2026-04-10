/** @jsxImportSource smithers-orchestrator */
import { Approval } from "smithers-orchestrator";
import { Workflow, Task, Sequence, smithers, outputs } from "./schemas.js";
import { TokenLimiter, TryCatchFinally } from "smithers-orchestrator";
import { fromAgentRecord } from "../agents/factory.js";
import { getSqlite } from "../domain/db/client.js";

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

export default smithers((ctx) => {
  const input = ctx.input as HeartbeatInput;
  const preflight = ctx.outputMaybe(outputs.preflight, { nodeId: "preflight" });
  const checkout = ctx.outputMaybe(outputs.checkout, { nodeId: "checkout" });
  const execution = ctx.outputMaybe(outputs.execution, { nodeId: "execute" });

  return (
    <Workflow name="agent.heartbeat">
      <TryCatchFinally
        try={
          <Sequence>
            {/* Step 1: Preflight — verify agent status, budget, concurrency */}
            <Task id="preflight" output={outputs.preflight}>
              {() => {
                const db = getSqlite();
                const agent = db.prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?").get(input.agentId, input.companyId) as any;
                if (!agent) return { blocked: true, reason: "Agent not found", agentId: input.agentId, companyId: input.companyId, issueId: null, projectId: null, runtimeType: "unknown", runtimeConfig: {}, timeoutMs: 0 };
                if (agent.status === "paused" || agent.status === "terminated" || agent.status === "pending_approval") {
                  return { blocked: true, reason: `Agent is ${agent.status}`, agentId: input.agentId, companyId: input.companyId, issueId: null, projectId: null, runtimeType: agent.runtime_type, runtimeConfig: JSON.parse(agent.runtime_config || "{}"), timeoutMs: 0 };
                }
                // Check company status
                const company = db.prepare("SELECT status FROM companies WHERE id = ?").get(input.companyId) as any;
                if (company?.status === "paused") return { blocked: true, reason: "Company is paused", agentId: input.agentId, companyId: input.companyId, issueId: null, projectId: null, runtimeType: agent.runtime_type, runtimeConfig: {}, timeoutMs: 0 };

                // Check budget hard stop
                const incident = db.prepare("SELECT id FROM budget_incidents WHERE company_id = ? AND status = 'active'").get(input.companyId) as any;
                if (incident) return { blocked: true, reason: "Budget hard stop active", agentId: input.agentId, companyId: input.companyId, issueId: null, projectId: null, runtimeType: agent.runtime_type, runtimeConfig: {}, timeoutMs: 0 };

                const config = JSON.parse(agent.runtime_config || "{}");
                const issue = input.issueId ? db.prepare("SELECT project_id FROM issues WHERE id = ?").get(input.issueId) as any : null;

                // Update agent to running
                const now = Math.floor(Date.now() / 1000);
                db.prepare("UPDATE agents SET status = 'running', last_heartbeat_at = ?, updated_at = ? WHERE id = ?").run(now, now, input.agentId);

                return {
                  blocked: false,
                  agentId: input.agentId,
                  companyId: input.companyId,
                  issueId: input.issueId || null,
                  projectId: issue?.project_id || null,
                  runtimeType: agent.runtime_type,
                  runtimeConfig: config,
                  timeoutMs: config.timeoutMs || 30 * 60 * 1000,
                };
              }}
            </Task>

            {/* Step 2: Issue checkout (only if not blocked and issue specified) */}
            {preflight && !preflight.blocked && preflight.issueId ? (
              <Task id="checkout" output={outputs.checkout}>
                {() => {
                  const db = getSqlite();
                  const now = Math.floor(Date.now() / 1000);
                  const result = db.prepare(`
                    UPDATE issues SET agent_assignee_id = ?, status = 'in_progress',
                    started_at = COALESCE(started_at, ?), execution_lock_at = ?, updated_at = ?
                    WHERE id = ? AND company_id = ? AND status IN ('backlog', 'todo')
                  `).run(input.agentId, now, now, now, preflight.issueId, input.companyId);
                  return {
                    issueId: preflight.issueId,
                    acquired: result.changes > 0,
                    conflict: result.changes === 0 ? "Issue not available for checkout" : undefined,
                  };
                }}
              </Task>
            ) : null}

            {/* Step 3: Execute agent with Smithers Aspects for cost tracking */}
            {preflight && !preflight.blocked ? (
              <TokenLimiter max={200000} perTask={50000} onExceeded="warn">
                <Task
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
              </TokenLimiter>
            ) : null}

            {/* Step 4: Post-process — record costs, update state */}
            {execution ? (
              <Task id="postprocess" output={outputs.runResult}>
                {() => {
                  const db = getSqlite();
                  const now = Math.floor(Date.now() / 1000);

                  // Record cost
                  if (execution.costCents > 0) {
                    const { randomUUID } = require("node:crypto");
                    db.prepare(`INSERT INTO cost_events (id, company_id, agent_id, issue_id, cost_cents, input_tokens, output_tokens, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                      randomUUID(), input.companyId, input.agentId, preflight?.issueId || null,
                      execution.costCents, execution.inputTokens, execution.outputTokens, now, now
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

                  return {
                    status: execution.error ? "failed" : "succeeded" as const,
                    summary: execution.output?.slice(0, 500),
                    costCents: execution.costCents,
                    error: execution.error,
                  };
                }}
              </Task>
            ) : null}
          </Sequence>
        }
        catch={(error) => (
          <Task id="handle-error" output={outputs.runResult}>
            {() => {
              // Ensure agent returns to active on failure
              const db = getSqlite();
              const now = Math.floor(Date.now() / 1000);
              db.prepare("UPDATE agents SET status = 'error', updated_at = ? WHERE id = ?").run(now, input.agentId);
              return { status: "failed" as const, costCents: 0, error: String(error) };
            }}
          </Task>
        )}
      />
    </Workflow>
  );
});

function buildPrompt(input: HeartbeatInput, preflight: any, checkout: any): string {
  const db = getSqlite();
  const parts: string[] = [];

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
