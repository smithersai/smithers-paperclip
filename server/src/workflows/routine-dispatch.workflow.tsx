/** @jsxImportSource smithers-orchestrator */
import { Workflow, Task, Sequence, smithers, outputs } from "./schemas.js";
import { getSqlite } from "../domain/db/client.js";
import { randomUUID } from "node:crypto";

type RoutineDispatchInput = {
  companyId: string;
  routineId: string;
  triggerId?: string;
  source: "schedule" | "webhook" | "api" | "manual";
  payload?: Record<string, unknown>;
  idempotencyKey?: string;
};

export default smithers((ctx) => {
  const input = ctx.input as RoutineDispatchInput;

  return (
    <Workflow name="routine.dispatch">
      <Task id="dispatch" output={outputs.routineDispatch}>
        {() => {
          const db = getSqlite();
          const routine = db.prepare("SELECT * FROM routines WHERE id = ? AND company_id = ?").get(input.routineId, input.companyId) as any;
          if (!routine || routine.status !== "active") {
            return { issueId: "", issueIdentifier: "", coalesced: false, wakeupQueued: false };
          }

          // Check concurrency policy
          if (routine.concurrency_policy === "skip_if_active") {
            const active = db.prepare("SELECT id FROM issues WHERE company_id = ? AND origin_id = ? AND status IN ('todo', 'in_progress')").get(input.companyId, input.routineId) as any;
            if (active) return { issueId: active.id, issueIdentifier: "", coalesced: false, wakeupQueued: false };
          }
          if (routine.concurrency_policy === "coalesce_if_active") {
            const active = db.prepare("SELECT id, identifier FROM issues WHERE company_id = ? AND origin_id = ? AND status IN ('todo', 'in_progress')").get(input.companyId, input.routineId) as any;
            if (active) return { issueId: active.id, issueIdentifier: active.identifier, coalesced: true, wakeupQueued: false };
          }

          // Create issue from routine
          const company = db.prepare("SELECT issue_prefix, issue_counter FROM companies WHERE id = ?").get(input.companyId) as any;
          const counter = company.issue_counter + 1;
          db.prepare("UPDATE companies SET issue_counter = ?, updated_at = ? WHERE id = ?").run(counter, Math.floor(Date.now() / 1000), input.companyId);

          const issueId = randomUUID();
          const identifier = `${company.issue_prefix}-${counter}`;
          const now = Math.floor(Date.now() / 1000);

          // Interpolate variables into title/description
          let title = routine.title;
          let description = routine.description || "";
          const vars = JSON.parse(routine.variables || "[]");
          for (const v of vars) {
            const val = input.payload?.[v.name] ?? v.default ?? "";
            title = title.replace(`{{${v.name}}}`, String(val));
            description = description.replace(`{{${v.name}}}`, String(val));
          }

          db.prepare(`INSERT INTO issues (id, company_id, project_id, goal_id, parent_id, title, description, status, priority, issue_number, identifier, origin_kind, origin_id, assignee_runtime_overrides, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, 'routine_execution', ?, '{}', ?, ?)`).run(
            issueId, input.companyId, routine.project_id, routine.goal_id, routine.parent_issue_id,
            title, description, routine.priority, counter, identifier, input.routineId, now, now
          );

          // Record routine run
          db.prepare(`INSERT INTO routine_runs (id, routine_id, company_id, trigger_id, source, trigger_payload, idempotency_key, linked_issue_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)`).run(
            randomUUID(), input.routineId, input.companyId, input.triggerId || null, input.source,
            JSON.stringify(input.payload || {}), input.idempotencyKey || null, issueId, now, now
          );

          // Queue wakeup if assignee set
          let wakeupQueued = false;
          if (routine.assignee_id) {
            db.prepare("UPDATE issues SET agent_assignee_id = ?, updated_at = ? WHERE id = ?").run(routine.assignee_id, now, issueId);
            db.prepare(`INSERT INTO wakeup_requests (id, company_id, agent_id, source, trigger_detail, reason, status, created_at, updated_at) VALUES (?, ?, ?, 'assignment', 'system', ?, 'pending', ?, ?)`).run(
              randomUUID(), input.companyId, routine.assignee_id, `Routine: ${title}`, now, now
            );
            wakeupQueued = true;
          }

          // Update routine timestamps
          db.prepare("UPDATE routines SET last_triggered_at = ?, last_enqueued_at = ?, updated_at = ? WHERE id = ?").run(now, now, now, input.routineId);

          return { issueId, issueIdentifier: identifier, coalesced: false, wakeupQueued };
        }}
      </Task>
    </Workflow>
  );
});
