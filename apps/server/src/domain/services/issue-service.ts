/**
 * Issue domain service.
 *
 * Handles issue CRUD, status transitions, atomic checkout, release,
 * assignee management, label management, blocking relations,
 * parent/child relationships, and workspace inheritance.
 */

import { randomUUID } from "node:crypto";
import { getSqlite } from "../db/client.js";
import { toCamel, toCamelArray, parseJson, nowEpoch, buildSetClause } from "./helpers.js";
import { redactSensitiveFields } from "./redaction.js";
import {
  assertCompanyOwnership,
  assertInProgressHasAssignee,
  assertSingleAssignee,
  detectBlockingCycle,
  resolveGoalFallback,
} from "./invariants.js";

function db() {
  return getSqlite();
}

function hydrateIssue(row: Record<string, any>): Record<string, any> {
  const issue = toCamel(row);
  issue.ancestors = parseJson(row.ancestors);
  issue.assigneeRuntimeOverrides = parseJson(row.assignee_runtime_overrides);
  issue.executionPolicy = parseJson(row.execution_policy);
  issue.executionState = parseJson(row.execution_state);
  return issue;
}

function companyEntityExists(
  table: string,
  id: string | null | undefined,
  companyId: string,
): boolean {
  if (!id) return false;
  const row = db()
    .prepare(`SELECT id FROM ${table} WHERE id = ? AND company_id = ?`)
    .get(id, companyId);
  return Boolean(row);
}

function userIsCompanyMember(userId: string | null | undefined, companyId: string): boolean {
  if (!userId) return false;
  const membership = db()
    .prepare("SELECT id FROM company_memberships WHERE user_id = ? AND company_id = ?")
    .get(userId, companyId);
  return Boolean(membership);
}

function projectGoalFallback(companyId: string, projectId: string | null | undefined): string | null {
  if (!projectId) return null;
  const row = db()
    .prepare(
      `SELECT g.id
       FROM project_goals pg
       JOIN goals g ON g.id = pg.goal_id
       WHERE pg.project_id = ? AND pg.company_id = ?
       ORDER BY CASE WHEN g.status = 'active' THEN 0 ELSE 1 END, g.updated_at DESC, g.created_at DESC
       LIMIT 1`,
    )
    .get(projectId, companyId) as { id: string } | undefined;
  return row?.id ?? null;
}

function companyGoalFallback(companyId: string): string | null {
  const row = db()
    .prepare(
      `SELECT id
       FROM goals
       WHERE company_id = ? AND level = 'company' AND status IN ('active', 'planned')
       ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, updated_at DESC, created_at DESC
       LIMIT 1`,
    )
    .get(companyId) as { id: string } | undefined;
  return row?.id ?? null;
}

function resolveIssueGoalId(
  companyId: string,
  explicitGoalId: string | null | undefined,
  projectId: string | null | undefined,
): string | null {
  return resolveGoalFallback(
    explicitGoalId ?? null,
    projectGoalFallback(companyId, projectId),
    companyGoalFallback(companyId),
  );
}

function validateIssueCompanyBoundary(
  companyId: string,
  data: {
    projectId?: string | null;
    projectWorkspaceId?: string | null;
    goalId?: string | null;
    parentId?: string | null;
    agentAssigneeId?: string | null;
    humanAssigneeId?: string | null;
  },
) {
  if (data.projectId && !companyEntityExists("projects", data.projectId, companyId)) {
    throw new Error("Project not found in this company");
  }
  if (data.goalId && !companyEntityExists("goals", data.goalId, companyId)) {
    throw new Error("Goal not found in this company");
  }
  if (data.projectWorkspaceId) {
    const workspace = db()
      .prepare("SELECT project_id FROM project_workspaces WHERE id = ? AND company_id = ?")
      .get(data.projectWorkspaceId, companyId) as { project_id: string | null } | undefined;
    if (!workspace) {
      throw new Error("Project workspace not found in this company");
    }
    if (data.projectId && workspace.project_id !== data.projectId) {
      throw new Error("Project workspace does not belong to the selected project");
    }
  }
  if (data.parentId && !companyEntityExists("issues", data.parentId, companyId)) {
    throw new Error("Parent issue not found in this company");
  }
  if (data.agentAssigneeId) {
    const agent = db()
      .prepare("SELECT company_id, status FROM agents WHERE id = ?")
      .get(data.agentAssigneeId) as { company_id: string; status: string | null } | undefined;
    assertCompanyOwnership(companyId, agent?.company_id, "Assignee agent");
    if (agent?.status === "terminated" || agent?.status === "pending_approval") {
      throw new Error("Pending approval and terminated agents cannot be assigned to issues");
    }
  }
  if (data.humanAssigneeId && !userIsCompanyMember(data.humanAssigneeId, companyId)) {
    throw new Error("Assignee user must be a member of this company");
  }
}

type ExecutionStageType = "review" | "approval";
type ExecutionOutcome = "approved" | "changes_requested";
type PrincipalType = "agent" | "user";

type ExecutionPrincipal = {
  type: PrincipalType;
  agentId: string | null;
  userId: string | null;
};

type ExecutionParticipant = ExecutionPrincipal & {
  id: string;
};

type ExecutionStage = {
  id: string;
  type: ExecutionStageType;
  approvalsNeeded: 1;
  participants: ExecutionParticipant[];
};

type ExecutionPolicy = {
  mode: "normal" | "auto";
  commentRequired: boolean;
  stages: ExecutionStage[];
};

type ExecutionState = {
  status: "idle" | "pending" | "changes_requested" | "completed";
  currentStage: string | null;
  currentStageId: string | null;
  currentStageIndex: number | null;
  currentStageType: ExecutionStageType | null;
  currentParticipant: ExecutionPrincipal | null;
  returnAssignee: ExecutionPrincipal | null;
  completedStages: string[];
  completedStageIds: string[];
  lastDecision: ExecutionOutcome | null;
  lastDecisionId: string | null;
  lastDecisionOutcome: ExecutionOutcome | null;
  workflowRunId?: string | null;
  currentApprovalId?: string | null;
  approvalNodeId?: string | null;
  approvalIteration?: number | null;
};

type ExecutionActor = {
  actorType?: string | null;
  actorId?: string | null;
  agentId?: string | null;
  userId?: string | null;
  runId?: string | null;
};

type StageSnapshot = {
  terminal: boolean;
  status: ExecutionState["status"] | "none";
  stageId: string | null;
  stageIndex: number | null;
  stageType: ExecutionStageType | null;
  participantType: PrincipalType | null;
  participantId: string | null;
  approvalId: string | null;
  approvalNodeId: string | null;
  approvalIteration: number | null;
};

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function parseJsonObject(value: unknown): Record<string, any> | null {
  if (isRecord(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = parseJson(value);
  return isRecord(parsed) ? parsed : null;
}

function principalKey(principal: ExecutionPrincipal | null | undefined): string | null {
  if (!principal) return null;
  return principal.type === "agent"
    ? principal.agentId ? `agent:${principal.agentId}` : null
    : principal.userId ? `user:${principal.userId}` : null;
}

function principalsEqual(
  left: ExecutionPrincipal | null | undefined,
  right: ExecutionPrincipal | null | undefined,
): boolean {
  const leftKey = principalKey(left);
  return Boolean(leftKey && leftKey === principalKey(right));
}

function normalizePrincipal(value: unknown): ExecutionPrincipal | null {
  if (!isRecord(value)) return null;
  const type = value.type === "user" || value.userId || value.user_id ? "user" : "agent";
  if (type === "agent") {
    const agentId = value.agentId ?? value.agent_id ?? value.participantId ?? value.principalId ?? null;
    return typeof agentId === "string" && agentId
      ? { type: "agent", agentId, userId: null }
      : null;
  }

  const userId = value.userId ?? value.user_id ?? value.participantId ?? value.principalId ?? null;
  return typeof userId === "string" && userId
    ? { type: "user", agentId: null, userId }
    : null;
}

function normalizeParticipant(input: unknown): ExecutionParticipant | null {
  if (typeof input === "string" && input.trim()) {
    return {
      id: randomUUID(),
      type: "agent",
      agentId: input.trim(),
      userId: null,
    };
  }
  if (!isRecord(input)) return null;

  const explicitAgentId = input.agentId ?? input.agent_id;
  const explicitUserId = input.userId ?? input.user_id;
  const type: PrincipalType = input.type === "user" || explicitUserId ? "user" : "agent";

  const principalId =
    type === "agent"
      ? explicitAgentId ?? input.participantId ?? input.principalId ?? (input.type === "agent" ? input.id : null)
      : explicitUserId ?? input.participantId ?? input.principalId ?? (input.type === "user" ? input.id : null);

  if (typeof principalId !== "string" || !principalId) return null;

  const id =
    typeof input.id === "string" && input.id && input.id !== principalId
      ? input.id
      : randomUUID();

  return type === "agent"
    ? { id, type, agentId: principalId, userId: null }
    : { id, type, agentId: null, userId: principalId };
}

function normalizeExecutionPolicy(input: unknown): ExecutionPolicy | null {
  if (input == null) return null;
  const raw = parseJsonObject(input);
  if (!raw) throw new Error("Invalid execution policy");

  const stages = Array.isArray(raw.stages) ? raw.stages : [];
  const normalizedStages: ExecutionStage[] = [];

  for (const rawStage of stages) {
    if (!isRecord(rawStage)) continue;
    const type = rawStage.type === "approval" ? "approval" : rawStage.type === "review" ? "review" : null;
    if (!type) continue;

    const participants = (Array.isArray(rawStage.participants) ? rawStage.participants : [])
      .map(normalizeParticipant)
      .filter((participant): participant is ExecutionParticipant => Boolean(participant));

    const deduped: ExecutionParticipant[] = [];
    const seen = new Set<string>();
    for (const participant of participants) {
      const key = principalKey(participant);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      deduped.push(participant);
    }

    if (deduped.length === 0) continue;
    normalizedStages.push({
      id: typeof rawStage.id === "string" && rawStage.id ? rawStage.id : randomUUID(),
      type,
      approvalsNeeded: 1,
      participants: deduped,
    });
  }

  if (normalizedStages.length === 0) return null;

  return {
    mode: raw.mode === "auto" ? "auto" : "normal",
    commentRequired: raw.commentRequired !== false,
    stages: normalizedStages,
  };
}

function parseExecutionPolicy(input: unknown): ExecutionPolicy | null {
  try {
    return normalizeExecutionPolicy(input);
  } catch {
    return null;
  }
}

function parseExecutionState(input: unknown): ExecutionState | null {
  const raw = parseJsonObject(input);
  if (!raw) return null;

  const status =
    raw.status === "pending" ||
    raw.status === "changes_requested" ||
    raw.status === "completed" ||
    raw.status === "idle"
      ? raw.status
      : "idle";
  const currentStageId =
    typeof raw.currentStageId === "string"
      ? raw.currentStageId
      : typeof raw.currentStage === "string"
        ? raw.currentStage
        : null;
  const completedStageIds = Array.isArray(raw.completedStageIds)
    ? raw.completedStageIds.filter((id): id is string => typeof id === "string")
    : Array.isArray(raw.completedStages)
      ? raw.completedStages.filter((id): id is string => typeof id === "string")
      : [];
  const lastDecisionOutcome =
    raw.lastDecisionOutcome === "approved" || raw.lastDecisionOutcome === "changes_requested"
      ? raw.lastDecisionOutcome
      : raw.lastDecision === "approved" || raw.lastDecision === "changes_requested"
        ? raw.lastDecision
        : null;

  return {
    status,
    currentStage: currentStageId,
    currentStageId,
    currentStageIndex: typeof raw.currentStageIndex === "number" ? raw.currentStageIndex : null,
    currentStageType:
      raw.currentStageType === "review" || raw.currentStageType === "approval"
        ? raw.currentStageType
        : null,
    currentParticipant: normalizePrincipal(raw.currentParticipant),
    returnAssignee: normalizePrincipal(raw.returnAssignee),
    completedStages: completedStageIds,
    completedStageIds,
    lastDecision: lastDecisionOutcome,
    lastDecisionId: typeof raw.lastDecisionId === "string" ? raw.lastDecisionId : null,
    lastDecisionOutcome,
    workflowRunId: typeof raw.workflowRunId === "string" ? raw.workflowRunId : null,
    currentApprovalId: typeof raw.currentApprovalId === "string" ? raw.currentApprovalId : null,
    approvalNodeId: typeof raw.approvalNodeId === "string" ? raw.approvalNodeId : null,
    approvalIteration: typeof raw.approvalIteration === "number" ? raw.approvalIteration : null,
  };
}

function stringifyJson(value: unknown): string | null {
  return value == null ? null : JSON.stringify(value);
}

function assigneePrincipal(issue: Record<string, any>): ExecutionPrincipal | null {
  const agentId = issue.agent_assignee_id ?? issue.agentAssigneeId ?? null;
  if (typeof agentId === "string" && agentId) {
    return { type: "agent", agentId, userId: null };
  }

  const userId = issue.human_assignee_id ?? issue.humanAssigneeId ?? null;
  if (typeof userId === "string" && userId) {
    return { type: "user", agentId: null, userId };
  }

  return null;
}

function actorPrincipal(actor?: ExecutionActor | null): ExecutionPrincipal | null {
  if (!actor) return null;
  if (actor.agentId) return { type: "agent", agentId: actor.agentId, userId: null };
  if (actor.userId) return { type: "user", agentId: null, userId: actor.userId };
  return null;
}

function stageParticipantPrincipal(participant: ExecutionParticipant): ExecutionPrincipal {
  return {
    type: participant.type,
    agentId: participant.agentId,
    userId: participant.userId,
  };
}

function patchForPrincipal(principal: ExecutionPrincipal | null) {
  return principal?.type === "agent"
    ? { agentAssigneeId: principal.agentId, humanAssigneeId: null }
    : principal?.type === "user"
      ? { agentAssigneeId: null, humanAssigneeId: principal.userId }
      : { agentAssigneeId: null, humanAssigneeId: null };
}

function stageHasParticipant(stage: ExecutionStage, principal: ExecutionPrincipal | null): boolean {
  if (!principal) return false;
  return stage.participants.some((participant) => principalsEqual(participant, principal));
}

function selectStageParticipant(
  stage: ExecutionStage,
  opts?: {
    preferred?: ExecutionPrincipal | null;
    exclude?: ExecutionPrincipal | null;
  },
): ExecutionPrincipal | null {
  const candidates = stage.participants
    .map(stageParticipantPrincipal)
    .filter((participant) => !principalsEqual(participant, opts?.exclude ?? null));

  if (opts?.preferred) {
    const preferred = candidates.find((candidate) => principalsEqual(candidate, opts.preferred ?? null));
    if (preferred) return preferred;
  }

  return candidates[0] ?? null;
}

function findStage(policy: ExecutionPolicy, state: ExecutionState | null): ExecutionStage | null {
  if (!state?.currentStageId) return null;
  return policy.stages.find((stage) => stage.id === state.currentStageId) ?? null;
}

function nextPendingStage(policy: ExecutionPolicy, state: ExecutionState | null): ExecutionStage | null {
  const completed = new Set(state?.completedStageIds ?? state?.completedStages ?? []);
  return policy.stages.find((stage) => !completed.has(stage.id)) ?? null;
}

function buildPendingState(input: {
  policy: ExecutionPolicy;
  previous: ExecutionState | null;
  stage: ExecutionStage;
  participant: ExecutionPrincipal;
  returnAssignee: ExecutionPrincipal | null;
  workflowRunId?: string | null;
  approvalNodeId?: string | null;
  approvalIteration?: number | null;
  approvalId?: string | null;
}): ExecutionState {
  const stageIndex = input.policy.stages.findIndex((stage) => stage.id === input.stage.id);
  const completedStageIds = input.previous?.completedStageIds ?? input.previous?.completedStages ?? [];
  return {
    status: "pending",
    currentStage: input.stage.id,
    currentStageId: input.stage.id,
    currentStageIndex: stageIndex >= 0 ? stageIndex : null,
    currentStageType: input.stage.type,
    currentParticipant: input.participant,
    returnAssignee: input.returnAssignee,
    completedStages: completedStageIds,
    completedStageIds,
    lastDecision: input.previous?.lastDecisionOutcome ?? input.previous?.lastDecision ?? null,
    lastDecisionId: input.previous?.lastDecisionId ?? null,
    lastDecisionOutcome: input.previous?.lastDecisionOutcome ?? input.previous?.lastDecision ?? null,
    workflowRunId: input.workflowRunId ?? input.previous?.workflowRunId ?? null,
    currentApprovalId: input.approvalId ?? null,
    approvalNodeId: input.approvalNodeId ?? null,
    approvalIteration: input.approvalIteration ?? null,
  };
}

function buildCompletedState(
  previous: ExecutionState,
  stage: ExecutionStage,
  decisionId: string,
): ExecutionState {
  const completedStageIds = Array.from(new Set([...(previous.completedStageIds ?? []), stage.id]));
  return {
    ...previous,
    status: "completed",
    currentStage: null,
    currentStageId: null,
    currentStageIndex: null,
    currentStageType: null,
    currentParticipant: null,
    completedStages: completedStageIds,
    completedStageIds,
    lastDecision: "approved",
    lastDecisionId: decisionId,
    lastDecisionOutcome: "approved",
    currentApprovalId: null,
    approvalNodeId: null,
    approvalIteration: null,
  };
}

function buildChangesRequestedState(
  previous: ExecutionState,
  stage: ExecutionStage,
  decisionId: string,
): ExecutionState {
  return {
    ...previous,
    status: "changes_requested",
    currentStage: stage.id,
    currentStageId: stage.id,
    currentStageType: stage.type,
    lastDecision: "changes_requested",
    lastDecisionId: decisionId,
    lastDecisionOutcome: "changes_requested",
    currentApprovalId: null,
    approvalNodeId: null,
    approvalIteration: null,
  };
}

function principalTypeAndId(principal: ExecutionPrincipal | null) {
  if (!principal) return { participantType: null, participantId: null };
  return principal.type === "agent"
    ? { participantType: "agent" as const, participantId: principal.agentId }
    : { participantType: "user" as const, participantId: principal.userId };
}

function updateIssueFields(companyId: string, id: string, data: Record<string, any>) {
  const now = nowEpoch();
  if ("executionPolicy" in data && isRecord(data.executionPolicy)) {
    data.executionPolicy = stringifyJson(data.executionPolicy);
  }
  if ("executionState" in data && isRecord(data.executionState)) {
    data.executionState = stringifyJson(data.executionState);
  }

  const { clause, params } = buildSetClause(data, [
    "status",
    "agentAssigneeId",
    "humanAssigneeId",
    "checkoutRunId",
    "executionRunId",
    "executionLockAt",
    "executionPolicy",
    "executionState",
    "completedAt",
    "startedAt",
  ]);
  if (!clause) return;
  db()
    .prepare(`UPDATE issues SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
    .run(...params, now, id, companyId);
}

function logExecutionActivity(input: {
  companyId: string;
  issueId: string;
  action: string;
  actor?: ExecutionActor | null;
  details?: Record<string, unknown>;
}) {
  db()
    .prepare(
      `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, ?, 'issue', ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      input.companyId,
      input.actor?.actorType ?? "system",
      input.actor?.actorId ?? input.actor?.agentId ?? input.actor?.userId ?? null,
      input.action,
      input.issueId,
      JSON.stringify(input.details ?? {}),
      nowEpoch(),
    );
}

function enqueueExecutionWakeup(input: {
  companyId: string;
  issueId: string;
  principal: ExecutionPrincipal | null;
  reason: string;
  actor?: ExecutionActor | null;
  payload?: Record<string, unknown>;
}) {
  if (input.principal?.type !== "agent" || !input.principal.agentId) return null;

  const id = randomUUID();
  const now = nowEpoch();
  db()
    .prepare(
      `INSERT INTO wakeup_requests (id, company_id, agent_id, source, trigger_detail, reason, payload, requested_by_type, requested_by_id, idempotency_key, status, created_at, updated_at)
       VALUES (?, ?, ?, 'assignment', 'system', ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .run(
      id,
      input.companyId,
      input.principal.agentId,
      input.reason,
      JSON.stringify({
        issueId: input.issueId,
        source: "issue.execution_policy",
        ...(input.payload ?? {}),
      }),
      input.actor?.actorType ?? "system",
      input.actor?.actorId ?? input.actor?.agentId ?? input.actor?.userId ?? "system",
      `execution:${input.issueId}:${input.reason}:${randomUUID()}`,
      now,
      now,
    );

  return id;
}

function tableColumns(table: string): Set<string> {
  const rows = db().prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(rows.map((row) => row.name));
}

function insertExecutionDecision(input: {
  companyId: string;
  issueId: string;
  stage: ExecutionStage;
  stageIndex: number;
  actor: ExecutionPrincipal;
  outcome: ExecutionOutcome;
  note: string;
  runId?: string | null;
}) {
  const id = randomUUID();
  const now = nowEpoch();
  const columns = tableColumns("execution_decisions");

  if (columns.has("stage_id")) {
    db()
      .prepare(
        `INSERT INTO execution_decisions (id, company_id, issue_id, stage_id, stage_type, actor_agent_id, actor_user_id, outcome, body, created_by_run_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.companyId,
        input.issueId,
        input.stage.id,
        input.stage.type,
        input.actor.type === "agent" ? input.actor.agentId : null,
        input.actor.type === "user" ? input.actor.userId : null,
        input.outcome,
        input.note,
        input.runId ?? null,
        now,
        now,
      );
  } else {
    const { participantType, participantId } = principalTypeAndId(input.actor);
    db()
      .prepare(
        `INSERT INTO execution_decisions (id, company_id, issue_id, stage_index, participant_type, participant_id, decision, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.companyId,
        input.issueId,
        input.stageIndex,
        participantType,
        participantId,
        input.outcome,
        input.note,
        now,
      );
  }

  return id;
}

function ensureStageApproval(input: {
  companyId: string;
  issue: Record<string, any>;
  stage: ExecutionStage;
  state: ExecutionState;
  actor?: ExecutionActor | null;
}) {
  if (input.stage.type !== "approval") return input.state.currentApprovalId ?? null;
  if (input.state.currentApprovalId) {
    const existing = db()
      .prepare("SELECT id FROM approvals WHERE id = ? AND company_id = ?")
      .get(input.state.currentApprovalId, input.companyId);
    if (existing) return input.state.currentApprovalId;
  }

  const id = randomUUID();
  const now = nowEpoch();
  const identifier = input.issue.identifier ?? input.issue.id;
  db()
    .prepare(
      `INSERT INTO approvals (id, company_id, type, title, description, payload, requester_id, requester_type, status, linked_issue_id, created_at, updated_at)
       VALUES (?, ?, 'issue_execution_approval', ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(
      id,
      input.companyId,
      `Approve ${identifier}: ${input.issue.title}`,
      `Execution policy approval for ${identifier}`,
      JSON.stringify(redactSensitiveFields({
        issueId: input.issue.id,
        stageId: input.stage.id,
        stageType: input.stage.type,
        participant: input.state.currentParticipant,
      })),
      input.actor?.actorId ?? input.actor?.agentId ?? input.actor?.userId ?? "system",
      input.actor?.actorType ?? "system",
      input.issue.id,
      now,
      now,
    );

  logExecutionActivity({
    companyId: input.companyId,
    issueId: input.issue.id,
    action: "issue.execution_approval_created",
    actor: input.actor,
    details: { approvalId: id, stageId: input.stage.id },
  });

  return id;
}

function updateApprovalDecision(approvalId: string | null | undefined, outcome: ExecutionOutcome, note: string, actor?: ExecutionActor | null) {
  if (!approvalId) return;
  const status = outcome === "approved" ? "approved" : "revision_requested";
  const now = nowEpoch();
  db()
    .prepare(
      "UPDATE approvals SET status = ?, decision_note = ?, decision_user_id = ?, decision_at = ?, updated_at = ? WHERE id = ?",
    )
    .run(status, note, actor?.userId ?? actor?.actorId ?? actor?.agentId ?? null, now, now, approvalId);
}

function snapshotFromState(policy: ExecutionPolicy | null, state: ExecutionState | null): StageSnapshot {
  if (!policy || !state) {
    return {
      terminal: true,
      status: "none",
      stageId: null,
      stageIndex: null,
      stageType: null,
      participantType: null,
      participantId: null,
      approvalId: null,
      approvalNodeId: null,
      approvalIteration: null,
    };
  }

  const { participantType, participantId } = principalTypeAndId(state.currentParticipant);
  return {
    terminal: state.status !== "pending",
    status: state.status,
    stageId: state.currentStageId,
    stageIndex: state.currentStageIndex,
    stageType: state.currentStageType,
    participantType,
    participantId,
    approvalId: state.currentApprovalId ?? null,
    approvalNodeId: state.approvalNodeId ?? null,
    approvalIteration: state.approvalIteration ?? null,
  };
}

export const issueService = {
  /** List issues for a company. */
  list(
    companyId: string,
    filters?: {
      status?: string;
      assignee?: string;
      project?: string;
      parent?: string;
      search?: string;
    },
  ) {
    let sql = "SELECT * FROM issues WHERE company_id = ?";
    const params: any[] = [companyId];

    if (filters?.status) {
      sql += " AND status = ?";
      params.push(filters.status);
    }
    if (filters?.assignee) {
      sql += " AND agent_assignee_id = ?";
      params.push(filters.assignee);
    }
    if (filters?.project) {
      sql += " AND project_id = ?";
      params.push(filters.project);
    }
    if (filters?.parent) {
      sql += " AND parent_id = ?";
      params.push(filters.parent);
    }
    if (filters?.search) {
      sql += " AND (title LIKE ? OR description LIKE ? OR identifier LIKE ?)";
      const term = `%${filters.search}%`;
      params.push(term, term, term);
    }

    sql += " ORDER BY created_at DESC";
    const rows = db().prepare(sql).all(...params) as Record<string, any>[];
    return rows.map(hydrateIssue);
  },

  /** Fetch an issue by id for a company. */
  getById(companyId: string, id: string) {
    const row = db()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!row) return null;

    const issue = hydrateIssue(row);

    // Attach labels
    const labelRows = db()
      .prepare(
        `SELECT l.* FROM labels l
         JOIN issue_labels il ON il.label_id = l.id
         WHERE il.issue_id = ?`,
      )
      .all(id) as Record<string, any>[];
    issue.labels = toCamelArray(labelRows);

    return issue;
  },

  /** Create an issue for a company. */
  create(
    companyId: string,
    data: {
      title: string;
      description?: string;
      status?: string;
      priority?: string;
      projectId?: string;
      projectWorkspaceId?: string;
      goalId?: string;
      parentId?: string;
      agentAssigneeId?: string;
      humanAssigneeId?: string;
      creatorType?: string;
      creatorId?: string;
      originKind?: string;
      originId?: string;
      originRunId?: string;
      requestDepth?: number;
      billingCode?: string;
      executionPolicy?: unknown;
      executionWorkspaceId?: string;
      executionWorkspacePreference?: string;
      inheritExecutionWorkspaceFromIssueId?: string;
    },
  ) {
    const id = randomUUID();
    const now = nowEpoch();
    const inheritanceSourceId = data.inheritExecutionWorkspaceFromIssueId ?? data.parentId ?? null;
    const inheritedWorkspace = inheritanceSourceId
      ? (db()
          .prepare(
            `SELECT
              project_id,
              project_workspace_id,
              execution_workspace_id,
              execution_workspace_preference
             FROM issues
             WHERE id = ? AND company_id = ?`,
          )
          .get(inheritanceSourceId, companyId) as
          | {
              project_id: string | null;
              project_workspace_id: string | null;
              execution_workspace_id: string | null;
              execution_workspace_preference: string | null;
            }
          | undefined)
      : undefined;

    const projectId = data.projectId ?? inheritedWorkspace?.project_id ?? null;
    const projectWorkspaceId =
      data.projectWorkspaceId ?? inheritedWorkspace?.project_workspace_id ?? null;
    const executionWorkspaceId =
      data.executionWorkspaceId ?? inheritedWorkspace?.execution_workspace_id ?? null;
    const executionWorkspacePreference =
      data.executionWorkspacePreference ??
      inheritedWorkspace?.execution_workspace_preference ??
      null;

    const agentAssigneeId = data.agentAssigneeId ?? null;
    const humanAssigneeId = data.humanAssigneeId ?? null;

    assertSingleAssignee(agentAssigneeId, humanAssigneeId);
    validateIssueCompanyBoundary(companyId, {
      projectId,
      projectWorkspaceId,
      goalId: data.goalId ?? null,
      parentId: data.parentId ?? null,
      agentAssigneeId,
      humanAssigneeId,
    });

    const resolvedGoalId = resolveIssueGoalId(companyId, data.goalId ?? null, projectId);

    // Generate issue number using atomic increment on company
    const counterRow = db()
      .prepare(
        "UPDATE companies SET issue_counter = issue_counter + 1, updated_at = ? WHERE id = ? RETURNING issue_counter, issue_prefix",
      )
      .get(now, companyId) as { issue_counter: number; issue_prefix: string } | undefined;

    if (!counterRow) throw new Error(`Company not found: ${companyId}`);

    const issueNumber = counterRow.issue_counter;
    const identifier = `${counterRow.issue_prefix}-${issueNumber}`;

    // Build ancestors array if parent
    let ancestors: string[] = [];
    if (data.parentId) {
      const parent = db()
        .prepare("SELECT ancestors FROM issues WHERE id = ? AND company_id = ?")
        .get(data.parentId, companyId) as { ancestors: string } | undefined;
      if (parent) {
        const parentAncestors = parseJson(parent.ancestors) ?? [];
        ancestors = [...parentAncestors, data.parentId];
      }
    }

    // Set started_at if status is in_progress
    const status = data.status ?? "backlog";
    let startedAt: number | null = null;
    let completedAt: number | null = null;
    let cancelledAt: number | null = null;

    assertInProgressHasAssignee(status, agentAssigneeId, humanAssigneeId);

    if (status === "in_progress") {
      startedAt = now;
    } else if (status === "done") {
      completedAt = now;
    } else if (status === "cancelled") {
      cancelledAt = now;
    }

    db()
      .prepare(
        `INSERT INTO issues (id, company_id, project_id, project_workspace_id, goal_id, parent_id, ancestors,
         title, description, status, priority, agent_assignee_id, human_assignee_id,
         creator_type, creator_id, issue_number, identifier, origin_kind, origin_id, origin_run_id,
         request_depth, billing_code, execution_policy, execution_workspace_id, execution_workspace_preference,
         started_at, completed_at, cancelled_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        projectId,
        projectWorkspaceId,
        resolvedGoalId,
        data.parentId ?? null,
        JSON.stringify(ancestors),
        data.title,
        data.description ?? null,
        status,
        data.priority ?? "medium",
        agentAssigneeId,
        humanAssigneeId,
        data.creatorType ?? null,
        data.creatorId ?? null,
        issueNumber,
        identifier,
        data.originKind ?? "manual",
        data.originId ?? null,
        data.originRunId ?? null,
        data.requestDepth ?? 0,
        data.billingCode ?? null,
        stringifyJson(normalizeExecutionPolicy(data.executionPolicy)),
        executionWorkspaceId,
        executionWorkspacePreference,
        startedAt,
        completedAt,
        cancelledAt,
        now,
        now,
      );

    return this.getById(companyId, id);
  },

  /** Update an issue for a company. */
  update(companyId: string, id: string, data: Record<string, any>) {
    const now = nowEpoch();

    // Fetch current issue for status transition logic
    const current = db()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!current) return null;

    const nextProjectId = "projectId" in data ? data.projectId ?? null : current.project_id ?? null;
    const nextProjectWorkspaceId =
      "projectWorkspaceId" in data ? data.projectWorkspaceId ?? null : current.project_workspace_id ?? null;
    const nextParentId = "parentId" in data ? data.parentId ?? null : current.parent_id ?? null;
    const nextAgentAssignee = "agentAssigneeId" in data ? data.agentAssigneeId ?? null : current.agent_assignee_id ?? null;
    const nextHumanAssignee =
      "humanAssigneeId" in data ? data.humanAssigneeId ?? null : current.human_assignee_id ?? null;
    let nextGoalId = "goalId" in data ? data.goalId ?? null : current.goal_id ?? null;

    assertSingleAssignee(nextAgentAssignee, nextHumanAssignee);
    validateIssueCompanyBoundary(companyId, {
      projectId: nextProjectId,
      projectWorkspaceId: nextProjectWorkspaceId,
      goalId: nextGoalId,
      parentId: nextParentId,
      agentAssigneeId: nextAgentAssignee,
      humanAssigneeId: nextHumanAssignee,
    });

    if (!nextGoalId) {
      nextGoalId = resolveIssueGoalId(companyId, null, nextProjectId);
      if (nextGoalId !== current.goal_id) {
        data.goalId = nextGoalId;
      }
    }

    const nextStatus = data.status ?? current.status;
    assertInProgressHasAssignee(nextStatus, nextAgentAssignee, nextHumanAssignee);

    // Status transition timestamps
    if (data.status && data.status !== current.status) {
      if (data.status === "in_progress" && !current.started_at) {
        data.startedAt = now;
      }
      if (data.status === "done" && !current.completed_at) {
        data.completedAt = now;
      }
      if (data.status === "cancelled" && !current.cancelled_at) {
        data.cancelledAt = now;
      }
    }

    const assigneeChanged =
      nextAgentAssignee !== (current.agent_assignee_id ?? null) ||
      nextHumanAssignee !== (current.human_assignee_id ?? null);
    const leavingInProgress = current.status === "in_progress" && nextStatus !== "in_progress";
    if (assigneeChanged || leavingInProgress) {
      data.checkoutRunId = null;
      data.executionRunId = null;
      data.executionLockAt = null;
      data.executionAgentKey = null;
    }

    // Serialize JSON fields
    if ("ancestors" in data && Array.isArray(data.ancestors)) {
      data.ancestors = JSON.stringify(data.ancestors);
    }
    if ("assigneeRuntimeOverrides" in data && typeof data.assigneeRuntimeOverrides === "object") {
      data.assigneeRuntimeOverrides = JSON.stringify(data.assigneeRuntimeOverrides);
    }
    if ("executionPolicy" in data) {
      data.executionPolicy = stringifyJson(normalizeExecutionPolicy(data.executionPolicy));
    }
    if ("executionState" in data && typeof data.executionState === "object") {
      data.executionState = stringifyJson(data.executionState);
    }

    const { clause, params } = buildSetClause(data, [
      "title",
      "description",
      "status",
      "priority",
      "projectId",
      "projectWorkspaceId",
      "goalId",
      "parentId",
      "ancestors",
      "agentAssigneeId",
      "humanAssigneeId",
      "checkoutRunId",
      "executionRunId",
      "executionAgentKey",
      "executionLockAt",
      "billingCode",
      "assigneeRuntimeOverrides",
      "executionPolicy",
      "executionState",
      "executionWorkspaceId",
      "executionWorkspacePreference",
      "startedAt",
      "completedAt",
      "cancelledAt",
      "hiddenAt",
    ]);
    if (!clause) return this.getById(companyId, id);

    db()
      .prepare(`UPDATE issues SET ${clause}, updated_at = ? WHERE id = ? AND company_id = ?`)
      .run(...params, now, id, companyId);

    return this.getById(companyId, id);
  },

  normalizeExecutionPolicy,

  parseExecutionPolicy,

  parseExecutionState,

  /** Fetch the execution policy for an issue. */
  getExecutionPolicy(companyId: string, id: string) {
    const issue = this.getById(companyId, id);
    if (!issue) return null;
    return {
      issueId: id,
      executionPolicy: parseExecutionPolicy(issue.executionPolicy),
      executionState: parseExecutionState(issue.executionState),
    };
  },

  /** Update the execution policy for an issue. */
  updateExecutionPolicy(
    companyId: string,
    id: string,
    policyInput: unknown,
    actor?: ExecutionActor | null,
  ) {
    const issue = db()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!issue) return null;

    const policy = normalizeExecutionPolicy(policyInput);
    const state = parseExecutionState(issue.execution_state);
    const patch: Record<string, any> = {
      executionPolicy: policy,
    };

    if (!policy && state) {
      patch.executionState = null;
      if (issue.status === "in_review" && state.returnAssignee) {
        patch.status = "in_progress";
        Object.assign(patch, patchForPrincipal(state.returnAssignee));
      }
    }

    updateIssueFields(companyId, id, patch);
    logExecutionActivity({
      companyId,
      issueId: id,
      action: "issue.execution_policy_updated",
      actor,
      details: {
        mode: policy?.mode ?? null,
        stageCount: policy?.stages.length ?? 0,
      },
    });

    return this.getById(companyId, id);
  },

  /** Start execution policy handling for an issue. */
  startExecutionPolicy(
    companyId: string,
    id: string,
    opts?: {
      workflowRunId?: string | null;
      actor?: ExecutionActor | null;
      preferredParticipant?: ExecutionPrincipal | null;
      approvalNodeId?: string | null;
      approvalIteration?: number | null;
    },
  ) {
    const issue = db()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!issue) return null;

    const policy = parseExecutionPolicy(issue.execution_policy);
    if (!policy) {
      return { started: false, terminal: true, issue: this.getById(companyId, id), snapshot: snapshotFromState(null, null) };
    }

    const previousState = parseExecutionState(issue.execution_state);
    if (previousState?.status === "pending") {
      let nextState = previousState;
      const stage = findStage(policy, previousState);
      if (stage) {
        const approvalId = ensureStageApproval({
          companyId,
          issue,
          stage,
          state: nextState,
          actor: opts?.actor,
        });
        if (
          nextState.workflowRunId !== (opts?.workflowRunId ?? nextState.workflowRunId ?? null) ||
          nextState.currentApprovalId !== approvalId ||
          nextState.approvalNodeId !== (opts?.approvalNodeId ?? nextState.approvalNodeId ?? null) ||
          nextState.approvalIteration !== (opts?.approvalIteration ?? nextState.approvalIteration ?? null)
        ) {
          nextState = {
            ...nextState,
            workflowRunId: opts?.workflowRunId ?? nextState.workflowRunId ?? null,
            currentApprovalId: approvalId,
            approvalNodeId: opts?.approvalNodeId ?? nextState.approvalNodeId ?? null,
            approvalIteration: opts?.approvalIteration ?? nextState.approvalIteration ?? null,
          };
          updateIssueFields(companyId, id, { executionState: nextState });
        }
      }
      return {
        started: false,
        terminal: false,
        issue: this.getById(companyId, id),
        snapshot: snapshotFromState(policy, nextState),
      };
    }

    if (previousState?.status === "completed") {
      return {
        started: false,
        terminal: true,
        issue: this.getById(companyId, id),
        snapshot: snapshotFromState(policy, previousState),
      };
    }

    const stage =
      previousState?.status === "changes_requested"
        ? findStage(policy, previousState) ?? nextPendingStage(policy, previousState)
        : nextPendingStage(policy, previousState);
    if (!stage) {
      return {
        started: false,
        terminal: true,
        issue: this.getById(companyId, id),
        snapshot: snapshotFromState(policy, previousState),
      };
    }

    const returnAssignee = previousState?.returnAssignee ?? assigneePrincipal(issue);
    const participant = selectStageParticipant(stage, {
      preferred:
        previousState?.status === "changes_requested"
          ? previousState.currentParticipant ?? opts?.preferredParticipant ?? null
          : opts?.preferredParticipant ?? null,
      exclude: returnAssignee,
    });
    if (!participant) {
      throw new Error(`No eligible ${stage.type} participant is configured for this issue`);
    }

    let state = buildPendingState({
      policy,
      previous: previousState,
      stage,
      participant,
      returnAssignee,
      workflowRunId: opts?.workflowRunId ?? previousState?.workflowRunId ?? null,
      approvalNodeId: opts?.approvalNodeId ?? null,
      approvalIteration: opts?.approvalIteration ?? null,
    });
    const approvalId = ensureStageApproval({
      companyId,
      issue,
      stage,
      state,
      actor: opts?.actor,
    });
    state = { ...state, currentApprovalId: approvalId };

    updateIssueFields(companyId, id, {
      status: "in_review",
      ...patchForPrincipal(participant),
      checkoutRunId: null,
      executionRunId: opts?.workflowRunId ?? null,
      executionLockAt: null,
      executionState: state,
    });

    const reason = stage.type === "approval" ? "execution_approval_requested" : "execution_review_requested";
    enqueueExecutionWakeup({
      companyId,
      issueId: id,
      principal: participant,
      reason,
      actor: opts?.actor,
      payload: {
        stageId: stage.id,
        stageType: stage.type,
        workflowRunId: opts?.workflowRunId ?? null,
      },
    });
    logExecutionActivity({
      companyId,
      issueId: id,
      action: "issue.execution_stage_started",
      actor: opts?.actor,
      details: {
        stageId: stage.id,
        stageType: stage.type,
        participant,
        workflowRunId: opts?.workflowRunId ?? null,
      },
    });

    return {
      started: true,
      terminal: false,
      issue: this.getById(companyId, id),
      snapshot: snapshotFromState(policy, state),
    };
  },

  /** Prepare the next execution policy stage for an issue. */
  prepareExecutionPolicyStage(
    companyId: string,
    id: string,
    opts?: {
      workflowRunId?: string | null;
      approvalNodeId?: string | null;
      approvalIteration?: number | null;
      actor?: ExecutionActor | null;
    },
  ) {
    const started = this.startExecutionPolicy(companyId, id, opts);
    if (!started) return null;

    const issue = db()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!issue) return null;

    const policy = parseExecutionPolicy(issue.execution_policy);
    let state = parseExecutionState(issue.execution_state);
    const stage = policy ? findStage(policy, state) : null;

    if (policy && state?.status === "pending" && stage) {
      const approvalId = ensureStageApproval({
        companyId,
        issue,
        stage,
        state,
        actor: opts?.actor,
      });
      const nextState = {
        ...state,
        workflowRunId: opts?.workflowRunId ?? state.workflowRunId ?? null,
        currentApprovalId: approvalId,
        approvalNodeId: opts?.approvalNodeId ?? state.approvalNodeId ?? null,
        approvalIteration: opts?.approvalIteration ?? state.approvalIteration ?? null,
      };
      if (JSON.stringify(nextState) !== JSON.stringify(state)) {
        updateIssueFields(companyId, id, { executionState: nextState });
        state = nextState;
      }
    }

    return snapshotFromState(policy, state);
  },

  /** Record an execution policy decision for an issue. */
  recordExecutionDecision(
    companyId: string,
    id: string,
    data: {
      outcome: ExecutionOutcome;
      note: string;
      actor?: ExecutionActor | null;
      allowBoardOverride?: boolean;
    },
  ) {
    const note = data.note?.trim();
    if (!note) throw new Error("Execution decisions require a note");

    const issue = db()
      .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!issue) return null;

    const policy = parseExecutionPolicy(issue.execution_policy);
    const state = parseExecutionState(issue.execution_state);
    if (!policy || !state || state.status !== "pending") {
      throw new Error("Issue does not have a pending execution stage");
    }

    const stage = findStage(policy, state);
    if (!stage) throw new Error("Current execution stage is no longer configured");
    if (!state.currentParticipant || !stageHasParticipant(stage, state.currentParticipant)) {
      throw new Error("Current execution participant is no longer configured");
    }

    const actor = actorPrincipal(data.actor) ?? state.currentParticipant;
    if (
      !data.allowBoardOverride &&
      !principalsEqual(actor, state.currentParticipant)
    ) {
      throw new Error("Only the active reviewer or approver can decide this execution stage");
    }

    const stageIndex = state.currentStageIndex ?? policy.stages.findIndex((candidate) => candidate.id === stage.id);
    const decisionId = insertExecutionDecision({
      companyId,
      issueId: id,
      stage,
      stageIndex: stageIndex >= 0 ? stageIndex : 0,
      actor,
      outcome: data.outcome,
      note,
      runId: data.actor?.runId ?? null,
    });

    updateApprovalDecision(state.currentApprovalId, data.outcome, note, data.actor);

    if (data.outcome === "changes_requested") {
      if (!state.returnAssignee) throw new Error("This execution stage has no return assignee");
      const nextState = buildChangesRequestedState(state, stage, decisionId);
      updateIssueFields(companyId, id, {
        status: "in_progress",
        ...patchForPrincipal(state.returnAssignee),
        checkoutRunId: null,
        executionRunId: null,
        executionLockAt: null,
        executionState: nextState,
      });
      enqueueExecutionWakeup({
        companyId,
        issueId: id,
        principal: state.returnAssignee,
        reason: "execution_changes_requested",
        actor: data.actor,
        payload: {
          stageId: stage.id,
          stageType: stage.type,
          decisionId,
        },
      });
      logExecutionActivity({
        companyId,
        issueId: id,
        action: "issue.execution_changes_requested",
        actor: data.actor,
        details: { stageId: stage.id, stageType: stage.type, decisionId, note },
      });
      return {
        decisionId,
        terminal: true,
        issue: this.getById(companyId, id),
        snapshot: snapshotFromState(policy, nextState),
      };
    }

    const completedStageIds = Array.from(new Set([...(state.completedStageIds ?? []), stage.id]));
    const approvedState: ExecutionState = {
      ...state,
      completedStages: completedStageIds,
      completedStageIds,
      lastDecision: "approved",
      lastDecisionId: decisionId,
      lastDecisionOutcome: "approved",
      currentApprovalId: null,
      approvalNodeId: null,
      approvalIteration: null,
    };
    const nextStage = nextPendingStage(policy, approvedState);

    if (!nextStage) {
      const completedState = buildCompletedState(state, stage, decisionId);
      updateIssueFields(companyId, id, {
        status: "done",
        completedAt: nowEpoch(),
        checkoutRunId: null,
        executionRunId: null,
        executionLockAt: null,
        executionState: completedState,
      });
      logExecutionActivity({
        companyId,
        issueId: id,
        action: "issue.execution_policy_completed",
        actor: data.actor,
        details: { stageId: stage.id, stageType: stage.type, decisionId },
      });
      return {
        decisionId,
        terminal: true,
        issue: this.getById(companyId, id),
        snapshot: snapshotFromState(policy, completedState),
      };
    }

    const participant = selectStageParticipant(nextStage, {
      exclude: state.returnAssignee,
    });
    if (!participant) {
      throw new Error(`No eligible ${nextStage.type} participant is configured for this issue`);
    }

    let nextState = buildPendingState({
      policy,
      previous: approvedState,
      stage: nextStage,
      participant,
      returnAssignee: state.returnAssignee,
      workflowRunId: state.workflowRunId ?? null,
    });
    const approvalId = ensureStageApproval({
      companyId,
      issue,
      stage: nextStage,
      state: nextState,
      actor: data.actor,
    });
    nextState = { ...nextState, currentApprovalId: approvalId };

    updateIssueFields(companyId, id, {
      status: "in_review",
      ...patchForPrincipal(participant),
      checkoutRunId: null,
      executionRunId: state.workflowRunId ?? null,
      executionLockAt: null,
      executionState: nextState,
    });

    const reason = nextStage.type === "approval" ? "execution_approval_requested" : "execution_review_requested";
    enqueueExecutionWakeup({
      companyId,
      issueId: id,
      principal: participant,
      reason,
      actor: data.actor,
      payload: {
        stageId: nextStage.id,
        stageType: nextStage.type,
        decisionId,
      },
    });
    logExecutionActivity({
      companyId,
      issueId: id,
      action: "issue.execution_stage_advanced",
      actor: data.actor,
      details: {
        decisionId,
        completedStageId: stage.id,
        nextStageId: nextStage.id,
        nextStageType: nextStage.type,
        participant,
      },
    });

    return {
      decisionId,
      terminal: false,
      issue: this.getById(companyId, id),
      snapshot: snapshotFromState(policy, nextState),
    };
  },

  /** Delete an issue for a company. */
  delete(companyId: string, id: string) {
    db().prepare("DELETE FROM issues WHERE id = ? AND company_id = ?").run(id, companyId);
  },

  /** Checkout an issue for an agent run. */
  checkout(
    companyId: string,
    id: string,
    agentId: string,
    runId: string,
    options: {
      expectedStatuses?: string[];
      executionAgentKey?: string | null;
      staleAfterSeconds?: number;
    } = {},
  ) {
    const now = nowEpoch();
    const expectedStatuses = options.expectedStatuses?.length
      ? [...new Set(options.expectedStatuses)]
      : ["backlog", "todo", "in_progress"];
    const staleAfterSeconds = options.staleAfterSeconds ?? 15 * 60;

    // Use a transaction for atomicity
    const txn = db().transaction(() => {
      const conflict = (
        code: string,
        reason: string,
        snapshot: Record<string, any>,
      ) => ({
        success: false as const,
        code,
        reason,
        currentStatus: snapshot.status,
        currentAgent: snapshot.agent_assignee_id,
        currentRun: snapshot.checkout_run_id,
        currentExecutionRun: snapshot.execution_run_id,
      });

      const agent = db()
        .prepare("SELECT id, status FROM agents WHERE id = ? AND company_id = ?")
        .get(agentId, companyId) as { id: string; status: string } | undefined;
      if (!agent) {
        return { success: false, code: "AGENT_NOT_FOUND", reason: "Agent not found" };
      }
      if (agent.status !== "active") {
        return {
          success: false,
          code: "AGENT_INACTIVE",
          reason: `Agent status is "${agent.status}", must be "active"`,
        };
      }

      const issue = db()
        .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
        .get(id, companyId) as Record<string, any> | undefined;

      if (!issue) {
        return { success: false, code: "NOT_FOUND", reason: "Issue not found" };
      }

      if (!expectedStatuses.includes(issue.status)) {
        return conflict(
          "INVALID_STATE",
          `Issue status is "${issue.status}", expected one of: ${expectedStatuses.join(", ")}`,
          issue,
        );
      }

      const sameRun = issue.checkout_run_id === runId;
      const assignedToAnotherAgent = issue.agent_assignee_id && issue.agent_assignee_id !== agentId;
      if (sameRun && assignedToAnotherAgent) {
        return conflict(
          "ASSIGNEE_CONFLICT",
          "Issue is already checked out by this run for a different agent",
          issue,
        );
      }

      if (sameRun) {
        const result = db()
          .prepare(
            `UPDATE issues SET
             agent_assignee_id = ?,
             human_assignee_id = NULL,
             execution_run_id = ?,
             execution_agent_key = ?,
             execution_lock_at = COALESCE(execution_lock_at, ?),
             status = 'in_progress',
             started_at = COALESCE(started_at, ?),
             updated_at = ?
             WHERE id = ? AND company_id = ? AND checkout_run_id = ?`,
          )
          .run(agentId, runId, options.executionAgentKey ?? agentId, now, now, now, id, companyId, runId);
        if (Number(result.changes ?? 0) === 0) {
          const latest = db()
            .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
            .get(id, companyId) as Record<string, any> | undefined;
          return conflict("ALREADY_CHECKED_OUT", "Issue lock changed during checkout", latest ?? issue);
        }
        return { success: true, idempotent: true };
      }

      if (issue.checkout_run_id) {
        const canAdopt = canAdoptStaleCheckoutLock(
          companyId,
          issue.checkout_run_id,
          Number(issue.execution_lock_at ?? 0),
          now,
          staleAfterSeconds,
        );
        if (!canAdopt) {
          return conflict("ALREADY_CHECKED_OUT", "Issue is locked by another run", issue);
        }

        const result = db()
          .prepare(
            `UPDATE issues SET
             agent_assignee_id = ?,
             human_assignee_id = NULL,
             checkout_run_id = ?,
             execution_run_id = ?,
             execution_agent_key = ?,
             execution_lock_at = ?,
             status = 'in_progress',
             started_at = COALESCE(started_at, ?),
             updated_at = ?
             WHERE id = ? AND company_id = ? AND checkout_run_id = ? AND COALESCE(execution_lock_at, 0) = ?`,
          )
          .run(
            agentId,
            runId,
            runId,
            options.executionAgentKey ?? agentId,
            now,
            now,
            now,
            id,
            companyId,
            issue.checkout_run_id,
            Number(issue.execution_lock_at ?? 0),
          );
        if (Number(result.changes ?? 0) === 0) {
          const latest = db()
            .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
            .get(id, companyId) as Record<string, any> | undefined;
          return conflict("ALREADY_CHECKED_OUT", "Issue lock changed during checkout", latest ?? issue);
        }
        return { success: true };
      }

      if (assignedToAnotherAgent) {
        return conflict("ASSIGNEE_CONFLICT", "Issue is assigned to another agent", issue);
      }

      const result = db()
        .prepare(
          `UPDATE issues SET
           agent_assignee_id = ?,
           human_assignee_id = NULL,
           checkout_run_id = ?,
           execution_run_id = ?,
           execution_agent_key = ?,
           execution_lock_at = ?,
           status = 'in_progress',
           started_at = COALESCE(started_at, ?),
           updated_at = ?
           WHERE id = ? AND company_id = ? AND checkout_run_id IS NULL`,
        )
        .run(agentId, runId, runId, options.executionAgentKey ?? agentId, now, now, now, id, companyId);
      if (Number(result.changes ?? 0) === 0) {
        const latest = db()
          .prepare("SELECT * FROM issues WHERE id = ? AND company_id = ?")
          .get(id, companyId) as Record<string, any> | undefined;
        return conflict("ALREADY_CHECKED_OUT", "Issue lock changed during checkout", latest ?? issue);
      }

      return { success: true };
    });

    const result = txn();
    if (!result.success) {
      return result;
    }

    return { success: true, issue: this.getById(companyId, id) };
  },

  /** Release an issue checkout held by a run. */
  release(companyId: string, id: string, runId: string) {
    const now = nowEpoch();

    const issue = db()
      .prepare("SELECT checkout_run_id FROM issues WHERE id = ? AND company_id = ?")
      .get(id, companyId) as { checkout_run_id: string | null } | undefined;

    if (!issue) return null;
    if (issue.checkout_run_id !== runId) {
      throw new Error("Cannot release: run ID does not match checkout lock");
    }

    db()
      .prepare(
        `UPDATE issues SET
         status = 'todo',
         agent_assignee_id = NULL,
         checkout_run_id = NULL,
         execution_run_id = NULL,
         execution_lock_at = NULL,
         updated_at = ?
         WHERE id = ? AND company_id = ?`,
      )
      .run(now, id, companyId);

    return this.getById(companyId, id);
  },

  /** Attach a label to an issue. */
  addLabel(companyId: string, issueId: string, labelId: string) {
    const id = randomUUID();
    // Check issue belongs to company
    const issue = db()
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) throw new Error("Issue not found");
    const label = db()
      .prepare("SELECT id FROM labels WHERE id = ? AND company_id = ?")
      .get(labelId, companyId);
    if (!label) throw new Error("Label not found");

    // Idempotent: ignore if already exists
    const existing = db()
      .prepare("SELECT id FROM issue_labels WHERE issue_id = ? AND label_id = ?")
      .get(issueId, labelId);
    if (existing) return;

    db()
      .prepare("INSERT INTO issue_labels (id, issue_id, label_id) VALUES (?, ?, ?)")
      .run(id, issueId, labelId);
  },

  /** Remove a label from an issue. */
  removeLabel(companyId: string, issueId: string, labelId: string) {
    // Verify company scoping
    const issue = db()
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(issueId, companyId);
    if (!issue) throw new Error("Issue not found");
    const label = db()
      .prepare("SELECT id FROM labels WHERE id = ? AND company_id = ?")
      .get(labelId, companyId);
    if (!label) throw new Error("Label not found");

    db()
      .prepare("DELETE FROM issue_labels WHERE issue_id = ? AND label_id = ?")
      .run(issueId, labelId);
  },

  /** List comments for an issue. */
  listComments(companyId: string, issueId: string, limit = 100, offset = 0) {
    if (!companyEntityExists("issues", issueId, companyId)) {
      throw new Error("Issue not found");
    }
    const rows = db()
      .prepare(
        "SELECT * FROM comments WHERE issue_id = ? AND company_id = ? ORDER BY created_at ASC LIMIT ? OFFSET ?",
      )
      .all(issueId, companyId, limit, offset) as Record<string, any>[];
    return toCamelArray(rows).map((row) => ({
      ...row,
      mentionedAgents: parseJson(row.mentionedAgents) ?? [],
      mentionedProjects: parseJson(row.mentionedProjects) ?? [],
    }));
  },

  /** Add a comment to an issue. */
  addComment(
    companyId: string,
    issueId: string,
    data: {
      authorType: string;
      authorId: string;
      body: string;
      heartbeatRunId?: string | null;
    },
  ) {
    if (!companyEntityExists("issues", issueId, companyId)) {
      throw new Error("Issue not found");
    }
    if (!data.body?.trim()) {
      throw new Error("Comment body is required");
    }

    const mentionedAgents: string[] = [];
    const mentionedProjects: string[] = [];
    const agentMentions = data.body.match(/@([a-zA-Z0-9_-]+)/g) ?? [];
    for (const mention of agentMentions) {
      const key = mention.slice(1);
      const agent = db()
        .prepare("SELECT id FROM agents WHERE company_id = ? AND (url_key = ? OR name = ?)")
        .get(companyId, key, key) as { id: string } | undefined;
      if (agent?.id) mentionedAgents.push(agent.id);
    }
    const projectMentions = data.body.match(/#([a-zA-Z0-9_-]+)/g) ?? [];
    for (const mention of projectMentions) {
      const key = mention.slice(1);
      const project = db()
        .prepare("SELECT id FROM projects WHERE company_id = ? AND (url_key = ? OR name = ?)")
        .get(companyId, key, key) as { id: string } | undefined;
      if (project?.id) mentionedProjects.push(project.id);
    }

    const id = randomUUID();
    const now = nowEpoch();
    db()
      .prepare(
        `INSERT INTO comments (id, company_id, issue_id, author_type, author_id, body, heartbeat_run_id, mentioned_agents, mentioned_projects, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        companyId,
        issueId,
        data.authorType,
        data.authorId,
        data.body,
        data.heartbeatRunId ?? null,
        JSON.stringify([...new Set(mentionedAgents)]),
        JSON.stringify([...new Set(mentionedProjects)]),
        now,
        now,
      );
    db().prepare("UPDATE issues SET updated_at = ? WHERE id = ? AND company_id = ?").run(now, issueId, companyId);
    db()
      .prepare(
        `INSERT INTO activity_events (id, company_id, actor_type, actor_id, action, entity_type, entity_id, details, created_at)
         VALUES (?, ?, ?, ?, 'issue.comment_added', 'issue', ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        companyId,
        data.authorType,
        data.authorId,
        issueId,
        JSON.stringify({
          commentId: id,
          heartbeatRunId: data.heartbeatRunId ?? null,
          bodySnippet: data.body.replace(/\s+/g, " ").slice(0, 180),
        }),
        now,
      );

    const row = db()
      .prepare("SELECT * FROM comments WHERE id = ? AND company_id = ?")
      .get(id, companyId) as Record<string, any> | undefined;
    if (!row) return null;
    const comment = toCamel(row);
    comment.mentionedAgents = parseJson(row.mentioned_agents) ?? [];
    comment.mentionedProjects = parseJson(row.mentioned_projects) ?? [];
    return comment;
  },

  /** Create a relation between issues. */
  addRelation(companyId: string, sourceId: string, targetId: string, type: string) {
    // Validate both issues exist in company
    const source = db()
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(sourceId, companyId);
    const target = db()
      .prepare("SELECT id FROM issues WHERE id = ? AND company_id = ?")
      .get(targetId, companyId);
    if (!source || !target) throw new Error("Issue not found");

    // For "blocks" relations, check for cycles
    if (type === "blocks") {
      const edges = db()
        .prepare(
          "SELECT source_issue_id, target_issue_id FROM issue_relations WHERE relation_type = 'blocks' AND company_id = ?",
        )
        .all(companyId) as Array<{ source_issue_id: string; target_issue_id: string }>;
      const createsCycle = detectBlockingCycle(
        sourceId,
        targetId,
        edges.map((edge) => ({ sourceIssueId: edge.source_issue_id, targetIssueId: edge.target_issue_id })),
      );
      if (createsCycle) throw new Error("Adding this blocks relation would create a cycle");
    }

    const id = randomUUID();
    const now = nowEpoch();

    // Idempotent: check for existing relation
    const existing = db()
      .prepare(
        "SELECT id FROM issue_relations WHERE company_id = ? AND source_issue_id = ? AND target_issue_id = ? AND relation_type = ?",
      )
      .get(companyId, sourceId, targetId, type);
    if (existing) return;

    db()
      .prepare(
        "INSERT INTO issue_relations (id, company_id, source_issue_id, target_issue_id, relation_type, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, companyId, sourceId, targetId, type, now);
  },
};

function canAdoptStaleCheckoutLock(
  companyId: string,
  runId: string,
  lockAt: number,
  now: number,
  staleAfterSeconds: number,
): boolean {
  if (!lockAt || now - lockAt < staleAfterSeconds) return false;
  const run = db()
    .prepare("SELECT status FROM heartbeat_runs WHERE id = ? AND company_id = ?")
    .get(runId, companyId) as { status: string } | undefined;
  if (!run) return true;
  return ["succeeded", "failed", "cancelled", "canceled", "completed", "skipped"].includes(run.status);
}
