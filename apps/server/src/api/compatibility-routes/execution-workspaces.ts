/**
 * Execution workspace and workspace runtime routes.
 */

import { Hono } from "hono";
import { getSqlite } from "../../domain/db/client.js";
import { executionWorkspaceService } from "../../domain/services/execution-workspace-service.js";
import {
  toJson,
  enrichRow,
  httpError,
  paginate,
  requireCompanyAccess,
} from "../helpers.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";

function asWorkspace(row: Record<string, any>) {
  const json = toJson(enrichRow(row, "executionWorkspace"));
  if (!json.projectId && json.projectWorkspaceId) {
    const projectWorkspace = getSqlite()
      .prepare("SELECT project_id FROM project_workspaces WHERE id = ?")
      .get(json.projectWorkspaceId) as { project_id?: string } | undefined;
    if (projectWorkspace?.project_id) {
      json.projectId = projectWorkspace.project_id;
    }
  }
  return json;
}

function asRuntimeService(row: Record<string, any>) {
  const json = toJson(enrichRow(row, "runtimeService"));
  if (!json.serviceName && json.name) json.serviceName = json.name;
  if (!json.scopeType) {
    json.scopeType = json.executionWorkspaceId
      ? "execution_workspace"
      : json.projectWorkspaceId
        ? "project_workspace"
        : "run";
  }
  if (json.scopeId == null) {
    json.scopeId = json.executionWorkspaceId ?? json.projectWorkspaceId ?? json.runId ?? null;
  }
  if (!json.lifecycle) json.lifecycle = "ephemeral";
  if (!json.provider) json.provider = "local_process";
  return json;
}

function asWorkspaceOperation(row: Record<string, any>) {
  const json = toJson(enrichRow(row, "workspaceOperation"));
  if (!json.executionWorkspaceId && json.workspaceId) {
    json.executionWorkspaceId = json.workspaceId;
  }
  if (!json.phase && json.operation) {
    json.phase = json.operation;
  }
  if (!json.updatedAt && json.createdAt) {
    json.updatedAt = json.createdAt;
  }
  return json;
}

export function executionWorkspaceRoutes() {
  const app = new Hono<AppEnv>();

  app.get(
    "/companies/:companyId/execution-workspaces",
    companyScopeMiddleware(),
    (c) => {
      const companyId = c.req.param("companyId") as string;
      const { limit, offset } = paginate(c);
      const rows = executionWorkspaceService.list(companyId, {
        projectId: c.req.query("projectId"),
        projectWorkspaceId: c.req.query("projectWorkspaceId"),
        issueId: c.req.query("issueId"),
        status: c.req.query("status"),
        reuseEligible: c.req.query("reuseEligible") === "true",
        limit,
        offset,
      });
      return c.json(rows.map(asWorkspace));
    },
  );

  app.get("/execution-workspaces/:id", (c) => {
    const id = c.req.param("id") as string;
    const detail = executionWorkspaceService.getDetail(id) as any;
    if (!detail) {
      return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    }
    const accessError = requireCompanyAccess(c, detail.company_id);
    if (accessError) return accessError;

    const workspace = asWorkspace(detail);
    workspace.runtimeServices = (detail.runtimeServices ?? []).map(asRuntimeService);
    workspace.services = workspace.runtimeServices;
    workspace.operations = (detail.operations ?? []).map(asWorkspaceOperation);
    workspace.issues = (detail.issues ?? []).map((issue: Record<string, any>) => toJson(issue));
    return c.json(workspace);
  });

  app.patch("/execution-workspaces/:id", async (c) => {
    const id = c.req.param("id") as string;
    const existing = executionWorkspaceService.get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;

    const body = await c.req.json().catch(() => ({}));
    try {
      const updated = executionWorkspaceService.update(id, body);
      if (!updated) {
        return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
      }
      return c.json(asWorkspace(updated));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to update execution workspace";
      const code = (error as any)?.code === "WORKSPACE_CLOSE_BLOCKED" ? "WORKSPACE_CLOSE_BLOCKED" : "VALIDATION";
      const status = code === "WORKSPACE_CLOSE_BLOCKED" ? 409 : 400;
      const payload: Record<string, unknown> = { error: { code, message } };
      if ((error as any)?.details) payload.details = (error as any).details;
      return c.json(payload, status as any);
    }
  });

  app.post("/execution-workspaces/:id/close", (c) => {
    const id = c.req.param("id") as string;
    const existing = executionWorkspaceService.get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;

    try {
      const result = executionWorkspaceService.close(id, {
        force: c.req.query("force") === "true",
      });
      return c.json({
        workspace: result.workspace ? asWorkspace(result.workspace) : null,
        readiness: result.readiness,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to close workspace";
      if ((error as any)?.code === "WORKSPACE_CLOSE_BLOCKED") {
        return c.json(
          { error: { code: "WORKSPACE_CLOSE_BLOCKED", message }, details: (error as any)?.details ?? null },
          409,
        );
      }
      return httpError(c, 400, "VALIDATION", message);
    }
  });

  app.get("/execution-workspaces/:id/close-readiness", (c) => {
    const id = c.req.param("id") as string;
    const existing = executionWorkspaceService.get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;
    try {
      const readiness = executionWorkspaceService.getCloseReadiness(id);
      return c.json({
        ...readiness,
        runtimeServices: readiness.runtimeServices.map(asRuntimeService),
      });
    } catch (error) {
      return httpError(
        c,
        400,
        "VALIDATION",
        error instanceof Error ? error.message : "Unable to inspect close readiness",
      );
    }
  });

  app.get("/execution-workspaces/:id/workspace-operations", (c) => {
    const id = c.req.param("id") as string;
    const existing = executionWorkspaceService.get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;
    return c.json(executionWorkspaceService.listWorkspaceOperations(id).map(asWorkspaceOperation));
  });

  app.post("/execution-workspaces/:id/runtime-services/:action", (c) => {
    const id = c.req.param("id") as string;
    const action = c.req.param("action") as "start" | "stop" | "restart";
    if (action !== "start" && action !== "stop" && action !== "restart") {
      return httpError(c, 400, "VALIDATION", "Action must be start, stop, or restart");
    }
    const existing = executionWorkspaceService.get(id);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Execution workspace not found");
    }
    const accessError = requireCompanyAccess(c, existing.company_id);
    if (accessError) return accessError;

    try {
      const result = executionWorkspaceService.controlExecutionWorkspaceRuntimeServices(id, action);
      return c.json({
        workspace: result.workspace ? asWorkspace(result.workspace) : null,
        operation: asWorkspaceOperation(result.operation),
      });
    } catch (error) {
      return httpError(
        c,
        400,
        "VALIDATION",
        error instanceof Error ? error.message : "Unable to control runtime services",
      );
    }
  });

  // Top-level alias used by copied UI.
  app.post("/projects/:id/workspaces/:workspaceId/runtime-services/:action", (c) => {
    const action = c.req.param("action") as "start" | "stop" | "restart";
    if (action !== "start" && action !== "stop" && action !== "restart") {
      return httpError(c, 400, "VALIDATION", "Action must be start, stop, or restart");
    }
    const workspaceId = c.req.param("workspaceId") as string;
    const workspace = getSqlite()
      .prepare("SELECT * FROM project_workspaces WHERE id = ?")
      .get(workspaceId) as Record<string, any> | undefined;
    if (!workspace) {
      return httpError(c, 404, "NOT_FOUND", "Workspace not found");
    }
    const accessError = requireCompanyAccess(c, workspace.company_id);
    if (accessError) return accessError;

    try {
      const result = executionWorkspaceService.controlProjectWorkspaceRuntimeServices(workspaceId, action);
      const responseWorkspace = toJson(enrichRow(result.workspace, "projectWorkspace"));
      responseWorkspace.runtimeServices = (result.workspace.runtimeServices ?? []).map(asRuntimeService);
      return c.json({
        workspace: responseWorkspace,
        operation: asWorkspaceOperation(result.operation),
      });
    } catch (error) {
      return httpError(
        c,
        400,
        "VALIDATION",
        error instanceof Error ? error.message : "Unable to control runtime services",
      );
    }
  });

  return app;
}
