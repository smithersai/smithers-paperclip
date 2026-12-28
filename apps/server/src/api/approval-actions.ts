import { randomUUID } from "node:crypto";
import { resolveConfig } from "../config.js";
import { getSqlite } from "../domain/db/client.js";
import { budgetService } from "../domain/services/budget-service.js";
import { redactSensitiveFields } from "../domain/services/redaction.js";
import { gatewayPortForConfig, INTERNAL_GATEWAY_TOKEN } from "../workflows/gateway-config.js";
import { nowEpoch, parseJsonField } from "./helpers.js";

export type ApprovalDecisionStatus = "approved" | "rejected" | "revision_requested" | "pending";

type DecisionParams = {
  approvalId: string;
  companyId?: string | null;
  status: ApprovalDecisionStatus;
  note?: string | null;
  decidedBy?: string | null;
  payload?: unknown;
  description?: string | null;
};

type DecisionResult =
  | { ok: true; approval: Record<string, any> }
  | { ok: false; code: "NOT_FOUND" | "INVALID_STATE"; message: string };

function parseApprovalPayload(row: Record<string, any>): Record<string, unknown> {
  const parsed = parseJsonField(row.payload);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed as Record<string, unknown>;
}

export function redactApprovalPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {};
  return redactSensitiveFields(payload as Record<string, unknown>);
}

function getApproval(approvalId: string, companyId?: string | null) {
  if (companyId) {
    return getSqlite()
      .prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?")
      .get(approvalId, companyId) as Record<string, any> | undefined;
  }
  return getSqlite()
    .prepare("SELECT * FROM approvals WHERE id = ?")
    .get(approvalId) as Record<string, any> | undefined;
}

function isTerminalTransitionAllowed(current: string, next: ApprovalDecisionStatus) {
  if (current === next) return true;
  if (next === "approved" || next === "rejected") {
    return current === "pending" || current === "revision_requested";
  }
  if (next === "revision_requested") {
    return current === "pending";
  }
  if (next === "pending") {
    return current === "revision_requested" || current === "rejected";
  }
  return false;
}

async function gatewayRpc(method: string, params: Record<string, unknown>) {
  const config = resolveConfig();
  const response = await fetch(`http://127.0.0.1:${gatewayPortForConfig(config)}/rpc`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${INTERNAL_GATEWAY_TOKEN}`,
      "Connection": "close",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      id: randomUUID(),
      method,
      params,
    }),
  });

  const body = await response.json().catch(() => null) as
    | { ok?: boolean; payload?: unknown; error?: { message?: string } }
    | null;
  if (!response.ok || !body?.ok) {
    throw new Error(body?.error?.message ?? `Gateway RPC failed with HTTP ${response.status}`);
  }
  return body.payload;
}

async function resumeWorkflowBlockingApproval(
  row: Record<string, any>,
  status: ApprovalDecisionStatus,
  note: string | null,
) {
  if (row.type !== "issue_execution_approval") return;
  if (status === "pending") return;
  if (!row.linked_issue_id) return;

  const issue = getSqlite()
    .prepare("SELECT execution_state FROM issues WHERE id = ? AND company_id = ?")
    .get(row.linked_issue_id, row.company_id) as { execution_state?: string | null } | undefined;
  const state = parseJsonField(issue?.execution_state);
  if (!state || typeof state !== "object" || Array.isArray(state)) return;

  const workflowRunId = typeof (state as any).workflowRunId === "string" ? (state as any).workflowRunId : null;
  const approvalNodeId = typeof (state as any).approvalNodeId === "string" ? (state as any).approvalNodeId : null;
  const approvalIteration = typeof (state as any).approvalIteration === "number" ? (state as any).approvalIteration : 0;
  if (!workflowRunId || !approvalNodeId) return;

  await gatewayRpc("approvals.decide", {
    runId: workflowRunId,
    nodeId: approvalNodeId,
    iteration: approvalIteration,
    approved: status === "approved",
    note: note ?? undefined,
  });
}

function applyHireApprovalSideEffects(row: Record<string, any>, status: ApprovalDecisionStatus) {
  if (row.type !== "hire_agent" || status !== "approved") return;
  const payload = parseApprovalPayload(row);
  if (typeof payload.agentId !== "string" || payload.agentId.length === 0) return;
  const now = nowEpoch();
  getSqlite()
    .prepare(
      "UPDATE agents SET status = 'active', pause_reason = NULL, paused_at = NULL, updated_at = ? WHERE id = ? AND company_id = ?",
    )
    .run(now, payload.agentId, row.company_id);
}

function applyBudgetOverrideSideEffects(row: Record<string, any>, status: ApprovalDecisionStatus) {
  if (row.type !== "budget_override_required" || status !== "approved") return;

  const payload = parseApprovalPayload(row);
  const incidentIdFromPayload =
    typeof payload.incidentId === "string" && payload.incidentId.length > 0 ? payload.incidentId : null;
  const incident = incidentIdFromPayload
    ? getSqlite()
        .prepare("SELECT id, observed_amount FROM budget_incidents WHERE id = ? AND company_id = ?")
        .get(incidentIdFromPayload, row.company_id) as { id: string; observed_amount: number } | undefined
    : getSqlite()
        .prepare("SELECT id, observed_amount FROM budget_incidents WHERE linked_approval_id = ? AND company_id = ?")
        .get(row.id, row.company_id) as { id: string; observed_amount: number } | undefined;
  if (!incident) return;

  const amountFromPayload = Number(
    (payload.newBudgetAmount ?? payload.budgetAmount ?? payload.amount) as number | undefined,
  );
  const observedAmount = Number(incident.observed_amount ?? 0);
  const amount = Math.max(
    Number.isFinite(amountFromPayload) && amountFromPayload > 0 ? amountFromPayload : 0,
    observedAmount + 1,
  );
  budgetService.resolveIncident(row.company_id, incident.id, "raise_budget_and_resume", { amount });
}

export async function applyApprovalDecision(params: DecisionParams): Promise<DecisionResult> {
  const current = getApproval(params.approvalId, params.companyId);
  if (!current) {
    return { ok: false, code: "NOT_FOUND", message: "Approval not found" };
  }

  // A repeated approval must never rewrite the decision or replay its side effects.
  if (current.status === "approved" && params.status === "approved") {
    if (params.note != null && params.note !== current.decision_note) {
      return { ok: false, code: "INVALID_STATE", message: "Cannot change an approved decision" };
    }
    return { ok: true, approval: current };
  }

  if (!isTerminalTransitionAllowed(current.status, params.status)) {
    return {
      ok: false,
      code: "INVALID_STATE",
      message: `Cannot change approval from '${current.status}' to '${params.status}'`,
    };
  }

  const now = nowEpoch();
  if (params.status === "pending") {
    const updates: string[] = [
      "status = 'pending'",
      "decision_note = NULL",
      "decision_user_id = NULL",
      "decision_at = NULL",
      "updated_at = ?",
    ];
    const values: any[] = [now];

    if (params.payload !== undefined) {
      updates.push("payload = ?");
      values.push(JSON.stringify(redactApprovalPayload(params.payload)));
    }
    if (params.description !== undefined) {
      updates.push("description = ?");
      values.push(params.description ?? null);
    }

    values.push(current.id, current.company_id);
    getSqlite()
      .prepare(`UPDATE approvals SET ${updates.join(", ")} WHERE id = ? AND company_id = ?`)
      .run(...values);
  } else {
    getSqlite()
      .prepare(
        "UPDATE approvals SET status = ?, decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ? AND company_id = ?",
      )
      .run(
        params.status,
        params.note ?? null,
        params.decidedBy ?? null,
        now,
        now,
        current.id,
        current.company_id,
      );
  }

  const updated = getApproval(current.id, current.company_id);
  if (!updated) {
    return { ok: false, code: "NOT_FOUND", message: "Approval not found" };
  }

  applyHireApprovalSideEffects(updated, params.status);
  applyBudgetOverrideSideEffects(updated, params.status);
  try {
    await resumeWorkflowBlockingApproval(updated, params.status, params.note ?? null);
  } catch {
    // Keep approval decisions durable even when workflow bridge delivery fails.
  }

  const refreshed = getApproval(current.id, current.company_id) ?? updated;
  return { ok: true, approval: refreshed };
}
