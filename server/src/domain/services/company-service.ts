/**
 * Company domain service.
 *
 * Handles company CRUD, branding, archival, deletion, statistics,
 * and company-scoping enforcement.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch, buildSetClause } from "./helpers.js";

function db() {
  return getSqlite();
}

function generatePrefix(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z]/g, "").toUpperCase();
  if (cleaned.length >= 3) return cleaned.slice(0, 3);
  return cleaned.padEnd(3, "X");
}

function ensureUniquePrefix(prefix: string): string {
  let candidate = prefix;
  let attempt = 0;
  while (true) {
    const existing = db()
      .prepare("SELECT id FROM companies WHERE issue_prefix = ?")
      .get(candidate);
    if (!existing) return candidate;
    attempt++;
    // Replace last char(s) with incrementing letter
    const base = prefix.slice(0, 2);
    candidate = base + String.fromCharCode(65 + (attempt % 26));
    if (attempt > 260) throw new Error("Unable to generate unique prefix");
  }
}

export const companyService = {
  list() {
    const rows = db().prepare("SELECT * FROM companies ORDER BY created_at DESC").all() as Record<string, any>[];
    return toCamelArray(rows);
  },

  getById(id: string) {
    const row = db().prepare("SELECT * FROM companies WHERE id = ?").get(id) as Record<string, any> | undefined;
    return row ? toCamel(row) : null;
  },

  create(data: { name: string; description?: string; issuePrefix?: string }) {
    const id = randomUUID();
    const now = nowEpoch();
    let prefix = data.issuePrefix
      ? data.issuePrefix.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 5)
      : generatePrefix(data.name);
    prefix = ensureUniquePrefix(prefix);

    db()
      .prepare(
        `INSERT INTO companies (id, name, description, issue_prefix, issue_counter, status, current_month_spend, require_board_approval, feedback_sharing, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 'active', 0, 0, 0, ?, ?)`,
      )
      .run(id, data.name, data.description ?? null, prefix, now, now);

    return this.getById(id);
  },

  update(id: string, data: Record<string, any>) {
    const { clause, params } = buildSetClause(data, [
      "name",
      "description",
      "status",
      "pauseReason",
      "monthlyBudget",
      "requireBoardApproval",
      "feedbackSharing",
      "consentAt",
      "consentByUserId",
      "termsVersion",
    ]);
    if (!clause) return this.getById(id);
    const now = nowEpoch();
    db()
      .prepare(`UPDATE companies SET ${clause}, updated_at = ? WHERE id = ?`)
      .run(...params, now, id);
    return this.getById(id);
  },

  archive(id: string) {
    const now = nowEpoch();
    db()
      .prepare("UPDATE companies SET status = 'archived', updated_at = ? WHERE id = ?")
      .run(now, id);
    return this.getById(id);
  },

  delete(id: string) {
    // Foreign keys with CASCADE handle child rows
    db().prepare("DELETE FROM companies WHERE id = ?").run(id);
  },

  stats(id: string) {
    const agentCount =
      (db().prepare("SELECT COUNT(*) as cnt FROM agents WHERE company_id = ?").get(id) as any)?.cnt ?? 0;
    const issueCount =
      (db().prepare("SELECT COUNT(*) as cnt FROM issues WHERE company_id = ?").get(id) as any)?.cnt ?? 0;
    const openIssueCount =
      (
        db()
          .prepare(
            "SELECT COUNT(*) as cnt FROM issues WHERE company_id = ? AND status NOT IN ('done', 'cancelled')",
          )
          .get(id) as any
      )?.cnt ?? 0;
    const runCount =
      (db().prepare("SELECT COUNT(*) as cnt FROM heartbeat_runs WHERE company_id = ?").get(id) as any)?.cnt ?? 0;
    const monthSpend =
      (db().prepare("SELECT current_month_spend as spend FROM companies WHERE id = ?").get(id) as any)?.spend ?? 0;

    return { agentCount, issueCount, openIssueCount, runCount, monthSpend };
  },

  updateBranding(id: string, data: { brandColor?: string; logoAssetId?: string }) {
    const { clause, params } = buildSetClause(data, ["brandColor", "logoAssetId"]);
    if (!clause) return this.getById(id);
    const now = nowEpoch();
    db()
      .prepare(`UPDATE companies SET ${clause}, updated_at = ? WHERE id = ?`)
      .run(...params, now, id);
    return this.getById(id);
  },

  incrementIssueCounter(id: string) {
    const result = db()
      .prepare(
        "UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ? RETURNING issue_counter",
      )
      .get(nowEpoch(), id) as { issue_counter: number } | undefined;
    if (!result) throw new Error(`Company not found: ${id}`);
    return result.issue_counter;
  },
};
