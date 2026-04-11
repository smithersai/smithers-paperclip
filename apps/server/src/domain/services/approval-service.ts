/**
 * Approval domain service.
 *
 * Manages hire approvals, budget override approvals, strategy approvals,
 * and general board approval requests. Integrates with Smithers
 * <Approval>/<ApprovalGate>/<HumanTask> workflow primitives.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, parseJson, nowEpoch } from "./helpers.js";
import { assertCompanyOwnership } from "./invariants.js";
import { redactSensitiveFields } from "./redaction.js";

function db() {
  return getSqlite();
}

function hydrateApproval(row: Record<string, any>): Record<string, any> {
  const approval = toCamel(row);
  approval.payload = parseJson(row.payload);
  return approval;
}

function ensureIssueCompany(companyId: string, issueId: string | null | undefined) {
  if (!issueId) return;
  const row = db()
    .prepare("SELECT company_id FROM issues WHERE id = ?")
    .get(issueId) as { company_id: string } | undefined;
  assertCompanyOwnership(companyId, row?.company_id, "Issue");
}

function ensureAgentCompany(companyId: string, agentId: string | null | undefined) {
  if (!agentId) return;
  const row = db()
    .prepare("SELECT company_id FROM agents WHERE id = ?")
    .get(agentId) as { company_id: string } | undefined;
  assertCompanyOwnership(companyId, row?.company_id, "Agent");
}

export const approvalService = {
  /** List approvals for a company. */
  list(companyId: string, filters?: { status?: string; type?: string; requesterId?: string }) {
    let sql = "SELECT * FROM approvals WHERE company_id = ?";
    const params: any[] = [companyId];

    if (filters?.status) {
      sql += " AND status = ?";
      params.push(filters.status);
    }
    if (filters?.type) {
      sql += " AND type = ?";
      params.push(filters.type);
    }
    if (filters?.requesterId) {
      sql += " AND requester_id = ?";
      params.push(filters.requesterId);
    }

    sql += " ORDER BY created_at DESC";
    const rows = db().prepare(sql).all(...params) as Record<string, any>[];
    return rows.map(hydrateApproval);
  },

  /** Fetch an approval by id for a company. */
  getById(companyId: string, id: string) {
    const row = db()
      .prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    return row ? hydrateApproval(row) : null;
  },

  /** Create an approval for a company. */
  create(
    companyId: string,
    data: {
      type: string;
      title: string;
      description?: string;
      payload?: any;
      requesterId: string;
      requesterType: string;
      linkedIssueId?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();
    ensureIssueCompany(companyId, data.linkedIssueId ?? null);
    if (data.requesterType === "agent") {
      ensureAgentCompany(companyId, data.requesterId);
    }

    db()
      .prepare(
        `INSERT INTO approvals (id, company_id, type, title, description, payload, requester_id, requester_type,
         status, linked_issue_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        data.type,
        data.title,
        data.description ?? null,
        JSON.stringify(redactSensitiveFields(data.payload ?? {})),
        data.requesterId,
        data.requesterType,
        data.linkedIssueId ?? null,
        now,
        now,
      );

    return this.getById(companyId, id);
  },

  /** Approve a pending approval. */
  approve(companyId: string, id: string, userId: string, note?: string) {
    const existing = db()
      .prepare("SELECT status FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId) as { status: string } | undefined;
    if (!existing) throw new Error("Approval not found");

    // Idempotent if already approved
    if (existing.status === "approved") return this.getById(companyId, id);

    const now = nowEpoch();
    db()
      .prepare(
        `UPDATE approvals SET status = 'approved', decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ?
         WHERE id = ? AND company_id = ?`,
      )
      .run(note ?? null, userId, now, now, id, companyId);

    return this.getById(companyId, id);
  },

  /** Reject a pending approval. */
  reject(companyId: string, id: string, userId: string, note?: string) {
    const existing = db()
      .prepare("SELECT status FROM approvals WHERE id = ? AND company_id = ?")
      .get(id, companyId) as { status: string } | undefined;
    if (!existing) throw new Error("Approval not found");

    // Idempotent if already rejected
    if (existing.status === "rejected") return this.getById(companyId, id);

    const now = nowEpoch();
    db()
      .prepare(
        `UPDATE approvals SET status = 'rejected', decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ?
         WHERE id = ? AND company_id = ?`,
      )
      .run(note ?? null, userId, now, now, id, companyId);

    return this.getById(companyId, id);
  },

  /** Request a revision for an approval. */
  requestRevision(companyId: string, id: string, userId: string, note?: string) {
    const now = nowEpoch();
    db()
      .prepare(
        `UPDATE approvals SET status = 'revision_requested', decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ?
         WHERE id = ? AND company_id = ?`,
      )
      .run(note ?? null, userId, now, now, id, companyId);

    return this.getById(companyId, id);
  },

  /** Resubmit an approval for review. */
  resubmit(companyId: string, id: string) {
    const now = nowEpoch();
    db()
      .prepare(
        `UPDATE approvals SET status = 'pending', decision_note = NULL, decision_user_id = NULL, decision_at = NULL, updated_at = ?
         WHERE id = ? AND company_id = ?`,
      )
      .run(now, id, companyId);

    return this.getById(companyId, id);
  },
};
