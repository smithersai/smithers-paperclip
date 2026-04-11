/** @jsxImportSource smithers-orchestrator */
import { Approval } from "smithers-orchestrator";
import { Workflow, Task, Sequence, smithers, outputs } from "./schemas.js";
import { getSqlite } from "../domain/db/client.js";

type ApprovalBridgeInput = {
  companyId: string;
  approvalId: string;
  type: string;
  title: string;
  description?: string;
  payload?: Record<string, unknown>;
};

export default smithers((ctx: any) => {
  const input = ctx.input as ApprovalBridgeInput;
  const decision = ctx.outputMaybe(outputs.approvalDecision, { nodeId: "wait-for-decision" });

  return (
    <Workflow name="approval.bridge">
      <Sequence>
        {/* Smithers durable approval — survives crashes, waits indefinitely */}
        <Approval
          id="wait-for-decision"
          output={outputs.approvalDecision}
          request={{
            title: input.title,
            summary: input.description || "",
            metadata: { approvalId: input.approvalId, type: input.type },
          }}
          onDeny="continue"
        />

        {/* After human decides, sync back to product approval record */}
        {decision ? (
          <Task id="sync-decision" output={outputs.runResult}>
            {() => {
              const db = getSqlite();
              const now = Math.floor(Date.now() / 1000);
              const status = decision.approved ? "approved" : "rejected";
              db.prepare("UPDATE approvals SET status = ?, decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ?").run(
                status, decision.note, decision.decidedBy, now, now, input.approvalId
              );

              // If hire approval and approved, create the agent
              if (input.type === "hire_agent" && decision.approved) {
                const approval = db.prepare("SELECT payload FROM approvals WHERE id = ?").get(input.approvalId) as any;
                if (approval?.payload) {
                  const payload = JSON.parse(approval.payload);
                  if (payload.agentId) {
                    db.prepare("UPDATE agents SET status = 'active', updated_at = ? WHERE id = ?").run(now, payload.agentId);
                  }
                }
              }

              return { status: "succeeded" as const, costCents: 0, error: null };
            }}
          </Task>
        ) : null}
      </Sequence>
    </Workflow>
  );
});
