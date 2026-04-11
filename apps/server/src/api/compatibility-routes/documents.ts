/**
 * Document CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, httpError, paginate, nowEpoch } from "../helpers.js";
import type { Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function documentRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list documents for issue
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const db = getSqlite();

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const rows = db
      .prepare(
        "SELECT * FROM documents WHERE issue_id = ? AND company_id = ? ORDER BY updated_at DESC"
      )
      .all(issueId, companyId);

    return c.json(rows.map((r) => toJson(r)));
  });

  // POST / — create/update document by key (upsert)
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    if (!body.key) {
      return httpError(c, 400, "VALIDATION", "key is required");
    }

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const now = nowEpoch();

    // Check if document already exists for this key
    const existing = db
      .prepare("SELECT * FROM documents WHERE issue_id = ? AND key = ?")
      .get(issueId, body.key) as any;

    if (existing) {
      // Save revision of old content
      db.prepare(
        `INSERT INTO document_revisions (id, document_id, body, changed_by, change_summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        randomUUID(),
        existing.id,
        existing.body,
        actor.id,
        body.changeSummary ?? null,
        now
      );

      // Update the document
      db.prepare(
        "UPDATE documents SET body = ?, updated_at = ? WHERE id = ?"
      ).run(body.body ?? "", now, existing.id);

      const row = db.prepare("SELECT * FROM documents WHERE id = ?").get(existing.id);
      return c.json(toJson(row));
    }

    // Create new document
    const id = randomUUID();
    db.prepare(
      `INSERT INTO documents (id, company_id, issue_id, key, body, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, companyId, issueId, body.key, body.body ?? "", now, now);

    const row = db.prepare("SELECT * FROM documents WHERE id = ?").get(id);
    return c.json(toJson(row), 201);
  });

  // GET /:key — get document by key
  app.get("/:key", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const key = c.req.param("key") as string;
    const db = getSqlite();

    const row = db
      .prepare(
        "SELECT * FROM documents WHERE issue_id = ? AND key = ? AND company_id = ?"
      )
      .get(issueId, key, companyId);
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Document not found");
    }

    return c.json(toJson(row));
  });

  // GET /:key/revisions — list revisions
  app.get("/:key/revisions", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const key = c.req.param("key") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const doc = db
      .prepare(
        "SELECT id FROM documents WHERE issue_id = ? AND key = ? AND company_id = ?"
      )
      .get(issueId, key, companyId) as { id: string } | undefined;
    if (!doc) {
      return httpError(c, 404, "NOT_FOUND", "Document not found");
    }

    const rows = db
      .prepare(
        "SELECT * FROM document_revisions WHERE document_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?"
      )
      .all(doc.id, limit, offset);

    return c.json(rows.map((r) => toJson(r)));
  });

  // POST /:key/restore/:revisionId — restore to revision
  app.post("/:key/restore/:revisionId", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("issueId") as string;
    const key = c.req.param("key") as string;
    const revisionId = c.req.param("revisionId") as string;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const doc = db
      .prepare(
        "SELECT * FROM documents WHERE issue_id = ? AND key = ? AND company_id = ?"
      )
      .get(issueId, key, companyId) as any;
    if (!doc) {
      return httpError(c, 404, "NOT_FOUND", "Document not found");
    }

    const revision = db
      .prepare("SELECT * FROM document_revisions WHERE id = ? AND document_id = ?")
      .get(revisionId, doc.id) as any;
    if (!revision) {
      return httpError(c, 404, "NOT_FOUND", "Revision not found");
    }

    const now = nowEpoch();

    // Save current content as a revision before restoring
    db.prepare(
      `INSERT INTO document_revisions (id, document_id, body, changed_by, change_summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      randomUUID(),
      doc.id,
      doc.body,
      actor.id,
      `Restored to revision ${revisionId}`,
      now
    );

    // Restore the revision body
    db.prepare("UPDATE documents SET body = ?, updated_at = ? WHERE id = ?").run(
      revision.body,
      now,
      doc.id
    );

    const row = db.prepare("SELECT * FROM documents WHERE id = ?").get(doc.id);
    return c.json(toJson(row));
  });

  return app;
}
