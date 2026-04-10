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
import type { Actor } from "../middleware/auth.js";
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
  in_progress: ["in_review", "todo", "backlog", "cancelled"],
  in_review: ["in_progress", "done", "cancelled"],
  done: ["backlog", "todo"],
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
    const assignee = c.req.query("assignee");
    const projectId = c.req.query("project");
    const parentId = c.req.query("parent");
    const label = c.req.query("label");
    const search = c.req.query("search");

    let query = "SELECT i.* FROM issues i WHERE i.company_id = ?";
    const params: any[] = [companyId];

    if (status) {
      query += " AND i.status = ?";
      params.push(status);
    }
    if (assignee) {
      query += " AND i.agent_assignee_id = ?";
      params.push(assignee);
    }
    if (projectId) {
      query += " AND i.project_id = ?";
      params.push(projectId);
    }
    if (parentId) {
      query += " AND i.parent_id = ?";
      params.push(parentId);
    }
    if (search) {
      query += " AND (i.title LIKE ? OR i.identifier LIKE ?)";
      const term = `%${search}%`;
      params.push(term, term);
    }
    if (label) {
      query +=
        " AND i.id IN (SELECT il.issue_id FROM issue_labels il JOIN labels l ON il.label_id = l.id WHERE l.name = ? AND l.company_id = ?)";
      params.push(label, companyId);
    }

    query += " ORDER BY i.created_at DESC LIMIT ? OFFSET ?";
    params.push(limit, offset);

    const rows = db.prepare(query).all(...params);
    return c.json(rows.map((r) => toJson(enrichRow(r, "issue"))));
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

    // Validate assignee exists if specified
    if (body.agentAssigneeId) {
      const agent = db
        .prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?")
        .get(body.agentAssigneeId, companyId);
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
        `INSERT INTO issues (id, company_id, project_id, project_workspace_id, goal_id, parent_id, ancestors, title, description, status, priority, agent_assignee_id, human_assignee_id, creator_type, creator_id, issue_number, identifier, origin_kind, origin_id, request_depth, billing_code, execution_policy, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        body.agentAssigneeId ?? null,
        body.humanAssigneeId ?? null,
        actor.type,
        actor.id,
        issueNumber,
        identifier,
        body.originKind ?? "manual",
        body.originId ?? null,
        body.requestDepth ?? 0,
        body.billingCode ?? null,
        executionPolicy ? JSON.stringify(executionPolicy) : null,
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
    return c.json(toJson(enrichRow(row, "issue")), 201);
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
          400,
          "INVALID_TRANSITION",
          `Cannot transition from '${existing.status}' to '${body.status}'`
        );
      }
    }

    // Validate new assignee if changing
    if (body.agentAssigneeId && body.agentAssigneeId !== existing.agent_assignee_id) {
      const agent = db
        .prepare(
          "SELECT id, status FROM agents WHERE id = ? AND company_id = ?"
        )
        .get(body.agentAssigneeId, companyId) as any;
      if (!agent) {
        return httpError(c, 400, "VALIDATION", "Assignee agent not found");
      }
      if (agent.status === "terminated") {
        return httpError(c, 400, "VALIDATION", "Cannot assign to a terminated agent");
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
      executionWorkspacePreference: "execution_workspace_preference",
    };

    const sets: string[] = [];
    const vals: any[] = [];
    for (const [camel, snake] of Object.entries(allowedFields)) {
      if (camel in body) {
        sets.push(`${snake} = ?`);
        if (camel === "executionPolicy") {
          vals.push(normalizedExecutionPolicy ? JSON.stringify(normalizedExecutionPolicy) : null);
        } else if (camel === "executionState" && body[camel] && typeof body[camel] === "object") {
          vals.push(JSON.stringify(body[camel]));
        } else {
          vals.push(body[camel]);
        }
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
    publishIssueActivity(companyId, actor, "issue.updated", row, buildIssueUpdateDetails(existing, row, body));
    return c.json(toJson(enrichRow(row, "issue")));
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
    const body = await c.req.json().catch(() => ({}));
    const db = getSqlite();
    const actor = c.get("actor") as Actor;

    const checkout = db.transaction(() => {
      const issue = db
        .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
        .get(id, companyId) as any;
      if (!issue) {
        return { error: "NOT_FOUND", message: "Issue not found" };
      }

      // Check if already checked out
      if (issue.checkout_run_id) {
        return {
          error: "ALREADY_CHECKED_OUT",
          message: `Issue is already checked out by run ${issue.checkout_run_id}`,
        };
      }

      // Must be in a workable status
      if (!["todo", "in_progress"].includes(issue.status)) {
        return {
          error: "INVALID_STATE",
          message: `Cannot checkout issue in '${issue.status}' status`,
        };
      }

      const now = nowEpoch();
      const runId = body.runId ?? randomUUID();

      db.prepare(
        `UPDATE issues SET checkout_run_id = ?, execution_run_id = ?, execution_agent_key = ?, execution_lock_at = ?, status = 'in_progress', started_at = COALESCE(started_at, ?), updated_at = ? WHERE id = ?`
      ).run(
        runId,
        runId,
        body.agentKey ?? actor.agentId ?? null,
        now,
        now,
        now,
        id
      );

      return { success: true, runId };
    });

    const result = checkout();
    if ("error" in result) {
      const status = result.error === "NOT_FOUND" ? 404 : 409;
      return httpError(c, status, result.error as string, result.message as string);
    }

    const row = db.prepare("SELECT * FROM issues WHERE id = ?").get(id) as any;
    publishIssueActivity(companyId, actor, "issue.updated", row, {
      status: row.status,
      checkoutRunId: result.runId,
      executionRunId: result.runId,
      source: "checkout",
    });
    return c.json(toJson(enrichRow(row, "issue")));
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
      return httpError(c, 400, "NOT_CHECKED_OUT", "Issue is not checked out");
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
    return c.json(toJson(enrichRow(row, "issue")));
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
  if ("agentAssigneeId" in body) details.assigneeAgentId = updated.agent_assignee_id ?? null;
  if ("humanAssigneeId" in body) details.assigneeUserId = updated.human_assignee_id ?? null;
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
      workflow: "paperclip.unified",
      runId,
      input: {
        route: "issue.executionPolicy",
        trigger: {
          kind: "manual",
          source: "issue",
          detail: "execution-policy",
        },
        payload: {
          companyId,
          issueId,
          actorType: workflowActor.actorType,
          actorId: workflowActor.actorId,
          actorAgentId: workflowActor.agentId,
          actorUserId: workflowActor.userId,
        },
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
