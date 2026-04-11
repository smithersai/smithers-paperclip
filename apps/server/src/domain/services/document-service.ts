/**
 * Document domain service.
 *
 * Manages keyed markdown documents on issues with append-only
 * revision history and restore capability.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, nowEpoch } from "./helpers.js";

function db() {
  return getSqlite();
}

export const documentService = {
  ensureIssueCompany(companyId: string, issueId: string) {
    const row = db()
      .prepare("SELECT company_id FROM issues WHERE id = ?")
      .get(issueId) as { company_id: string } | undefined;
    if (!row || row.company_id !== companyId) {
      throw new Error("Issue not found");
    }
  },

  /** List documents for a company. */
  list(companyId: string, issueId: string) {
    this.ensureIssueCompany(companyId, issueId);

    const rows = db()
      .prepare(
        "SELECT * FROM documents WHERE company_id = ? AND issue_id = ? ORDER BY created_at DESC",
      )
      .all(companyId, issueId) as Record<string, any>[];
    return toCamelArray(rows);
  },

  /** Fetch a document by key for an issue. */
  getByKey(companyId: string, issueId: string, key: string) {
    this.ensureIssueCompany(companyId, issueId);

    const row = db()
      .prepare(
        "SELECT * FROM documents WHERE company_id = ? AND issue_id = ? AND key = ?",
      )
      .get(companyId, issueId, key) as Record<string, any> | undefined;
    return row ? toCamel(row) : null;
  },

  /** Create or update a document for an issue. */
  upsert(companyId: string, issueId: string, key: string, body: string, changedBy?: string) {
    this.ensureIssueCompany(companyId, issueId);

    const now = nowEpoch();

    const existing = db()
      .prepare("SELECT id FROM documents WHERE company_id = ? AND issue_id = ? AND key = ?")
      .get(companyId, issueId, key) as { id: string } | undefined;

    let docId: string;

    if (existing) {
      docId = existing.id;
      db()
        .prepare("UPDATE documents SET body = ?, updated_at = ? WHERE id = ?")
        .run(body, now, docId);
    } else {
      docId = randomUUID();
      db()
        .prepare(
          "INSERT INTO documents (id, company_id, issue_id, key, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(docId, companyId, issueId, key, body, now, now);
    }

    // Always create a revision
    const revId = randomUUID();
    db()
      .prepare(
        "INSERT INTO document_revisions (id, document_id, body, changed_by, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(revId, docId, body, changedBy ?? null, now);

    return this.getByKey(companyId, issueId, key);
  },

  /** List document revisions for an issue document. */
  getRevisions(companyId: string, issueId: string, key: string) {
    this.ensureIssueCompany(companyId, issueId);

    const doc = db()
      .prepare("SELECT id FROM documents WHERE company_id = ? AND issue_id = ? AND key = ?")
      .get(companyId, issueId, key) as { id: string } | undefined;
    if (!doc) return [];

    const rows = db()
      .prepare(
        "SELECT * FROM document_revisions WHERE document_id = ? ORDER BY created_at DESC",
      )
      .all(doc.id) as Record<string, any>[];
    return toCamelArray(rows);
  },

  /** Restore a document revision. */
  restoreRevision(companyId: string, issueId: string, key: string, revisionId: string) {
    this.ensureIssueCompany(companyId, issueId);

    const doc = db()
      .prepare("SELECT id FROM documents WHERE company_id = ? AND issue_id = ? AND key = ?")
      .get(companyId, issueId, key) as { id: string } | undefined;
    if (!doc) throw new Error("Document not found");

    const revision = db()
      .prepare("SELECT body FROM document_revisions WHERE id = ? AND document_id = ?")
      .get(revisionId, doc.id) as { body: string } | undefined;
    if (!revision) throw new Error("Revision not found");

    const now = nowEpoch();

    // Update document with revision body
    db()
      .prepare("UPDATE documents SET body = ?, updated_at = ? WHERE id = ?")
      .run(revision.body, now, doc.id);

    // Create a new revision recording the restore
    const newRevId = randomUUID();
    db()
      .prepare(
        "INSERT INTO document_revisions (id, document_id, body, change_summary, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(newRevId, doc.id, revision.body, `Restored from revision ${revisionId}`, now);

    return this.getByKey(companyId, issueId, key);
  },
};
