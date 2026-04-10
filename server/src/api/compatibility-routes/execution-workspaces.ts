/**
 * Execution workspace routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { toJson, enrichRow, httpError, paginate, nowEpoch } from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

export function executionWorkspaceRoutes() {
  const app = new Hono<AppEnv>();

  // GET /companies/:companyId/execution-workspaces — list
  app.get(
    "/companies/:companyId/execution-workspaces",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId");
      const db = getSqlite();
      const { limit, offset } = paginate(c);
      const status = c.req.query("status");
      const projectId = c.req.query("projectId");

      let query = "SELECT * FROM execution_workspaces WHERE company_id = ?";
      const params: any[] = [companyId];

      if (status) {
        query += " AND status = ?";
        params.push(status);
      }
      if (projectId) {
        query += " AND project_id = ?";
        params.push(projectId);
      }

      query += " ORDER BY last_used_at DESC LIMIT ? OFFSET ?";
      params.push(limit, offset);

      const rows = db.prepare(query).all(...params);
      return c.json({ data: rows.map((r) => toJson(enrichRow(r))) });
    }
  );

  // GET /execution-workspaces/:id — get detail
  app.get("/execution-workspaces/:id", (c) => {
    const id = c.req.param("id");
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM execution_workspaces WHERE id = ?")
      .get(id) as any;
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    }

    // Include related operations
    const operations = db
      .prepare(
        "SELECT * FROM workspace_operations WHERE execution_workspace_id = ? ORDER BY created_at DESC LIMIT 20"
      )
      .all(id);

    // Include linked issues
    const issues = db
      .prepare(
        "SELECT id, title, status, identifier FROM issues WHERE execution_workspace_id = ? ORDER BY created_at DESC"
      )
      .all(id);

    // Include runtime services
    const services = db
      .prepare(
        "SELECT * FROM runtime_services WHERE execution_workspace_id = ? ORDER BY created_at DESC"
      )
      .all(id);

    const result = toJson(enrichRow(row));
    result.operations = operations.map((r) => toJson(enrichRow(r)));
    result.issues = issues.map((r) => toJson(r));
    result.services = services.map((r) => toJson(enrichRow(r)));

    return c.json({ data: result });
  });

  // POST /execution-workspaces/:id/close — close workspace
  app.post("/execution-workspaces/:id/close", (c) => {
    const id = c.req.param("id");
    const db = getSqlite();

    const existing = db
      .prepare("SELECT * FROM execution_workspaces WHERE id = ?")
      .get(id) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    }

    if (existing.status === "archived") {
      return httpError(c, 400, "INVALID_STATE", "Workspace is already closed");
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE execution_workspaces SET status = 'archived', closed_at = ?, updated_at = ? WHERE id = ?"
    ).run(now, now, id);

    const row = db.prepare("SELECT * FROM execution_workspaces WHERE id = ?").get(id);
    return c.json({ data: toJson(enrichRow(row)) });
  });

  return app;
}
