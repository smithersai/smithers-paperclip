/**
 * Tool registry.
 *
 * Registers defineTool() wrappers for domain capabilities that agents
 * and plugins can invoke. Includes domain capability checks.
 */

import { randomUUID } from "node:crypto";
import { defineTool } from "smithers-orchestrator";
import { z } from "zod";
import { getSqlite } from "../domain/db/client.js";
import { issueService } from "../domain/services/issue-service.js";

const issueStatusSchema = z.enum([
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "blocked",
  "done",
  "cancelled",
]);

const issuePrioritySchema = z.enum(["critical", "high", "medium", "low"]);

type ProductToolRunContext = {
  companyId: string | null;
  agentId: string | null;
  issueId: string | null;
  projectId: string | null;
};

type ProductToolContext = {
  runId: string;
  toolName: string;
  idempotencyKey: string | null;
};

export const paperclipProductTools = {
  "paperclip.createIssue": defineTool({
    name: "paperclip.createIssue",
    description: "Create a Paperclip issue in the current company.",
    schema: z.object({
      companyId: z.string().optional(),
      title: z.string().min(1),
      description: z.string().optional().nullable(),
      projectId: z.string().optional().nullable(),
      parentId: z.string().optional().nullable(),
      goalId: z.string().optional().nullable(),
      priority: issuePrioritySchema.optional(),
      status: issueStatusSchema.optional(),
      agentAssigneeId: z.string().optional().nullable(),
      humanAssigneeId: z.string().optional().nullable(),
    }),
    sideEffect: true,
    idempotent: false,
    execute(args: any, ctx: ProductToolContext) {
      const run = resolveProductToolRunContext(ctx);
      const companyId = resolveCompanyId(args.companyId, run);
      ensureCompanyAccess(companyId, run);
      const issue = createIssueFromTool(companyId, args, run, ctx);
      return { status: "succeeded", issue };
    },
  }),

  "paperclip.addComment": defineTool({
    name: "paperclip.addComment",
    description: "Add a comment to the current Paperclip issue.",
    schema: z.object({
      companyId: z.string().optional(),
      issueId: z.string().optional(),
      body: z.string().min(1),
    }),
    sideEffect: true,
    idempotent: false,
    execute(args: any, ctx: ProductToolContext) {
      const run = resolveProductToolRunContext(ctx);
      const scope = resolveIssueScope(args.companyId, args.issueId, run);
      ensureCompanyAccess(scope.companyId, run);
      const comment = addCommentFromTool(scope.companyId, scope.issueId, args.body, run, ctx);
      return { status: "succeeded", comment };
    },
  }),

  "paperclip.updateIssueStatus": defineTool({
    name: "paperclip.updateIssueStatus",
    description: "Change the status of the current Paperclip issue.",
    schema: z.object({
      companyId: z.string().optional(),
      issueId: z.string().optional(),
      status: issueStatusSchema,
    }),
    sideEffect: true,
    idempotent: false,
    execute(args: any, ctx: ProductToolContext) {
      const run = resolveProductToolRunContext(ctx);
      const scope = resolveIssueScope(args.companyId, args.issueId, run);
      ensureCompanyAccess(scope.companyId, run);
      const issue = updateIssueStatusFromTool(scope.companyId, scope.issueId, args.status, run, ctx);
      return { status: "succeeded", issue };
    },
  }),

  "paperclip.checkoutIssue": defineTool({
    name: "paperclip.checkoutIssue",
    description: "Atomically checkout the current issue for the running agent and acquire the execution lock.",
    schema: z.object({
      companyId: z.string().optional(),
      issueId: z.string().optional(),
      runId: z.string().optional(),
      expectedStatuses: z.array(issueStatusSchema).optional(),
      staleAfterSeconds: z.number().int().positive().optional(),
    }),
    sideEffect: true,
    idempotent: true,
    execute(args: any, ctx: ProductToolContext) {
      const run = resolveProductToolRunContext(ctx);
      const scope = resolveIssueScope(args.companyId, args.issueId, run);
      ensureCompanyAccess(scope.companyId, run);
      const runId = typeof args.runId === "string" && args.runId.trim().length > 0
        ? args.runId
        : ctx.runId;
      if (!runId) {
        throw new Error("runId is required outside an active heartbeat run");
      }
      if (!run.agentId) {
        throw new Error("Agent context is required to checkout an issue");
      }

      const result = issueService.checkout(scope.companyId, scope.issueId, run.agentId, runId, {
        expectedStatuses: Array.isArray(args.expectedStatuses) ? args.expectedStatuses : undefined,
        staleAfterSeconds:
          typeof args.staleAfterSeconds === "number" && Number.isFinite(args.staleAfterSeconds)
            ? args.staleAfterSeconds
            : undefined,
        executionAgentKey: run.agentId,
      }) as Record<string, any>;
      if (!result.success) {
        throw new Error(result.reason ?? "Issue checkout failed");
      }
      return {
        status: "succeeded",
        checkout: {
          issueId: scope.issueId,
          runId,
          idempotent: result.idempotent === true,
        },
        issue: getIssueById(scope.companyId, scope.issueId),
      };
    },
  }),

  "paperclip.listIssues": defineTool({
    name: "paperclip.listIssues",
    description: "List Paperclip issues visible to the current agent context.",
    schema: z.object({
      companyId: z.string().optional(),
      status: issueStatusSchema.optional(),
      agentAssigneeId: z.string().optional().nullable(),
      projectId: z.string().optional().nullable(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    execute(args: any, ctx: ProductToolContext) {
      const run = resolveProductToolRunContext(ctx);
      const companyId = resolveCompanyId(args.companyId, run);
      ensureCompanyAccess(companyId, run);
      return {
        status: "succeeded",
        issues: listIssuesForTool(companyId, args),
      };
    },
  }),

  "paperclip.createWorkProduct": defineTool({
    name: "paperclip.createWorkProduct",
    description: "Register a work product against the current Paperclip issue.",
    schema: z.object({
      companyId: z.string().optional(),
      issueId: z.string().optional(),
      type: z.string().optional().nullable(),
      provider: z.string().optional(),
      externalId: z.string().optional().nullable(),
      title: z.string().min(1),
      url: z.string().optional().nullable(),
      status: z.string().optional().nullable(),
      reviewState: z.string().optional().nullable(),
      health: z.string().optional().nullable(),
      isPrimary: z.boolean().optional(),
      summary: z.string().optional().nullable(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
    sideEffect: true,
    idempotent: false,
    execute(args: any, ctx: ProductToolContext) {
      const run = resolveProductToolRunContext(ctx);
      const scope = resolveIssueScope(args.companyId, args.issueId, run);
      ensureCompanyAccess(scope.companyId, run);
      const workProduct = createWorkProductFromTool(scope.companyId, scope.issueId, args, ctx);
      return { status: "succeeded", workProduct };
    },
  }),
};

export const paperclipProductToolNames = Object.keys(paperclipProductTools);

export function registerTools() {
  return paperclipProductTools;
}

function resolveProductToolRunContext(ctx: ProductToolContext): ProductToolRunContext {
  if (!ctx.runId) {
    return { companyId: null, agentId: null, issueId: null, projectId: null };
  }
  const run = getSqlite()
    .prepare("SELECT company_id, agent_id, issue_id, project_id FROM heartbeat_runs WHERE id = ?")
    .get(ctx.runId) as Record<string, any> | undefined;
  return {
    companyId: run?.company_id ?? null,
    agentId: run?.agent_id ?? null,
    issueId: run?.issue_id ?? null,
    projectId: run?.project_id ?? null,
  };
}

function resolveCompanyId(candidate: string | undefined, run: ProductToolRunContext): string {
  const companyId = candidate ?? run.companyId;
  if (!companyId) {
    throw new Error("companyId is required outside an agent heartbeat context");
  }
  return companyId;
}

function ensureCompanyAccess(companyId: string, run: ProductToolRunContext) {
  if (run.companyId && run.companyId !== companyId) {
    throw new Error("Tool call cannot cross company boundaries");
  }
  const company = getSqlite().prepare("SELECT id FROM companies WHERE id = ?").get(companyId);
  if (!company) throw new Error("Company not found");
}

function resolveIssueScope(
  companyIdArg: string | undefined,
  issueIdArg: string | undefined,
  run: ProductToolRunContext,
) {
  const companyId = resolveCompanyId(companyIdArg, run);
  const issueId = issueIdArg ?? run.issueId;
  if (!issueId) {
    throw new Error("issueId is required outside an issue heartbeat context");
  }
  const issue = getSqlite()
    .prepare("SELECT id, company_id FROM issues WHERE id = ? AND company_id = ?")
    .get(issueId, companyId) as Record<string, any> | undefined;
  if (!issue) throw new Error("Issue not found");
  return { companyId, issueId };
}

function createIssueFromTool(
  companyId: string,
  data: {
    title: string;
    description?: string | null;
    projectId?: string | null;
    parentId?: string | null;
    goalId?: string | null;
    priority?: string;
    status?: string;
    agentAssigneeId?: string | null;
    humanAssigneeId?: string | null;
  },
  run: ProductToolRunContext,
  ctx: ProductToolContext,
) {
  const db = getSqlite();
  const now = nowEpoch();
  const id = randomUUID();
  const status = data.status ?? "backlog";
  const agentAssigneeId =
    data.agentAssigneeId ?? (status === "in_progress" ? run.agentId : null);

  validateOptionalProject(companyId, data.projectId ?? run.projectId ?? null);
  validateOptionalIssue(companyId, data.parentId ?? null, "Parent issue not found");
  validateOptionalGoal(companyId, data.goalId ?? null);
  validateOptionalAgent(companyId, agentAssigneeId ?? null);

  const createIssue = db.transaction(() => {
    db.prepare("UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ?").run(now, companyId);
    const company = db.prepare("SELECT issue_prefix, issue_counter FROM companies WHERE id = ?").get(companyId) as Record<string, any>;
    const issueNumber = Number(company.issue_counter ?? 0);
    const identifier = `${company.issue_prefix ?? "PC"}-${issueNumber}`;
    const ancestors = issueAncestors(data.parentId ?? null);

    db.prepare(
      `INSERT INTO issues (
        id, company_id, project_id, goal_id, parent_id, ancestors, title, description,
        status, priority, agent_assignee_id, human_assignee_id, creator_type, creator_id,
        issue_number, identifier, origin_kind, origin_id, origin_run_id, request_depth,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?, ?, 'manual', ?, ?, 0, ?, ?)`,
    ).run(
      id,
      companyId,
      data.projectId ?? run.projectId ?? null,
      data.goalId ?? null,
      data.parentId ?? null,
      JSON.stringify(ancestors),
      data.title,
      data.description ?? null,
      status,
      data.priority ?? "medium",
      agentAssigneeId,
      data.humanAssigneeId ?? null,
      run.agentId ?? ctx.toolName,
      issueNumber,
      identifier,
      run.issueId ?? null,
      ctx.runId || null,
      now,
      now,
    );

    db.prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
       VALUES (?, ?, 'agent', ?, 'issue.created', 'issue', ?, ?, ?)`,
    ).run(
      randomUUID(),
      companyId,
      run.agentId ?? ctx.toolName,
      id,
      JSON.stringify({ toolName: ctx.toolName, runId: ctx.runId, idempotencyKey: ctx.idempotencyKey }),
      now,
    );
  });

  createIssue();
  return getIssueById(companyId, id);
}

function addCommentFromTool(
  companyId: string,
  issueId: string,
  body: string,
  run: ProductToolRunContext,
  ctx: ProductToolContext,
) {
  const id = randomUUID();
  const now = nowEpoch();
  getSqlite()
    .prepare(
      `INSERT INTO comments (
        id, company_id, issue_id, author_type, author_id, body, heartbeat_run_id,
        mentioned_agents, mentioned_projects, created_at, updated_at
      ) VALUES (?, ?, ?, 'agent', ?, ?, ?, '[]', '[]', ?, ?)`,
    )
    .run(id, companyId, issueId, run.agentId ?? ctx.toolName, body, ctx.runId || null, now, now);
  getSqlite().prepare("UPDATE issues SET updated_at = ? WHERE id = ? AND company_id = ?").run(now, issueId, companyId);
  return getCommentById(id);
}

function updateIssueStatusFromTool(
  companyId: string,
  issueId: string,
  status: string,
  run: ProductToolRunContext,
  ctx: ProductToolContext,
) {
  const db = getSqlite();
  const issue = db.prepare("SELECT status FROM issues WHERE id = ? AND company_id = ?").get(issueId, companyId) as Record<string, any> | undefined;
  if (!issue) throw new Error("Issue not found");
  const now = nowEpoch();
  db.prepare(
    `UPDATE issues
     SET status = ?,
         started_at = CASE WHEN ? = 'in_progress' THEN COALESCE(started_at, ?) ELSE started_at END,
         completed_at = CASE WHEN ? = 'done' THEN COALESCE(completed_at, ?) ELSE completed_at END,
         cancelled_at = CASE WHEN ? = 'cancelled' THEN COALESCE(cancelled_at, ?) ELSE cancelled_at END,
         updated_at = ?
     WHERE id = ? AND company_id = ?`,
  ).run(status, status, now, status, now, status, now, now, issueId, companyId);
  db.prepare(
    `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
     VALUES (?, ?, 'agent', ?, 'issue.updated', 'issue', ?, ?, ?)`,
  ).run(
    randomUUID(),
    companyId,
    run.agentId ?? ctx.toolName,
    issueId,
    JSON.stringify({ toolName: ctx.toolName, previousStatus: issue.status, status, runId: ctx.runId }),
    now,
  );
  return getIssueById(companyId, issueId);
}

function listIssuesForTool(
  companyId: string,
  args: {
    status?: string;
    agentAssigneeId?: string | null;
    projectId?: string | null;
    limit?: number;
  },
) {
  const clauses = ["company_id = ?"];
  const params: any[] = [companyId];
  if (args.status) {
    clauses.push("status = ?");
    params.push(args.status);
  }
  if (args.agentAssigneeId) {
    clauses.push("agent_assignee_id = ?");
    params.push(args.agentAssigneeId);
  }
  if (args.projectId) {
    clauses.push("project_id = ?");
    params.push(args.projectId);
  }
  params.push(args.limit ?? 25);
  const rows = getSqlite()
    .prepare(`SELECT * FROM issues WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT ?`)
    .all(...params) as Record<string, any>[];
  return rows.map(hydrateIssue);
}

function createWorkProductFromTool(
  companyId: string,
  issueId: string,
  args: {
    type?: string | null;
    provider?: string;
    externalId?: string | null;
    title: string;
    url?: string | null;
    status?: string | null;
    reviewState?: string | null;
    health?: string | null;
    isPrimary?: boolean;
    summary?: string | null;
    metadata?: Record<string, unknown>;
  },
  ctx: ProductToolContext,
) {
  const id = randomUUID();
  const now = nowEpoch();
  getSqlite()
    .prepare(
      `INSERT INTO work_products (
        id, company_id, issue_id, type, provider, external_id, title, url, status,
        review_state, health, is_primary, summary, metadata, creator_run_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      companyId,
      issueId,
      args.type ?? null,
      args.provider ?? "paperclip",
      args.externalId ?? null,
      args.title,
      args.url ?? null,
      args.status ?? "created",
      args.reviewState ?? "none",
      args.health ?? "unknown",
      args.isPrimary ? 1 : 0,
      args.summary ?? null,
      JSON.stringify(args.metadata ?? {}),
      ctx.runId || null,
      now,
      now,
    );
  return getWorkProductById(id);
}

function validateOptionalProject(companyId: string, projectId: string | null) {
  if (!projectId) return;
  const project = getSqlite().prepare("SELECT id FROM projects WHERE id = ? AND company_id = ?").get(projectId, companyId);
  if (!project) throw new Error("Project not found");
}

function validateOptionalGoal(companyId: string, goalId: string | null) {
  if (!goalId) return;
  const goal = getSqlite().prepare("SELECT id FROM goals WHERE id = ? AND company_id = ?").get(goalId, companyId);
  if (!goal) throw new Error("Goal not found");
}

function validateOptionalIssue(companyId: string, issueId: string | null, message: string) {
  if (!issueId) return;
  const issue = getSqlite().prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?").get(issueId, companyId);
  if (!issue) throw new Error(message);
}

function validateOptionalAgent(companyId: string, agentId: string | null) {
  if (!agentId) return;
  const agent = getSqlite().prepare("SELECT id FROM agents WHERE id = ? AND company_id = ?").get(agentId, companyId);
  if (!agent) throw new Error("Assignee agent not found");
}

function issueAncestors(parentId: string | null): string[] {
  if (!parentId) return [];
  const parent = getSqlite().prepare("SELECT ancestors FROM issues WHERE id = ?").get(parentId) as Record<string, any> | undefined;
  return [...(parseJson(parent?.ancestors) ?? []), parentId];
}

function getIssueById(companyId: string, issueId: string) {
  const row = getSqlite()
    .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
    .get(issueId, companyId) as Record<string, any> | undefined;
  return row ? hydrateIssue(row) : null;
}

function getCommentById(id: string) {
  const row = getSqlite().prepare("SELECT * FROM comments WHERE id = ?").get(id) as Record<string, any> | undefined;
  return row ? toCamel(row) : null;
}

function getWorkProductById(id: string) {
  const row = getSqlite().prepare("SELECT * FROM work_products WHERE id = ?").get(id) as Record<string, any> | undefined;
  return row ? hydrateWorkProduct(row) : null;
}

function hydrateIssue(row: Record<string, any>) {
  const issue = toCamel(row);
  issue.ancestors = parseJson(row.ancestors) ?? [];
  issue.assigneeRuntimeOverrides = parseJson(row.assignee_runtime_overrides);
  issue.executionPolicy = parseJson(row.execution_policy);
  issue.executionState = parseJson(row.execution_state);
  return issue;
}

function hydrateWorkProduct(row: Record<string, any>) {
  const workProduct = toCamel(row);
  workProduct.metadata = parseJson(row.metadata) ?? {};
  workProduct.isPrimary = Boolean(row.is_primary);
  return workProduct;
}

function toCamel(row: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
  }
  return out;
}

function parseJson(value: unknown): any {
  if (value == null || value === "") return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}
