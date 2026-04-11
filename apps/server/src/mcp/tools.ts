import { randomUUID } from "node:crypto";
import { defineTool } from "smithers-orchestrator";
import { z } from "zod";

import type { ServerConfig } from "../config.js";
import { getSqlite } from "../domain/db/client.js";
import { agentService } from "../domain/services/agent-service.js";
import { approvalService } from "../domain/services/approval-service.js";
import { companyService } from "../domain/services/company-service.js";
import { goalService } from "../domain/services/goal-service.js";
import { issueService } from "../domain/services/issue-service.js";
import { projectService } from "../domain/services/project-service.js";
import { nowEpoch } from "../domain/services/helpers.js";
import { enrichRow, toJson } from "../api/helpers.js";
import { startWorkflowRun } from "../workflows/run-service.js";

type ToolEnvelope<Data> =
  | { ok: true; data: Data }
  | {
      ok: false;
      error: {
        code: string;
        message: string;
        details?: Record<string, unknown>;
      };
    };

export type ProductMcpTool = {
  name: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  sideEffect: boolean;
  tool: {
    inputSchema?: unknown;
    execute: (args: unknown) => Promise<ToolEnvelope<unknown>>;
  };
};

class ProductToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ProductToolError";
  }
}

const issueStatusSchema = z.enum([
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "cancelled",
]);

const issuePrioritySchema = z.enum(["low", "medium", "high", "urgent"]);
const nullableString = z.string().nullable();

const paginationSchema = {
  limit: z.number().int().min(1).max(200).default(50).describe("Maximum number of rows to return."),
  offset: z.number().int().min(0).default(0).describe("Number of rows to skip."),
};

const companyIdSchema = z.string().min(1).describe("Company ID to scope the operation to.");

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  backlog: ["todo", "in_progress", "cancelled"],
  todo: ["backlog", "in_progress", "cancelled"],
  in_progress: ["in_review", "todo", "backlog", "cancelled"],
  in_review: ["in_progress", "done", "cancelled"],
  done: ["backlog", "todo"],
  cancelled: ["backlog", "todo"],
};

function createProductTool<Schema extends z.ZodTypeAny, Data>(options: {
  name: string;
  description: string;
  schema: Schema;
  sideEffect?: boolean;
  idempotent?: boolean;
  handler: (args: z.infer<Schema>) => Promise<Data> | Data;
}): ProductMcpTool {
  const tool = defineTool({
    name: options.name,
    description: options.description,
    schema: options.schema as any,
    sideEffect: options.sideEffect ?? false,
    idempotent: options.idempotent,
    execute: async (args: z.infer<Schema>, _ctx: unknown) => withToolResult(() => options.handler(args)),
  }) as any;

  return {
    name: options.name,
    description: options.description,
    inputSchema: options.schema,
    sideEffect: options.sideEffect ?? false,
    tool,
  };
}

async function withToolResult<Data>(handler: () => Promise<Data> | Data): Promise<ToolEnvelope<Data>> {
  try {
    return { ok: true, data: await handler() };
  } catch (error) {
    return { ok: false, error: toToolError(error) };
  }
}

function toToolError(error: unknown) {
  if (error instanceof ProductToolError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  }

  return {
    code: "INTERNAL_ERROR",
    message: error instanceof Error ? error.message : String(error),
  };
}

function db() {
  return getSqlite();
}

function rowToJson(row: unknown, entityType?: string) {
  return toJson(enrichRow(row, entityType));
}

function requireCompany(companyId: string) {
  const row = db().prepare("SELECT * FROM companies WHERE id = ?").get(companyId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new ProductToolError("NOT_FOUND", "Company not found", { companyId });
  }
  return row;
}

function requireIssue(companyId: string, issueId: string) {
  const row = db()
    .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
    .get(issueId, companyId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new ProductToolError("NOT_FOUND", "Issue not found", { companyId, issueId });
  }
  return row;
}

function requireApproval(companyId: string, approvalId: string) {
  const row = db()
    .prepare("SELECT * FROM approvals WHERE id = ? AND company_id = ?")
    .get(approvalId, companyId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new ProductToolError("NOT_FOUND", "Approval not found", { companyId, approvalId });
  }
  return row;
}

function requireAgent(companyId: string, agentId: string) {
  const row = db()
    .prepare("SELECT * FROM agents WHERE id = ? AND company_id = ?")
    .get(agentId, companyId) as Record<string, unknown> | undefined;
  if (!row) {
    throw new ProductToolError("NOT_FOUND", "Agent not found", { companyId, agentId });
  }
  return row;
}

function assertScopedReference(
  table: "projects" | "goals" | "issues" | "agents" | "project_workspaces",
  id: string | null | undefined,
  companyId: string,
  message: string,
) {
  if (id == null || id === "") return;
  const row = db()
    .prepare(`SELECT id FROM ${table} WHERE id = ? AND company_id = ?`)
    .get(id, companyId);
  if (!row) {
    throw new ProductToolError("VALIDATION", message, { companyId, id });
  }
}

function compactPatch(input: Record<string, unknown>, excludedKeys: string[]) {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (excludedKeys.includes(key) || value === undefined) continue;
    patch[key] = value;
  }
  return patch;
}

function getIssueDetail(companyId: string, issueId: string) {
  const row = requireIssue(companyId, issueId);
  const comments = db()
    .prepare("SELECT * FROM comments WHERE issue_id = ? AND company_id = ? ORDER BY created_at ASC")
    .all(issueId, companyId);
  const documents = db()
    .prepare("SELECT * FROM documents WHERE issue_id = ? AND company_id = ? ORDER BY updated_at DESC")
    .all(issueId, companyId);
  const workProducts = db()
    .prepare("SELECT * FROM work_products WHERE issue_id = ? AND company_id = ? ORDER BY created_at DESC")
    .all(issueId, companyId);
  const labels = db()
    .prepare("SELECT l.* FROM labels l JOIN issue_labels il ON il.label_id = l.id WHERE il.issue_id = ?")
    .all(issueId);
  const attachments = db()
    .prepare("SELECT * FROM attachments WHERE issue_id = ? AND company_id = ? ORDER BY created_at DESC")
    .all(issueId, companyId);

  return {
    ...rowToJson(row, "issue"),
    comments: comments.map((comment) => rowToJson(comment, "comment")),
    documents: documents.map((document) => rowToJson(document, "document")),
    workProducts: workProducts.map((workProduct) => rowToJson(workProduct, "workProduct")),
    labels: labels.map((label) => rowToJson(label)),
    attachments: attachments.map((attachment) => rowToJson(attachment)),
  };
}

function listIssues(input: z.infer<typeof listIssuesInputSchema>) {
  requireCompany(input.companyId);

  let query = "SELECT i.* FROM issues i WHERE i.company_id = ?";
  const params: any[] = [input.companyId];

  if (input.status) {
    query += " AND i.status = ?";
    params.push(input.status);
  }
  if (input.assignee) {
    query += " AND i.agent_assignee_id = ?";
    params.push(input.assignee);
  }
  if (input.projectId) {
    query += " AND i.project_id = ?";
    params.push(input.projectId);
  }
  if (input.parentId) {
    query += " AND i.parent_id = ?";
    params.push(input.parentId);
  }
  if (input.search) {
    query += " AND (i.title LIKE ? OR i.description LIKE ? OR i.identifier LIKE ?)";
    const term = `%${input.search}%`;
    params.push(term, term, term);
  }
  if (input.label) {
    query +=
      " AND i.id IN (SELECT il.issue_id FROM issue_labels il JOIN labels l ON il.label_id = l.id WHERE l.name = ? AND l.company_id = ?)";
    params.push(input.label, input.companyId);
  }

  query += " ORDER BY i.created_at DESC LIMIT ? OFFSET ?";
  params.push(input.limit, input.offset);

  return (db().prepare(query).all(...params) as unknown[]).map((row) => rowToJson(row, "issue"));
}

function validateIssueMutation(companyId: string, patch: Record<string, unknown>) {
  assertScopedReference("projects", patch.projectId as string | null | undefined, companyId, "Project not found");
  assertScopedReference("project_workspaces", patch.projectWorkspaceId as string | null | undefined, companyId, "Project workspace not found");
  assertScopedReference("goals", patch.goalId as string | null | undefined, companyId, "Goal not found");
  assertScopedReference("issues", patch.parentId as string | null | undefined, companyId, "Parent issue not found");
  assertScopedReference("agents", patch.agentAssigneeId as string | null | undefined, companyId, "Assignee agent not found");
}

function getDashboard(companyId: string) {
  const company = requireCompany(companyId) as any;

  const agentCounts = db()
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as active,
         SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) as running,
         SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) as paused,
         SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error,
         SUM(CASE WHEN status = 'terminated' THEN 1 ELSE 0 END) as terminated
       FROM agents WHERE company_id = ?`,
    )
    .get(companyId) as any;

  const issueCounts = db()
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN status = 'backlog' THEN 1 ELSE 0 END) as backlog,
         SUM(CASE WHEN status = 'todo' THEN 1 ELSE 0 END) as todo,
         SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) as in_progress,
         SUM(CASE WHEN status = 'in_review' THEN 1 ELSE 0 END) as in_review,
         SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as done,
         SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
       FROM issues WHERE company_id = ?`,
    )
    .get(companyId) as any;

  const projectCount = (db().prepare("SELECT COUNT(*) as cnt FROM projects WHERE company_id = ?").get(companyId) as any).cnt;
  const pendingApprovals = (
    db().prepare("SELECT COUNT(*) as cnt FROM approvals WHERE company_id = ? AND status = 'pending'").get(companyId) as any
  ).cnt;
  const recentActivity = db()
    .prepare("SELECT * FROM activity_events WHERE company_id = ? ORDER BY created_at DESC LIMIT 10")
    .all(companyId);
  const activeRuns = (
    db()
      .prepare("SELECT COUNT(*) as cnt FROM heartbeat_runs WHERE company_id = ? AND status IN ('queued', 'running')")
      .get(companyId) as any
  ).cnt;
  const activeBudgetIncidents = (
    db().prepare("SELECT COUNT(*) as cnt FROM budget_incidents WHERE company_id = ? AND status = 'active'").get(companyId) as any
  ).cnt;
  const pendingBudgetApprovals = (
    db()
      .prepare("SELECT COUNT(*) as cnt FROM approvals WHERE company_id = ? AND status = 'pending' AND type LIKE 'budget%'")
      .get(companyId) as any
  ).cnt;
  const pausedProjects = (
    db().prepare("SELECT COUNT(*) as cnt FROM projects WHERE company_id = ? AND status = 'paused'").get(companyId) as any
  ).cnt;
  const openTasks =
    (issueCounts.backlog ?? 0) +
    (issueCounts.todo ?? 0) +
    (issueCounts.in_progress ?? 0) +
    (issueCounts.in_review ?? 0);
  const monthSpendCents = Math.round(Number(company.current_month_spend ?? 0));
  const monthBudgetCents = Math.round(Number(company.monthly_budget ?? 0));
  const monthUtilizationPercent =
    monthBudgetCents > 0 ? Math.round((monthSpendCents / monthBudgetCents) * 100) : 0;

  return {
    companyId,
    agents: {
      active: agentCounts.active ?? 0,
      running: agentCounts.running ?? 0,
      paused: agentCounts.paused ?? 0,
      error: agentCounts.error ?? 0,
      total: agentCounts.total ?? 0,
      terminated: agentCounts.terminated ?? 0,
    },
    tasks: {
      open: openTasks,
      inProgress: issueCounts.in_progress ?? 0,
      blocked: 0,
      done: issueCounts.done ?? 0,
    },
    issues: {
      total: issueCounts.total ?? 0,
      backlog: issueCounts.backlog ?? 0,
      todo: issueCounts.todo ?? 0,
      inProgress: issueCounts.in_progress ?? 0,
      inReview: issueCounts.in_review ?? 0,
      done: issueCounts.done ?? 0,
      cancelled: issueCounts.cancelled ?? 0,
    },
    projectCount,
    pendingApprovals,
    activeRuns,
    costs: {
      monthSpendCents,
      monthBudgetCents,
      monthUtilizationPercent,
    },
    budgets: {
      activeIncidents: activeBudgetIncidents,
      activeIncidentCount: activeBudgetIncidents,
      utilizationPercent: monthUtilizationPercent,
      pendingApprovals: pendingBudgetApprovals,
      pausedAgents: agentCounts.paused ?? 0,
      pausedProjects,
    },
    spend: {
      currentMonth: company.current_month_spend ?? 0,
      budget: company.monthly_budget ?? null,
    },
    recentActivity: recentActivity.map((row) => rowToJson(row)),
  };
}

function mentionedIds(body: string, companyId: string) {
  const mentionedAgents: string[] = [];
  const mentionedProjects: string[] = [];

  for (const mention of body.match(/@([a-zA-Z0-9_-]+)/g) ?? []) {
    const name = mention.slice(1);
    const agent = db()
      .prepare("SELECT id FROM agents WHERE (url_key = ? OR name = ?) AND company_id = ?")
      .get(name, name, companyId) as { id: string } | undefined;
    if (agent) mentionedAgents.push(agent.id);
  }

  for (const mention of body.match(/#([a-zA-Z0-9_-]+)/g) ?? []) {
    const name = mention.slice(1);
    const project = db()
      .prepare("SELECT id FROM projects WHERE (url_key = ? OR name = ?) AND company_id = ?")
      .get(name, name, companyId) as { id: string } | undefined;
    if (project) mentionedProjects.push(project.id);
  }

  return { mentionedAgents, mentionedProjects };
}

const listCompaniesInputSchema = z.object({
  ...paginationSchema,
});

const createCompanyInputSchema = z.object({
  name: z.string().min(1).describe("Company name."),
  description: nullableString.optional().describe("Optional company description."),
  issuePrefix: z.string().min(1).max(5).optional().describe("Optional issue prefix. Defaults to a unique prefix derived from the name."),
});

const getCompanyInputSchema = z.object({
  companyId: companyIdSchema,
});

const listAgentsInputSchema = z.object({
  companyId: companyIdSchema,
});

const getAgentInputSchema = z.object({
  companyId: companyIdSchema,
  agentId: z.string().min(1).describe("Agent ID."),
});

const listIssuesInputSchema = z.object({
  companyId: companyIdSchema,
  status: issueStatusSchema.optional().describe("Filter by issue status."),
  assignee: z.string().optional().describe("Filter by agent assignee ID."),
  projectId: z.string().optional().describe("Filter by project ID."),
  parentId: z.string().optional().describe("Filter by parent issue ID."),
  label: z.string().optional().describe("Filter by label name."),
  search: z.string().optional().describe("Search title, description, or identifier."),
  ...paginationSchema,
});

const getIssueInputSchema = z.object({
  companyId: companyIdSchema,
  issueId: z.string().min(1).describe("Issue ID."),
});

const createIssueInputSchema = z.object({
  companyId: companyIdSchema,
  title: z.string().min(1).describe("Issue title."),
  description: nullableString.optional().describe("Issue description."),
  status: issueStatusSchema.default("backlog").describe("Initial issue status."),
  priority: issuePrioritySchema.default("medium").describe("Issue priority."),
  projectId: nullableString.optional().describe("Optional project ID."),
  projectWorkspaceId: nullableString.optional().describe("Optional project workspace ID."),
  goalId: nullableString.optional().describe("Optional goal ID."),
  parentId: nullableString.optional().describe("Optional parent issue ID."),
  agentAssigneeId: nullableString.optional().describe("Optional agent assignee ID."),
  humanAssigneeId: nullableString.optional().describe("Optional human assignee ID."),
  creatorType: z.string().default("mcp").describe("Creator type recorded on the issue."),
  creatorId: z.string().default("mcp").describe("Creator ID recorded on the issue."),
  originKind: z.string().default("mcp").describe("Origin kind recorded on the issue."),
  originId: nullableString.optional().describe("Optional origin ID."),
  originRunId: nullableString.optional().describe("Optional originating run ID."),
  requestDepth: z.number().int().min(0).default(0).describe("Request nesting depth."),
  billingCode: nullableString.optional().describe("Optional billing code."),
  executionPolicy: z.unknown().optional().describe("Optional execution policy object."),
  executionWorkspacePreference: nullableString.optional().describe("Optional execution workspace preference."),
});

const updateIssueInputSchema = z.object({
  companyId: companyIdSchema,
  issueId: z.string().min(1).describe("Issue ID."),
  title: z.string().min(1).optional().describe("New issue title."),
  description: nullableString.optional().describe("New issue description."),
  status: issueStatusSchema.optional().describe("New issue status."),
  priority: issuePrioritySchema.optional().describe("New issue priority."),
  projectId: nullableString.optional().describe("New project ID."),
  projectWorkspaceId: nullableString.optional().describe("New project workspace ID."),
  goalId: nullableString.optional().describe("New goal ID."),
  parentId: nullableString.optional().describe("New parent issue ID."),
  agentAssigneeId: nullableString.optional().describe("New agent assignee ID."),
  humanAssigneeId: nullableString.optional().describe("New human assignee ID."),
  billingCode: nullableString.optional().describe("New billing code."),
  executionPolicy: z.unknown().optional().describe("New execution policy object."),
  executionState: z.unknown().optional().describe("New execution state object."),
  executionWorkspacePreference: nullableString.optional().describe("New execution workspace preference."),
});

const checkoutIssueInputSchema = z.object({
  companyId: companyIdSchema,
  issueId: z.string().min(1).describe("Issue ID."),
  agentId: nullableString.optional().describe("Agent ID. Defaults to the issue's current assignee."),
  runId: z.string().min(1).optional().describe("Run ID used for idempotent checkout."),
  expectedStatuses: z.array(issueStatusSchema).optional().describe("Optional allowed source statuses before checkout."),
  staleAfterSeconds: z.number().int().positive().optional().describe("Override stale lock adoption threshold in seconds."),
});

const addCommentInputSchema = z.object({
  companyId: companyIdSchema,
  issueId: z.string().min(1).describe("Issue ID."),
  body: z.string().min(1).describe("Comment body."),
  authorType: z.string().default("mcp").describe("Comment author type."),
  authorId: z.string().default("mcp").describe("Comment author ID."),
  heartbeatRunId: nullableString.optional().describe("Optional heartbeat run ID associated with the comment."),
});

const listGoalsInputSchema = z.object({
  companyId: companyIdSchema,
  status: z.string().optional().describe("Optional goal status filter."),
});

const listProjectsInputSchema = z.object({
  companyId: companyIdSchema,
  status: z.string().optional().describe("Optional project status filter."),
});

const getDashboardInputSchema = z.object({
  companyId: companyIdSchema,
});

const invokeHeartbeatInputSchema = z.object({
  companyId: companyIdSchema,
  agentId: z.string().min(1).describe("Agent ID."),
  issueId: nullableString.optional().describe("Optional issue ID to associate with the run."),
  source: z.enum(["timer", "assignment", "on_demand", "automation"]).default("on_demand").describe("Heartbeat source."),
  triggerDetail: z.string().default("manual").describe("Trigger detail."),
  reason: z.string().default("Manual heartbeat").describe("Reason for invoking the heartbeat."),
  wakeupRequestId: nullableString.optional().describe("Optional wakeup request ID."),
});

const listApprovalsInputSchema = z.object({
  companyId: companyIdSchema,
  status: z.string().default("pending").describe("Approval status to list. Defaults to pending."),
  type: z.string().optional().describe("Optional approval type filter."),
  requesterId: z.string().optional().describe("Optional requester ID filter."),
  ...paginationSchema,
});

const approvalDecisionInputSchema = z.object({
  companyId: companyIdSchema,
  approvalId: z.string().min(1).describe("Approval ID."),
  userId: z.string().default("mcp").describe("User ID recorded as the decision maker."),
  note: z.string().optional().describe("Optional decision note."),
});

export function createProductMcpTools(config: ServerConfig): ProductMcpTool[] {
  return [
    createProductTool({
      name: "list_companies",
      description: "List all companies in the local Paperclip instance.",
      schema: listCompaniesInputSchema,
      handler: (input) => ({
        companies: (db()
          .prepare("SELECT * FROM companies ORDER BY created_at DESC LIMIT ? OFFSET ?")
          .all(input.limit, input.offset) as unknown[]).map((row) => rowToJson(row, "company")),
      }),
    }),
    createProductTool({
      name: "create_company",
      description: "Create a company in the local Paperclip instance.",
      schema: createCompanyInputSchema,
      sideEffect: true,
      idempotent: false,
      handler: (input) => {
        const created = companyService.create(input as any);
        if (!created?.id) {
          throw new ProductToolError("INTERNAL_ERROR", "Company was not created");
        }
        const row = requireCompany(created.id as string);
        return { company: rowToJson(row, "company") };
      },
    }),
    createProductTool({
      name: "get_company",
      description: "Get one company by ID.",
      schema: getCompanyInputSchema,
      handler: (input) => ({
        company: rowToJson(requireCompany(input.companyId), "company"),
      }),
    }),
    createProductTool({
      name: "list_agents",
      description: "List agents scoped to a company.",
      schema: listAgentsInputSchema,
      handler: (input) => {
        requireCompany(input.companyId);
        return { agents: agentService.list(input.companyId).map((agent) => rowToJson(agent, "agent")) };
      },
    }),
    createProductTool({
      name: "get_agent",
      description: "Get one agent by ID, scoped to a company.",
      schema: getAgentInputSchema,
      handler: (input) => {
        const agent = agentService.getById(input.companyId, input.agentId);
        if (!agent) throw new ProductToolError("NOT_FOUND", "Agent not found", input);
        return { agent: rowToJson(agent, "agent") };
      },
    }),
    createProductTool({
      name: "list_issues",
      description: "List and filter issues scoped to a company.",
      schema: listIssuesInputSchema,
      handler: (input) => ({ issues: listIssues(input) }),
    }),
    createProductTool({
      name: "get_issue",
      description: "Get issue detail including comments, documents, work products, labels, and attachments.",
      schema: getIssueInputSchema,
      handler: (input) => ({ issue: getIssueDetail(input.companyId, input.issueId) }),
    }),
    createProductTool({
      name: "create_issue",
      description: "Create a new issue scoped to a company.",
      schema: createIssueInputSchema,
      sideEffect: true,
      idempotent: false,
      handler: (input) => {
        requireCompany(input.companyId);
        validateIssueMutation(input.companyId, input);
        const created = issueService.create(input.companyId, input as any);
        if (!created?.id) {
          throw new ProductToolError("INTERNAL_ERROR", "Issue was not created");
        }
        return { issue: getIssueDetail(input.companyId, created.id as string) };
      },
    }),
    createProductTool({
      name: "update_issue",
      description: "Update issue fields scoped to a company.",
      schema: updateIssueInputSchema,
      sideEffect: true,
      idempotent: true,
      handler: (input) => {
        const existing = requireIssue(input.companyId, input.issueId) as any;
        const patch = compactPatch(input, ["companyId", "issueId"]);
        if (Object.keys(patch).length === 0) {
          throw new ProductToolError("VALIDATION", "No issue fields were provided for update");
        }
        if (patch.status && patch.status !== existing.status) {
          const allowed = ALLOWED_TRANSITIONS[existing.status];
          if (!allowed?.includes(patch.status as string)) {
            throw new ProductToolError(
              "INVALID_TRANSITION",
              `Cannot transition from '${existing.status}' to '${String(patch.status)}'`,
              { from: existing.status, to: patch.status },
            );
          }
        }
        validateIssueMutation(input.companyId, patch);
        const updated = issueService.update(input.companyId, input.issueId, patch);
        if (!updated) throw new ProductToolError("NOT_FOUND", "Issue not found", input);
        return { issue: getIssueDetail(input.companyId, input.issueId) };
      },
    }),
    createProductTool({
      name: "checkout_issue",
      description: "Atomically checkout an issue for an agent and acquire the execution lock.",
      schema: checkoutIssueInputSchema,
      sideEffect: true,
      idempotent: true,
      handler: (input) => {
        const issue = requireIssue(input.companyId, input.issueId) as any;
        const agentId =
          (typeof input.agentId === "string" && input.agentId.trim().length > 0 ? input.agentId : null) ??
          issue.agent_assignee_id ??
          issue.assignee_agent_id ??
          null;
        if (!agentId) {
          throw new ProductToolError("VALIDATION", "agentId is required when the issue has no assigned agent");
        }
        requireAgent(input.companyId, agentId);
        const runId = (input.runId?.trim() || randomUUID());
        const result = issueService.checkout(input.companyId, input.issueId, agentId, runId, {
          expectedStatuses: input.expectedStatuses,
          staleAfterSeconds: input.staleAfterSeconds,
          executionAgentKey: agentId,
        }) as Record<string, any>;
        if (!result.success) {
          throw new ProductToolError(result.code ?? "CHECKOUT_FAILED", result.reason ?? "Issue checkout failed", {
            issueId: input.issueId,
            agentId,
            runId,
            currentStatus: result.currentStatus ?? null,
            currentAgent: result.currentAgent ?? null,
            currentRun: result.currentRun ?? null,
          });
        }
        return {
          checkout: {
            issueId: input.issueId,
            agentId,
            runId,
            idempotent: result.idempotent === true,
          },
          issue: getIssueDetail(input.companyId, input.issueId),
        };
      },
    }),
    createProductTool({
      name: "add_comment",
      description: "Add a comment to an issue scoped to a company.",
      schema: addCommentInputSchema,
      sideEffect: true,
      idempotent: false,
      handler: (input) => {
        requireIssue(input.companyId, input.issueId);
        const id = randomUUID();
        const now = nowEpoch();
        const { mentionedAgents, mentionedProjects } = mentionedIds(input.body, input.companyId);

        db()
          .prepare(
            `INSERT INTO comments (id, company_id, issue_id, author_type, author_id, body, heartbeat_run_id, mentioned_agents, mentioned_projects, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            input.companyId,
            input.issueId,
            input.authorType,
            input.authorId,
            input.body,
            input.heartbeatRunId ?? null,
            JSON.stringify(mentionedAgents),
            JSON.stringify(mentionedProjects),
            now,
            now,
          );

        db().prepare("UPDATE issues SET updated_at = ? WHERE id = ? AND company_id = ?").run(now, input.issueId, input.companyId);
        db()
          .prepare(
            `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
             VALUES (?, ?, ?, ?, 'commented', 'issue', ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            input.companyId,
            input.authorType,
            input.authorId,
            input.issueId,
            JSON.stringify({ commentId: id }),
            now,
          );

        const row = db().prepare("SELECT * FROM comments WHERE id = ?").get(id);
        return { comment: rowToJson(row, "comment") };
      },
    }),
    createProductTool({
      name: "list_goals",
      description: "List goals scoped to a company.",
      schema: listGoalsInputSchema,
      handler: (input) => {
        requireCompany(input.companyId);
        const goals = goalService
          .list(input.companyId)
          .filter((goal) => !input.status || goal.status === input.status)
          .map((goal) => rowToJson(goal));
        return { goals };
      },
    }),
    createProductTool({
      name: "list_projects",
      description: "List projects scoped to a company.",
      schema: listProjectsInputSchema,
      handler: (input) => {
        requireCompany(input.companyId);
        const projects = projectService
          .list(input.companyId)
          .filter((project) => !input.status || project.status === input.status)
          .map((project) => rowToJson(project, "project"));
        return { projects };
      },
    }),
    createProductTool({
      name: "get_dashboard",
      description: "Get the dashboard summary for a company.",
      schema: getDashboardInputSchema,
      handler: (input) => ({ dashboard: getDashboard(input.companyId) }),
    }),
    createProductTool({
      name: "invoke_heartbeat",
      description: "Queue and trigger an agent heartbeat workflow run.",
      schema: invokeHeartbeatInputSchema,
      sideEffect: true,
      idempotent: false,
      handler: async (input) => {
        requireCompany(input.companyId);
        const agent = requireAgent(input.companyId, input.agentId) as any;
        const issue = input.issueId
          ? (db()
              .prepare("SELECT id, project_id FROM issues WHERE id = ? AND company_id = ?")
              .get(input.issueId, input.companyId) as any)
          : null;
        if (input.issueId && !issue) {
          throw new ProductToolError("NOT_FOUND", "Issue not found", { companyId: input.companyId, issueId: input.issueId });
        }

        const runId = randomUUID();
        const now = nowEpoch();
        db()
          .prepare(
            `INSERT INTO heartbeat_runs
             (id, company_id, agent_id, issue_id, project_id, source, trigger_detail, reason, status, wakeup_request_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
          )
          .run(
            runId,
            input.companyId,
            agent.id,
            input.issueId ?? null,
            issue?.project_id ?? null,
            input.source,
            input.triggerDetail,
            input.reason,
            input.wakeupRequestId ?? null,
            now,
            now,
          );

        try {
          await startWorkflowRun(config, {
            workflow: "agent.heartbeat",
            runId,
            input: {
              companyId: input.companyId,
              agentId: agent.id,
              issueId: input.issueId ?? null,
              source: input.source,
              triggerDetail: input.triggerDetail,
              reason: input.reason,
              wakeupRequestId: input.wakeupRequestId ?? null,
            },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          db()
            .prepare("UPDATE heartbeat_runs SET status = 'failed', error = ?, finished_at = ?, updated_at = ? WHERE id = ?")
            .run(message, now, now, runId);
          throw new ProductToolError("GATEWAY_ERROR", message, { runId });
        }

        const row = db().prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(runId);
        return { run: rowToJson(row, "heartbeatRun") };
      },
    }),
    createProductTool({
      name: "list_approvals",
      description: "List pending approvals scoped to a company.",
      schema: listApprovalsInputSchema,
      handler: (input) => {
        requireCompany(input.companyId);
        let query = "SELECT * FROM approvals WHERE company_id = ?";
        const params: any[] = [input.companyId];
        if (input.status) {
          query += " AND status = ?";
          params.push(input.status);
        }
        if (input.type) {
          query += " AND type = ?";
          params.push(input.type);
        }
        if (input.requesterId) {
          query += " AND requester_id = ?";
          params.push(input.requesterId);
        }
        query += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
        params.push(input.limit, input.offset);
        const approvals = (db().prepare(query).all(...params) as unknown[]).map((row) => rowToJson(row, "approval"));
        return { approvals };
      },
    }),
    createProductTool({
      name: "approve",
      description: "Approve a pending approval scoped to a company.",
      schema: approvalDecisionInputSchema,
      sideEffect: true,
      idempotent: true,
      handler: (input) => {
        const existing = requireApproval(input.companyId, input.approvalId) as any;
        if (existing.status !== "pending" && existing.status !== "revision_requested" && existing.status !== "approved") {
          throw new ProductToolError("INVALID_STATE", `Cannot approve when status is '${existing.status}'`, {
            approvalId: input.approvalId,
            status: existing.status,
          });
        }
        approvalService.approve(input.companyId, input.approvalId, input.userId, input.note);
        const row = requireApproval(input.companyId, input.approvalId);
        return { approval: rowToJson(row, "approval") };
      },
    }),
    createProductTool({
      name: "reject",
      description: "Reject a pending approval scoped to a company.",
      schema: approvalDecisionInputSchema,
      sideEffect: true,
      idempotent: true,
      handler: (input) => {
        const existing = requireApproval(input.companyId, input.approvalId) as any;
        if (existing.status !== "pending" && existing.status !== "revision_requested" && existing.status !== "rejected") {
          throw new ProductToolError("INVALID_STATE", `Cannot reject when status is '${existing.status}'`, {
            approvalId: input.approvalId,
            status: existing.status,
          });
        }
        approvalService.reject(input.companyId, input.approvalId, input.userId, input.note);
        const row = requireApproval(input.companyId, input.approvalId);
        return { approval: rowToJson(row, "approval") };
      },
    }),
  ];
}
