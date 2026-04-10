/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, smithers, outputs } from "./schemas.js";
import { getSqlite } from "../domain/db/client.js";
import { randomUUID } from "node:crypto";

type BudgetEvalInput = {
  companyId: string;
  costEventId?: string;
};

export default smithers((ctx) => {
  const input = ctx.input as BudgetEvalInput;

  return (
    <Workflow name="budget.evaluate">
      <Task id="evaluate" output={outputs.budgetResult}>
        {() => {
          const db = getSqlite();
          const now = Math.floor(Date.now() / 1000);

          // Get all active hard-stop policies for this company
          const policies = db.prepare("SELECT * FROM budget_policies WHERE company_id = ? AND active = 1 AND hard_stop = 1").all(input.companyId) as any[];

          for (const policy of policies) {
            let currentSpend = 0;
            if (policy.scope === "company") {
              const row = db.prepare("SELECT current_month_spend FROM companies WHERE id = ?").get(input.companyId) as any;
              currentSpend = row?.current_month_spend || 0;
            } else if (policy.scope === "agent") {
              const row = db.prepare("SELECT current_month_spend FROM agents WHERE id = ?").get(policy.scope_id) as any;
              currentSpend = row?.current_month_spend || 0;
            } else if (policy.scope === "project") {
              const row = db.prepare("SELECT COALESCE(SUM(cost_cents), 0) as total FROM cost_events WHERE project_id = ? AND occurred_at >= ?").get(policy.scope_id, getMonthStart()) as any;
              currentSpend = row?.total || 0;
            }

            if (currentSpend >= policy.amount) {
              // Check if incident already exists
              const existing = db.prepare("SELECT id FROM budget_incidents WHERE budget_policy_id = ? AND status = 'active'").get(policy.id) as any;
              if (!existing) {
                const incidentId = randomUUID();
                db.prepare("INSERT INTO budget_incidents (id, company_id, budget_policy_id, observed_amount, threshold, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)").run(
                  incidentId, input.companyId, policy.id, currentSpend, policy.amount, now, now
                );

                // Pause the affected scope
                if (policy.scope === "company") {
                  db.prepare("UPDATE companies SET status = 'paused', pause_reason = 'budget', paused_at = ?, updated_at = ? WHERE id = ?").run(now, now, input.companyId);
                } else if (policy.scope === "agent") {
                  db.prepare("UPDATE agents SET status = 'paused', pause_reason = 'budget', paused_at = ?, updated_at = ? WHERE id = ?").run(now, now, policy.scope_id);
                }

                return {
                  breached: true,
                  scope: policy.scope,
                  scopeId: policy.scope_id || input.companyId,
                  observed: currentSpend,
                  threshold: policy.amount,
                  incidentId,
                };
              }
            }
          }

          return { breached: false, scope: "company", scopeId: input.companyId, observed: 0, threshold: 0, incidentId: null };
        }}
      </Task>
    </Workflow>
  );
});

function getMonthStart(): number {
  const now = new Date();
  return Math.floor(new Date(now.getUTCFullYear(), now.getUTCMonth(), 1).getTime() / 1000);
}
