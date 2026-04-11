/**
 * Issue CRUD routes.
 */

import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { getSqlite } from "../../domain/db/client.js";
import { issueService } from "../../domain/services/issue-service.js";
import {
  toJson,
  enrichRow,
  httpError,
  paginate,
  nowEpoch,
  parseJsonField,
} from "../helpers.js";
import { workflowAuthFromActor, type Actor } from "../middleware/auth.js";
import { companyScopeMiddleware } from "../middleware/company-scope.js";
import type { AppEnv } from "../types.js";
import { publishActivityLogged } from "../../events/live-events.js";
import { resolveConfig } from "../../config.js";
import {
  INTERNAL_GATEWAY_TOKEN,
  gatewayPortForConfig,
  invokeWorkflowRun,
} from "../../workflows/gateway.js";

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  backlog: ["todo", "in_progress", "cancelled"],
  todo: ["backlog", "in_progress", "cancelled"],
  in_progress: ["in_review", "todo", "backlog", "blocked", "cancelled"],
  in_review: ["in_progress", "blocked", "done", "cancelled"],
  done: ["backlog", "todo"],
  blocked: ["backlog", "todo", "in_progress", "in_review", "cancelled"],
  cancelled: ["backlog", "todo"],
};

export function issueRoutes() {
  const app = new Hono<AppEnv>();

  app.use("/*", companyScopeMiddleware());

  // GET / — list issues with filters
  app.get("/", (c) => {
    const companyId = c.req.param("companyId") as string;
    const db = getSqlite();
    const { limit, offset } = paginate(c);

    const status = c.req.query("status");
    const assignee =
      c.req.query("assigneeAgentId") ??
      c.req.query("agentAssigneeId") ??
      c.req.query("assignee");
    const assigneeUserId =
      c.req.query("assigneeUserId") ??
      c.req.query("humanAssigneeId");
    const participantAgentId = c.req.query("participantAgentId");
    const projectId = c.req.query("projectId") ?? c.req.query("project");
    const parentId = c.req.query("parentId") ?? c.req.query("parent");
    const label = c.req.query("label");
    const labelId = c.req.query("labelId");
    const executionWorkspaceId = c.req.query("executionWorkspaceId");
    const originKind = c.req.query("originKind");
    const originId = c.req.query("originId");
    const touchedByUserId = c.req.query("touchedByUserId");
    const inboxArchivedByUserId = c.req.query("inboxArchivedByUserId");
    const unreadForUserId = c.req.query("unreadForUserId");
    const search = c.req.query("q") ?? c.req.query("search");

    let query = "SELECT i.* FROM issues i WHERE i.company_id = ?";
    const params: any[] = [companyId];

    const statuses = csvValues(status);
    if (statuses.length > 0) {
      query += ` AND i.status IN (${placeholders(statuses.length)})`;
      params.push(...statuses);
    }
    if (assignee) {
      query += " AND i.agent_assignee_id = ?";
      params.push(assignee);
    }
    if (assigneeUserId) {
      query += " AND i.human_assignee_id = ?";
      params.push(assigneeUserId);
    }
    if (participantAgentId) {
      query += " AND (i.agent_assignee_id = ? OR i.creator_id = ?)";
      params.push(participantAgentId, participantAgentId);
    }
    if (projectId) {
      query += " AND i.project_id = ?";
      params.push(projectId);
    }
    if (parentId) {
      query += " AND i.parent_id = ?";
      params.push(parentId);
    }
    if (executionWorkspaceId) {
      query += " AND i.execution_workspace_id = ?";
      params.push(executionWorkspaceId);
    }
    if (originKind) {
      query += " AND i.origin_kind = ?";
      params.push(originKind);
    }
    if (originId) {
      query += " AND i.origin_id = ?";
      params.push(originId);
    }
    if (search) {
      query += " AND (i.title LIKE ? OR i.identifier LIKE ? OR i.description LIKE ?)";
      const term = `%${search}%`;
      params.push(term, term, term);
    }
    if (labelId) {
      query += " AND i.id IN (SELECT il.issue_id FROM issue_labels il WHERE il.label_id = ?)";
      params.push(labelId);
    }
    if (label) {
      query +=
        " AND i.id IN (SELECT il.issue_id FROM issue_labels il JOIN labels l ON il.label_id = l.id WHERE l.name = ? AND l.company_id = ?)";
      params.push(label, companyId);
    }
    const touchedUserId = userFilterId(c.get("actor") as Actor | undefined, touchedByUserId);
    if (touchedUserId) {
      query +=
        " AND ((i.creator_type = 'board' AND i.creator_id = ?) OR EXISTS (SELECT 1 FROM comments cmt WHERE cmt.issue_id = i.id AND cmt.author_type = 'board' AND cmt.author_id = ?))";
      params.push(touchedUserId, touchedUserId);
    }
    const archivedUserId = userFilterId(c.get("actor") as Actor | undefined, inboxArchivedByUserId);
    if (archivedUserId) {
      query += " AND NOT EXISTS (SELECT 1 FROM inbox_archives ia WHERE ia.issue_id = i.id AND ia.user_id = ?)";
      params.push(archivedUserId);
    }
    const unreadUserId = userFilterId(c.get("actor") as Actor | undefined, unreadForUserId);
    if (unreadUserId) {
      query +=
        " AND NOT EXISTS (SELECT 1 FROM issue_read_states irs WHERE irs.issue_id = i.id AND irs.user_id = ? AND irs.read_at >= i.updated_at)";
      params.push(unreadUserId);
    }

    query += " ORDER BY i.created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params) as any[];
    return c.json(rows.map((r) => issueJsonWithLabels(db, r)));
  });

  // POST / — create issue
  app.post("/", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const body = await c.req.json();
    const db = getSqlite();

    if (!body.title) {
      return httpError(c, 400, "VALIDATION", "title is required");
    }

    // Validate project exists if specified
    if (body.projectId) {
      const project = db
        .prepare("SELECT id FROM projects WHERE id = ? AND company_id = ?")
        .get(body.projectId, companyId);
      if (!project) {
        return httpError(c, 400, "VALIDATION", "Project not found");
      }
    }

    // Validate parent exists if specified
    if (body.parentId) {
      const parent = db
        .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
        .get(body.parentId, companyId);
      if (!parent) {
        return httpError(c, 400, "VALIDATION", "Parent issue not found");
      }
    }

    // Workspace inheritance: a child or explicitly inherited issue can adopt
    // workspace assignment and preference from another issue when omitted.
    const inheritExecutionWorkspaceFromIssueId =
      body.inheritExecutionWorkspaceFromIssueId ?? body.parentId ?? null;
    if (inheritExecutionWorkspaceFromIssueId) {
      const inherited = db
        .prepare(
          `SELECT
            project_id,
            project_workspace_id,
            execution_workspace_id,
            execution_workspace_preference
           FROM issues
           WHERE id = ? AND company_id = ?`,
        )
        .get(inheritExecutionWorkspaceFromIssueId, companyId) as
        | {
            project_id: string | null;
            project_workspace_id: string | null;
            execution_workspace_id: string | null;
            execution_workspace_preference: string | null;
          }
        | undefined;
      if (inherited) {
        if (body.projectId == null && inherited.project_id != null) {
          body.projectId = inherited.project_id;
        }
        if (body.projectWorkspaceId == null && inherited.project_workspace_id != null) {
          body.projectWorkspaceId = inherited.project_workspace_id;
        }
        if (body.executionWorkspaceId == null && inherited.execution_workspace_id != null) {
          body.executionWorkspaceId = inherited.execution_workspace_id;
        }
        if (
          body.executionWorkspacePreference == null &&
          inherited.execution_workspace_preference != null
        ) {
          body.executionWorkspacePreference = inherited.execution_workspace_preference;
        }
      }
    }

    const agentAssigneeId = body.agentAssigneeId ?? body.assigneeAgentId ?? null;
    const humanAssigneeId = body.humanAssigneeId ?? body.assigneeUserId ?? null;
    const assigneeRuntimeOverrides =
      body.assigneeRuntimeOverrides ?? body.assigneeAdapterOverrides ?? {};

    // Validate assignee exists if specified
    if (agentAssigneeId) {
      const agent = db
        .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
        .get(agentAssigneeId, companyId);
      if (!agent) {
        return httpError(c, 400, "VALIDATION", "Assignee agent not found");
      }
    }

    let executionPolicy: ReturnType<typeof issueService.normalizeExecutionPolicy>;
    try {
      executionPolicy = issueService.normalizeExecutionPolicy(body.executionPolicy);
    } catch (error) {
      return httpError(c, 400, "VALIDATION", error instanceof Error ? error.message : "Invalid execution policy");
    }

    // Atomically increment issue counter and generate identifier
    const id = randomUUID();
    const now = nowEpoch();
    const actor = c.get("actor") as Actor;

    // Use a transaction for atomic counter increment
    const createIssue = db.transaction(() => {
      // Increment the counter
      db.prepare(
        "UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ?"
      ).run(now, companyId);

      // Get the new counter value
      const company = db
        .prepare("SELECT issue_prefix, issue_counter FROM companies WHERE id = ?")
        .get(companyId) as { issue_prefix: string; issue_counter: number };

      const issueNumber = company.issue_counter;
      const identifier = `${company.issue_prefix}-${issueNumber}`;

      // Build ancestors array
      let ancestors: string[] = [];
      if (body.parentId) {
        const parentRow = db
          .prepare("SELECT ancestors FROM issues WHERE id = ?")
          .get(body.parentId) as { ancestors: string } | undefined;
        if (parentRow) {
          ancestors = [...(parseJsonField(parentRow.ancestors) ?? []), body.parentId];
        }
      }

      db.prepare(
        `INSERT INTO issues (id, company_id, project_id, project_workspace_id, goal_id, parent_id, ancestors, title, description, status, priority, agent_assignee_id, human_assignee_id, creator_type, creator_id, issue_number, identifier, origin_kind, origin_id, origin_run_id, request_depth, billing_code, assignee_runtime_overrides, execution_policy, execution_state, execution_workspace_id, execution_workspace_preference, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        companyId,
        body.projectId ?? null,
        body.projectWorkspaceId ?? null,
        body.goalId ?? null,
        body.parentId ?? null,
        JSON.stringify(ancestors),
        body.title,
        body.description ?? null,
        body.status ?? "backlog",
        body.priority ?? "medium",
        agentAssigneeId,
        humanAssigneeId,
        actor.type,
        actor.id,
        issueNumber,
        identifier,
        body.originKind ?? "manual",
        body.originId ?? null,
        body.originRunId ?? null,
        body.requestDepth ?? 0,
        body.billingCode ?? null,
        JSON.stringify(assigneeRuntimeOverrides ?? {}),
        executionPolicy ? JSON.stringify(executionPolicy) : null,
        body.executionState ? JSON.stringify(body.executionState) : null,
        body.executionWorkspaceId ?? null,
        body.executionWorkspacePreference ?? null,
        now,
        now
      );

      return { issueNumber, identifier };
    });

    createIssue();

    // Log activity
    db.prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, created_at)
       VALUES (?, ?, ?, ?, 'created', 'issue', ?, ?)`
    ).run(randomUUID(), companyId, actor.type, actor.id, id, now);

    const row = db.prepare("SELECT * FROM issues WHERE id = ?").get(id) as any;
    publishIssueActivity(companyId, actor, "issue.created", row);
    return c.json(issueJsonWithLabels(db, row), 201);
  });

  // GET /:id/execution-policy — fetch policy and current execution state
  app.get("/:id/execution-policy", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const policy = issueService.getExecutionPolicy(companyId, id);
    if (!policy) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    return c.json(policy);
  });

  // PATCH /:id/execution-policy — replace or clear execution policy
  app.patch("/:id/execution-policy", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const actor = c.get("actor") as Actor;

    try {
      const updated = issueService.updateExecutionPolicy(
        companyId,
        id,
        Object.prototype.hasOwnProperty.call(body, "executionPolicy") ? body.executionPolicy : body,
        executionActorFromRequest(actor, body),
      );
      if (!updated) {
        return httpError(c, 404, "NOT_FOUND", "Issue not found");
      }
      publishIssueActivity(companyId, actor, "issue.updated", updated, {
        executionPolicyChanged: true,
      });
      return c.json({
          issueId: id,
          executionPolicy: updated.executionPolicy ?? null,
          executionState: updated.executionState ?? null,
        });
    } catch (error) {
      return httpError(c, 400, "VALIDATION", error instanceof Error ? error.message : "Invalid execution policy");
    }
  });

  // POST /:id/execution-decisions — approve or request changes for the active stage
  app.post("/:id/execution-decisions", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({}));
    const actor = c.get("actor") as Actor;
    const outcome = normalizeExecutionDecisionOutcome(body);
    if (!outcome) {
      return httpError(c, 400, "VALIDATION", "decision must be approved or changes_requested");
    }
    const note = typeof body.note === "string"
      ? body.note
      : typeof body.body === "string"
        ? body.body
        : typeof body.comment === "string"
          ? body.comment
          : "";

    const issue = issueService.getById(companyId, id);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const state = issueService.parseExecutionState(issue.executionState);
    const workflowRunId = state?.workflowRunId ?? null;
    const previousDecisionId = state?.lastDecisionId ?? null;
    let usedWorkflow = false;

    if (workflowRunId && state?.status === "pending") {
      try {
        if (state.currentStageType === "approval" && state.approvalNodeId) {
          await gatewayRpc("approvals.decide", {
            runId: workflowRunId,
            nodeId: state.approvalNodeId,
            iteration: state.approvalIteration ?? 0,
            approved: outcome === "approved",
            note,
          });
        } else {
          await gatewayRpc("signals.send", {
            runId: workflowRunId,
            signalName: `policy.review-decision-${state.currentStageId}`,
            correlationId: `${id}:${state.currentStageId}`,
            data: {
              outcome,
              note,
              actorType: body.actorType ?? actor.type,
              actorId: body.actorId ?? actor.id ?? null,
              actorAgentId: body.actorAgentId ?? actor.agentId ?? null,
              actorUserId: body.actorUserId ?? null,
            },
          });
        }
        usedWorkflow = true;
      } catch {
        usedWorkflow = false;
      }
    }

    let updated = issueService.getById(companyId, id);
    const updatedState = issueService.parseExecutionState(updated?.executionState);
    const decisionApplied =
      updatedState?.lastDecisionOutcome === outcome &&
      updatedState?.lastDecisionId &&
      updatedState.lastDecisionId !== previousDecisionId;

    if (!usedWorkflow || !decisionApplied) {
      try {
        const result = issueService.recordExecutionDecision(companyId, id, {
          outcome,
          note,
          actor: executionActorFromRequest(actor, body),
          allowBoardOverride: actor.type === "board" && body.actorAgentId == null && body.actorUserId == null,
        });
        updated = result?.issue ?? issueService.getById(companyId, id);
      } catch (error) {
        return httpError(c, 400, "VALIDATION", error instanceof Error ? error.message : "Invalid execution decision");
      }
    }

    publishIssueActivity(companyId, actor, "issue.updated", updated, {
      executionDecision: outcome,
    });
    return c.json(updated);
  });

  // GET /:id — get issue detail with comments, documents, work products, labels
  app.get("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const row = db
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!row) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    const comments = db
      .prepare("SELECT * FROM comments WHERE issue_id = ? ORDER BY created_at ASC")
      .all(id);

    const documents = db
      .prepare("SELECT * FROM documents WHERE issue_id = ? ORDER BY updated_at DESC")
      .all(id);

    const workProducts = db
      .prepare("SELECT * FROM work_products WHERE issue_id = ? ORDER BY created_at DESC")
      .all(id);

    const labels = db
      .prepare(
        `SELECT l.* FROM labels l JOIN issue_labels il ON il.label_id = l.id WHERE il.issue_id = ?`
      )
      .all(id);

    const attachments = db
      .prepare("SELECT * FROM attachments WHERE issue_id = ? ORDER BY created_at DESC")
      .all(id);

    const result = toJson(enrichRow(row, "issue"));
    result.comments = comments.map((r) => toJson(enrichRow(r, "comment")));
    result.documents = documents.map((r) => toJson(enrichRow(r, "document")));
    result.workProducts = workProducts.map((r) => toJson(enrichRow(r, "workProduct")));
    result.labels = labels.map((r) => toJson(r));
    result.labelIds = result.labels.map((label: any) => label.id);
    result.attachments = attachments.map((r) => toJson(r));

    return c.json(result);
  });

  // PATCH /:id — update issue
  app.patch("/:id", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const existing = db
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    let normalizedExecutionPolicy: ReturnType<typeof issueService.normalizeExecutionPolicy> | undefined;
    if (Object.prototype.hasOwnProperty.call(body, "executionPolicy")) {
      try {
        normalizedExecutionPolicy = issueService.normalizeExecutionPolicy(body.executionPolicy);
      } catch (error) {
        return httpError(c, 400, "VALIDATION", error instanceof Error ? error.message : "Invalid execution policy");
      }
    }

    const policyForTransition =
      normalizedExecutionPolicy !== undefined
        ? normalizedExecutionPolicy
        : issueService.parseExecutionPolicy(existing.execution_policy);
    const existingExecutionState = issueService.parseExecutionState(existing.execution_state);
    const note = typeof body.note === "string"
      ? body.note
      : typeof body.body === "string"
        ? body.body
        : typeof body.comment === "string"
          ? body.comment
          : "";

    if (existingExecutionState?.status === "pending" && body.status && body.status !== "in_review") {
      const outcome = body.status === "done" ? "approved" : "changes_requested";
      try {
        const result = issueService.recordExecutionDecision(companyId, id, {
          outcome,
          note,
          actor: executionActorFromRequest(actor, body),
          allowBoardOverride: actor.type === "board" && body.actorAgentId == null && body.actorUserId == null,
        });
        const updated = result?.issue ?? issueService.getById(companyId, id);
        publishIssueActivity(companyId, actor, "issue.updated", updated, {
          executionDecision: outcome,
          source: "issue.patch",
        });
        return c.json(updated);
      } catch (error) {
        return httpError(c, 400, "VALIDATION", error instanceof Error ? error.message : "Invalid execution decision");
      }
    }

    if (body.status === "done" && policyForTransition && existingExecutionState?.status !== "completed") {
      if (normalizedExecutionPolicy !== undefined) {
        issueService.updateExecutionPolicy(companyId, id, normalizedExecutionPolicy, executionActorFromRequest(actor, body));
      }

      try {
        const updated = await startIssueExecutionWorkflow(companyId, id, actor, body);
        publishIssueActivity(companyId, actor, "issue.updated", updated, {
          executionPolicyStarted: true,
          source: "issue.patch",
        });
        return c.json(updated);
      } catch (error) {
        return httpError(c, 502, "GATEWAY_ERROR", error instanceof Error ? error.message : "Failed to start execution policy workflow");
      }
    }

    // Enforce status transitions
    if (body.status && body.status !== existing.status) {
      const allowed = ALLOWED_TRANSITIONS[existing.status];
      if (!allowed || !allowed.includes(body.status)) {
        return httpError(
          c,
          422,
          "UNPROCESSABLE",
          `Cannot transition from '${existing.status}' to '${body.status}'`
        );
      }
    }

    // Validate new assignee if changing
    const patch = { ...body };
    if ("assigneeAgentId" in body && !("agentAssigneeId" in patch)) {
      patch.agentAssigneeId = body.assigneeAgentId;
    }
    if ("assigneeUserId" in body && !("humanAssigneeId" in patch)) {
      patch.humanAssigneeId = body.assigneeUserId;
    }
    if ("assigneeAdapterOverrides" in body && !("assigneeRuntimeOverrides" in patch)) {
      patch.assigneeRuntimeOverrides = body.assigneeAdapterOverrides;
    }

    if (patch.agentAssigneeId && patch.agentAssigneeId !== existing.agent_assignee_id) {
      const agent = db
        .prepare(
          "SELECT id, status FROM agents WHERE id = ? AND company_id = ?"
        )
        .get(patch.agentAssigneeId, companyId) as any;
      if (!agent) {
        return httpError(c, 400, "VALIDATION", "Assignee agent not found");
      }
      if (agent.status === "terminated") {
        return httpError(c, 422, "UNPROCESSABLE", "Cannot assign to a terminated agent");
      }
    }

    const allowedFields: Record<string, string> = {
      title: "title",
      description: "description",
      status: "status",
      priority: "priority",
      agentAssigneeId: "agent_assignee_id",
      humanAssigneeId: "human_assignee_id",
      projectId: "project_id",
      projectWorkspaceId: "project_workspace_id",
      goalId: "goal_id",
      parentId: "parent_id",
      billingCode: "billing_code",
      executionPolicy: "execution_policy",
      executionState: "execution_state",
      executionWorkspaceId: "execution_workspace_id",
      executionWorkspacePreference: "execution_workspace_preference",
    };
    const jsonFields: Record<string, string> = {
      assigneeRuntimeOverrides: "assignee_runtime_overrides",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in patch) {
        sets.push(`${snake} = ?`);
        if (camel === "executionPolicy") {
          vals.push(normalizedExecutionPolicy ? JSON.stringify(normalizedExecutionPolicy) : null);
        } else if (camel === "executionState" && patch[camel] && typeof patch[camel] === "object") {
          vals.push(JSON.stringify(patch[camel]));
        } else {
          vals.push(patch[camel]);
        }
      }
    }
    for (const [camel, snake] of Object.entries(jsonFields)) {
      if (camel in patch) {
        sets.push(`${snake} = ?`);
        vals.push(JSON.stringify(patch[camel] ?? {}));
      }
    }

    // Handle status-driven timestamps
    if (body.status === "in_progress" && existing.status !== "in_progress") {
      sets.push("started_at = ?");
      vals.push(nowEpoch());
    }
    if (body.status === "done" && existing.status !== "done") {
      sets.push("completed_at = ?");
      vals.push(nowEpoch());
    }
    if (body.status === "cancelled" && existing.status !== "cancelled") {
      sets.push("cancelled_at = ?");
      vals.push(nowEpoch());
    }

    if (sets.length === 0) {
      return httpError(c, 400, "VALIDATION", "No valid fields to update");
    }

    sets.push("updated_at = ?");
    vals.push(nowEpoch());
    vals.push(id);

    db.prepare(`UPDATE issues SET ${sets.join(", ")} WHERE id = ?`).run(...vals);

    // Log activity
    db.prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, 'updated', 'issue', ?, ?, ?)`
    ).run(
      randomUUID(),
      companyId,
      actor.type,
      actor.id,
      id,
      JSON.stringify({ fields: Object.keys(body) }),
      nowEpoch()
    );

    const row = db.prepare("SELECT * FROM issues WHERE id = ?").get(id) as any;
    publishIssueActivity(companyId, actor, "issue.updated", row, buildIssueUpdateDetails(existing, row, patch));
    return c.json(issueJsonWithLabels(db, row));
  });

  // DELETE /:id — delete issue
  app.delete("/:id", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    publishIssueActivity(companyId, c.get("actor") as Actor, "issue.deleted", { id }, {
      deleted: true,
    });
    db.prepare("DELETE FROM issues WHERE id = ?").run(id);
    return c.body(null, 204);
  });

  // POST /:id/checkout — atomic checkout
  app.post("/:id/checkout", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const body = await c.req.json().catch(() => ({})) as Record<string, any>;
    const db = getSqlite();
    const actor = c.get("actor") as Actor;
    const runId = typeof body.runId === "string" && body.runId.trim() ? body.runId.trim() : randomUUID();
    const resolvedAgent = resolveCheckoutAgent(c, db, companyId, actor, body);
    if ("response" in resolvedAgent) return resolvedAgent.response;

    const result = issueService.checkout(companyId, id, resolvedAgent.agent.id, runId, {
      expectedStatuses: parseExpectedStatuses(body),
      executionAgentKey: typeof body.agentKey === "string" ? body.agentKey : resolvedAgent.agent.url_key ?? resolvedAgent.agent.id,
      staleAfterSeconds: parsePositiveNumber(body.staleAfterSeconds ?? body.staleLockSeconds),
    });

    if (!result.success) {
      return checkoutError(c, result);
    }

    const row = db.prepare("SELECT * FROM issues WHERE id = ?").get(id) as any;
    publishIssueActivity(companyId, actor, "issue.updated", row, {
      status: row.status,
      checkoutRunId: runId,
      executionRunId: runId,
      source: "checkout",
      idempotent: "idempotent" in result ? result.idempotent === true : false,
    });
    return c.json(issueJsonWithLabels(db, row));
  });

  // POST /:id/release — release checkout
  app.post("/:id/release", (c) => {
    const companyId = c.req.param("companyId") as string;
    const id = c.req.param("id") as string;
    const db = getSqlite();

    const issue = db
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as any;
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }
    if (!issue.checkout_run_id) {
      return httpError(c, 422, "UNPROCESSABLE", "Issue is not checked out");
    }

    const now = nowEpoch();
    db.prepare(
      "UPDATE issues SET checkout_run_id = NULL, execution_run_id = NULL, execution_agent_key = NULL, execution_lock_at = NULL, updated_at = ? WHERE id = ?"
    ).run(now, id);

    const row = db.prepare("SELECT * FROM issues WHERE id = ?").get(id) as any;
    publishIssueActivity(companyId, c.get("actor") as Actor, "issue.updated", row, {
      source: "release",
      checkoutRunId: null,
      executionRunId: null,
    });
    return c.json(issueJsonWithLabels(db, row));
  });

  // POST /:id/labels — add label to issue
  app.post("/:id/labels", async (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("id") as string;
    const body = await c.req.json();
    const db = getSqlite();

    const issue = db
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) {
      return httpError(c, 404, "NOT_FOUND", "Issue not found");
    }

    if (!body.labelId) {
      return httpError(c, 400, "VALIDATION", "labelId is required");
    }

    const label = db
      .prepare("SELECT id FROM labels WHERE id = ? AND company_id = ?")
      .get(body.labelId, companyId);
    if (!label) {
      return httpError(c, 404, "NOT_FOUND", "Label not found");
    }

    // Check for duplicate
    const existing = db
      .prepare("SELECT id FROM issue_labels WHERE issue_id = ? AND label_id = ?")
      .get(issueId, body.labelId);
    if (existing) {
      return httpError(c, 409, "DUPLICATE", "Label already applied to this issue");
    }

    const id = randomUUID();
    db.prepare(
      "INSERT INTO issue_labels (id, issue_id, label_id) VALUES (?, ?, ?)"
    ).run(id, issueId, body.labelId);

    const row = db.prepare("SELECT * FROM issues WHERE id = ?").get(issueId) as any;
    publishIssueActivity(companyId, c.get("actor") as Actor, "issue.updated", row, {
      labelId: body.labelId,
      labelsChanged: true,
    });

    return c.json({ id, issueId, labelId: body.labelId }, 201);
  });

  // DELETE /:id/labels/:labelId — remove label from issue
  app.delete("/:id/labels/:labelId", (c) => {
    const companyId = c.req.param("companyId") as string;
    const issueId = c.req.param("id") as string;
    const labelId = c.req.param("labelId") as string;
    const db = getSqlite();

    const existing = db
      .prepare("SELECT id FROM issue_labels WHERE issue_id = ? AND label_id = ?")
      .get(issueId, labelId);
    if (!existing) {
      return httpError(c, 404, "NOT_FOUND", "Label not applied to this issue");
    }

    const row = db.prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?").get(issueId, companyId) as any;
    db.prepare("DELETE FROM issue_labels WHERE issue_id = ? AND label_id = ?").run(
      issueId,
      labelId
    );
    if (row) {
      publishIssueActivity(companyId, c.get("actor") as Actor, "issue.updated", row, {
        labelId,
        labelsChanged: true,
        removed: true,
      });
    }
    return c.body(null, 204);
  });

  return app;
}

function csvValues(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function userFilterId(actor: Actor | undefined, value: string | undefined): string | null {
  if (!value) return null;
  if (value === "me") return actor?.id ?? "__local_board__";
  return value;
}

function issueJsonWithLabels(db: ReturnType<typeof getSqlite>, row: any) {
  const issue = toJson(enrichRow(row, "issue"));
  const labels = db
    .prepare(
      "SELECT l.* FROM labels l JOIN issue_labels il ON il.label_id = l.id WHERE il.issue_id = ? ORDER BY l.name ASC",
    )
    .all(row.id)
    .map((label) => toJson(enrichRow(label, "label")));
  issue.labelIds = labels.map((label: any) => label.id);
  issue.labels = labels;
  return issue;
}

function issueEventDetails(issue: any, extra: Record<string, unknown> = {}) {
  return {
    identifier: issue?.identifier ?? null,
    issueIdentifier: issue?.identifier ?? null,
    title: issue?.title ?? null,
    issueTitle: issue?.title ?? null,
    status: issue?.status ?? null,
    priority: issue?.priority ?? null,
    assigneeAgentId: issue?.agent_assignee_id ?? null,
    assigneeUserId: issue?.human_assignee_id ?? null,
    projectId: issue?.project_id ?? null,
    goalId: issue?.goal_id ?? null,
    ...extra,
  };
}

function publishIssueActivity(
  companyId: string | undefined,
  actor: Actor | undefined,
  action: string,
  issue: any,
  details: Record<string, unknown> = {},
) {
  publishActivityLogged(companyId, {
    actorType: actor?.type ?? "system",
    actorId: actor?.id ?? null,
    action,
    entityType: "issue",
    entityId: issue?.id ?? null,
    details: issueEventDetails(issue, details),
  });
}

function buildIssueUpdateDetails(existing: any, updated: any, body: Record<string, unknown>) {
  const details: Record<string, unknown> = {
    fields: Object.keys(body),
  };

  if ("status" in body) {
    details.status = updated.status;
    if (
      (existing.status === "done" || existing.status === "cancelled") &&
      updated.status !== existing.status
    ) {
      details.reopened = true;
      details.reopenedFrom = existing.status;
    }
  }
  if ("priority" in body) details.priority = updated.priority;
  if ("title" in body) details.title = updated.title;
  if ("description" in body) details.description = updated.description;
  if ("agentAssigneeId" in body || "assigneeAgentId" in body) {
    details.assigneeAgentId = updated.agent_assignee_id ?? null;
  }
  if ("humanAssigneeId" in body || "assigneeUserId" in body) {
    details.assigneeUserId = updated.human_assignee_id ?? null;
  }
  if ("projectId" in body) details.projectId = updated.project_id ?? null;
  if ("goalId" in body) details.goalId = updated.goal_id ?? null;

  return details;
}

function executionActorFromRequest(actor: Actor | undefined, body: Record<string, any> = {}) {
  return {
    actorType: body.actorType ?? actor?.type ?? "system",
    actorId: body.actorId ?? actor?.id ?? null,
    agentId: body.actorAgentId ?? actor?.agentId ?? (actor?.type === "agent" ? actor.id : null),
    userId:
      body.actorUserId ??
      (actor?.type === "board" && actor.id && actor.id !== "__local_board__" && actor.id !== "__api_key__"
        ? actor.id
        : null),
    runId: body.runId ?? body.heartbeatRunId ?? null,
  };
}

function normalizeExecutionDecisionOutcome(body: Record<string, any>): "approved" | "changes_requested" | null {
  const raw = body.outcome ?? body.decision ?? body.status;
  if (raw === "approved" || raw === "approve" || raw === "done") return "approved";
  if (
    raw === "changes_requested" ||
    raw === "changesRequested" ||
    raw === "request_changes" ||
    raw === "rejected" ||
    raw === "denied" ||
    raw === "in_progress"
  ) {
    return "changes_requested";
  }
  if (typeof body.approved === "boolean") {
    return body.approved ? "approved" : "changes_requested";
  }
  return null;
}

function resolveCheckoutAgent(
  c: any,
  db: ReturnType<typeof getSqlite>,
  companyId: string,
  actor: Actor,
  body: Record<string, any>,
): { agent: { id: string; url_key?: string | null; status?: string | null } } | { response: Response } {
  const requested = firstString(
    body.agentId,
    body.agentAssigneeId,
    body.assigneeAgentId,
    body.agentKey,
  );
  let candidate = requested;

  if (actor.type === "agent") {
    if (requested && requested !== actor.agentId) {
      return { response: httpError(c, 403, "FORBIDDEN", "Agent cannot checkout for another agent") as unknown as Response };
    }
    candidate = actor.agentId ?? null;
  }

  if (!candidate) {
    return { response: httpError(c, 400, "VALIDATION", "agentId is required") as unknown as Response };
  }

  const agent = db
    .prepare("SELECT id, url_key, status FROM agents WHERE (id = ? OR url_key = ?) AND company_id = ?")
    .get(candidate, candidate, companyId) as { id: string; url_key?: string | null; status?: string | null } | undefined;
  if (!agent) {
    return { response: httpError(c, 404, "AGENT_NOT_FOUND", "Agent not found") as unknown as Response };
  }

  return { agent };
}

function checkoutError(c: any, result: Record<string, any>) {
  const code = typeof result.code === "string" ? result.code : "CHECKOUT_CONFLICT";
  const status = code === "NOT_FOUND" || code === "AGENT_NOT_FOUND"
    ? 404
    : code === "VALIDATION"
      ? 400
      : 409;
  return c.json(
    {
      error: {
        code,
        message: result.reason ?? "Checkout failed",
        details: {
          currentStatus: result.currentStatus ?? null,
          currentAgent: result.currentAgent ?? null,
          currentRun: result.currentRun ?? null,
          currentExecutionRun: result.currentExecutionRun ?? null,
        },
      },
    },
    status,
  );
}

function parseExpectedStatuses(body: Record<string, any>): string[] | undefined {
  const raw = body.expectedStatuses ?? body.expectedStatus;
  const values = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  const statuses = values.map((value) => String(value).trim()).filter(Boolean);
  return statuses.length ? statuses : undefined;
}

function parsePositiveNumber(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

async function startIssueExecutionWorkflow(
  companyId: string,
  issueId: string,
  actor: Actor,
  body: Record<string, any>,
) {
  const runId = randomUUID();
  const workflowActor = executionActorFromRequest(actor, body);

  try {
    await invokeWorkflowRun(resolveConfig(), {
      workflow: "issue.execution-policy",
      runId,
      auth: workflowAuthFromActor(actor),
      input: {
        companyId,
        issueId,
        actorType: workflowActor.actorType,
        actorId: workflowActor.actorId,
        actorAgentId: workflowActor.agentId,
        actorUserId: workflowActor.userId,
      },
    });
  } catch (error) {
    const direct = issueService.startExecutionPolicy(companyId, issueId, {
      workflowRunId: null,
      actor: workflowActor,
    });
    if (direct?.issue) return direct.issue;
    throw error;
  }

  const updated = issueService.getById(companyId, issueId);
  if (updated) return updated;
  throw new Error("Issue not found after starting execution policy workflow");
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
