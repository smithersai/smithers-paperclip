/**
 * Shared invariant helpers for thin domain services.
 */

export type AgentLifecycleStatus =
  | "active"
  | "paused"
  | "idle"
  | "running"
  | "error"
  | "pending_approval"
  | "terminated";

export function assertCompanyOwnership(
  expectedCompanyId: string,
  actualCompanyId: string | null | undefined,
  entityLabel: string,
) {
  if (!actualCompanyId || actualCompanyId !== expectedCompanyId) {
    throw new Error(`${entityLabel} does not belong to company ${expectedCompanyId}`);
  }
}

export function assertSingleAssignee(
  agentAssigneeId: string | null | undefined,
  humanAssigneeId: string | null | undefined,
) {
  if (agentAssigneeId && humanAssigneeId) {
    throw new Error("Issue can only have one assignee");
  }
}

export function assertInProgressHasAssignee(
  status: string | null | undefined,
  agentAssigneeId: string | null | undefined,
  humanAssigneeId: string | null | undefined,
) {
  if (status === "in_progress" && !agentAssigneeId && !humanAssigneeId) {
    throw new Error("in_progress status requires an assignee");
  }
}

export function assertAgentMayResume(status: AgentLifecycleStatus | string | null | undefined) {
  if (status === "terminated") {
    throw new Error("Terminated agents cannot be resumed");
  }
  if (status === "pending_approval") {
    throw new Error("Pending approval agents can only be activated via approval flow");
  }
  if (status !== "paused") {
    throw new Error("Agent is not paused");
  }
}

export function assertAgentMayPause(status: AgentLifecycleStatus | string | null | undefined) {
  if (status === "terminated") {
    throw new Error("Cannot pause a terminated agent");
  }
}

const SHORTNAME_BLOCKING_STATUSES = new Set<AgentLifecycleStatus>([
  "active",
  "paused",
  "idle",
  "running",
  "error",
  "pending_approval",
]);

export function isAgentShortnameAvailable(
  shortname: string,
  existingAgents: Array<{ urlKey: string; status: AgentLifecycleStatus | string | null | undefined }>,
): boolean {
  return !existingAgents.some(
    (agent) => agent.urlKey === shortname && SHORTNAME_BLOCKING_STATUSES.has((agent.status ?? "active") as AgentLifecycleStatus),
  );
}

export function detectBlockingCycle(
  sourceIssueId: string,
  targetIssueId: string,
  edges: Array<{ sourceIssueId: string; targetIssueId: string }>,
): boolean {
  const queue = [targetIssueId];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === sourceIssueId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const edge of edges) {
      if (edge.sourceIssueId === current) {
        queue.push(edge.targetIssueId);
      }
    }
  }
  return false;
}

export function detectReportingCycle(
  agentId: string,
  newManagerId: string,
  managerLookup: (agentId: string) => string | null,
): boolean {
  let current: string | null = newManagerId;
  const visited = new Set<string>();
  while (current) {
    if (current === agentId) return true;
    if (visited.has(current)) return false;
    visited.add(current);
    current = managerLookup(current);
  }
  return false;
}

export function resolveGoalFallback(
  explicitGoalId: string | null | undefined,
  projectGoalId: string | null | undefined,
  companyGoalId: string | null | undefined,
): string | null {
  return explicitGoalId ?? projectGoalId ?? companyGoalId ?? null;
}

export function budgetIncidentDedupeKey(
  companyId: string,
  policyId: string,
  windowStartEpoch: number,
): string {
  return `${companyId}:${policyId}:${windowStartEpoch}`;
}
