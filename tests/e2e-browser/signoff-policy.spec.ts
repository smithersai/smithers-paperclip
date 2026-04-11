import { expect, test } from "@playwright/test";
import { api, attachFailureDiagnostics, createAgent, createCompany, createIssue } from "./helpers";

type Agent = {
  id: string;
};

type IssueState = {
  id: string;
  identifier: string;
  status: string;
  agentAssigneeId?: string | null;
  assigneeAgentId?: string | null;
  executionState?: {
    status?: string;
    currentStageType?: string | null;
    completedStageIds?: string[];
    lastDecisionOutcome?: string | null;
  } | null;
};

type PolicyParticipant = { type: "agent"; agentId: string };
type PolicyStage = { type: "review" | "approval"; participants: PolicyParticipant[] };

function issueAssignee(issue: IssueState) {
  return issue.assigneeAgentId ?? issue.agentAssigneeId ?? null;
}

async function createSignoffFixture(seed: string) {
  const company = await createCompany(`E2E Signoff ${seed}`);
  const executor = (await createAgent(company.id, `Executor ${seed}`, { role: "engineer" })) as Agent;
  const reviewer = (await createAgent(company.id, `Reviewer ${seed}`, { role: "qa" })) as Agent;
  const approver = (await createAgent(company.id, `Approver ${seed}`, { role: "cto" })) as Agent;
  return { company, executor, reviewer, approver };
}

async function createPolicyIssue(
  companyId: string,
  executorId: string,
  title: string,
  stages: PolicyStage[],
) {
  return (await createIssue(companyId, executorId, title, {
    status: "in_progress",
    executionPolicy: {
      mode: "normal",
      stages,
    },
  })) as IssueState;
}

async function markDoneAndWaitForReview(
  companyId: string,
  issueId: string,
  reviewerId: string,
) {
  await api<IssueState>(`/companies/${companyId}/issues/${issueId}`, {
    method: "PATCH",
    body: { status: "done" },
  });

  await expect
    .poll(
      async () => {
        const issue = await api<IssueState>(`/companies/${companyId}/issues/${issueId}`);
        return {
          status: issue.status,
          assignee: issueAssignee(issue),
          stage: issue.executionState?.currentStageType ?? null,
          executionStatus: issue.executionState?.status ?? null,
        };
      },
      { timeout: 20_000, interval: 250 },
    )
    .toEqual({
      status: "in_review",
      assignee: reviewerId,
      stage: "review",
      executionStatus: "pending",
    });
}

test.afterEach(async ({ page }, testInfo) => {
  await attachFailureDiagnostics(page, testInfo);
});

test("happy path: review then approval completes execution", async ({ page }) => {
  const seed = String(Date.now());
  const { company, executor, reviewer, approver } = await createSignoffFixture(seed);
  const issue = await createPolicyIssue(company.id, executor.id, `Signoff happy path ${seed}`, [
    { type: "review", participants: [{ type: "agent", agentId: reviewer.id }] },
    { type: "approval", participants: [{ type: "agent", agentId: approver.id }] },
  ]);

  await markDoneAndWaitForReview(company.id, issue.id, reviewer.id);

  await page.goto(`/${company.issuePrefix}/issues/${issue.identifier}`);
  await expect(page.getByText("Review pending")).toBeVisible();

  const reviewDecision = await api<IssueState>(`/companies/${company.id}/issues/${issue.id}/execution-decisions`, {
    method: "POST",
    body: {
      decision: "approved",
      note: "Review passed",
      actorAgentId: reviewer.id,
    },
  });
  expect(reviewDecision.status).toBe("in_review");
  expect(issueAssignee(reviewDecision)).toBe(approver.id);
  expect(reviewDecision.executionState?.currentStageType).toBe("approval");

  await page.reload();
  await expect(page.getByText("Approval pending")).toBeVisible();

  const approvalDecision = await api<IssueState>(`/companies/${company.id}/issues/${issue.id}/execution-decisions`, {
    method: "POST",
    body: {
      decision: "approved",
      note: "Approved",
      actorAgentId: approver.id,
    },
  });
  expect(approvalDecision.status).toBe("done");
  expect(approvalDecision.executionState?.status).toBe("completed");
  expect(approvalDecision.executionState?.completedStageIds).toHaveLength(2);
  expect(approvalDecision.executionState?.lastDecisionOutcome).toBe("approved");
});

test("changes requested returns issue to executor and allows resubmission", async () => {
  const seed = String(Date.now());
  const { company, executor, reviewer, approver } = await createSignoffFixture(seed);
  const issue = await createPolicyIssue(company.id, executor.id, `Signoff changes requested ${seed}`, [
    { type: "review", participants: [{ type: "agent", agentId: reviewer.id }] },
    { type: "approval", participants: [{ type: "agent", agentId: approver.id }] },
  ]);

  await markDoneAndWaitForReview(company.id, issue.id, reviewer.id);

  const changes = await api<IssueState>(`/companies/${company.id}/issues/${issue.id}/execution-decisions`, {
    method: "POST",
    body: {
      decision: "changes_requested",
      note: "Needs another pass",
      actorAgentId: reviewer.id,
    },
  });
  expect(changes.status).toBe("in_progress");
  expect(issueAssignee(changes)).toBe(executor.id);
  expect(changes.executionState?.status).toBe("changes_requested");
  expect(changes.executionState?.lastDecisionOutcome).toBe("changes_requested");

  await markDoneAndWaitForReview(company.id, issue.id, reviewer.id);
});

test("comment is required for execution decisions", async () => {
  const seed = String(Date.now());
  const { company, executor, reviewer, approver } = await createSignoffFixture(seed);
  const issue = await createPolicyIssue(company.id, executor.id, `Signoff comment required ${seed}`, [
    { type: "review", participants: [{ type: "agent", agentId: reviewer.id }] },
    { type: "approval", participants: [{ type: "agent", agentId: approver.id }] },
  ]);

  await markDoneAndWaitForReview(company.id, issue.id, reviewer.id);

  const noComment = await fetch(`http://localhost:3100/api/companies/${company.id}/issues/${issue.id}/execution-decisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      decision: "approved",
      actorAgentId: reviewer.id,
    }),
  });
  expect(noComment.ok).toBe(false);
  const body = await noComment.text();
  expect(body.toLowerCase()).toContain("note");
});

test("non-participant cannot advance the active signoff stage", async () => {
  const seed = String(Date.now());
  const { company, executor, reviewer, approver } = await createSignoffFixture(seed);
  const issue = await createPolicyIssue(company.id, executor.id, `Signoff participant auth ${seed}`, [
    { type: "review", participants: [{ type: "agent", agentId: reviewer.id }] },
    { type: "approval", participants: [{ type: "agent", agentId: approver.id }] },
  ]);

  await markDoneAndWaitForReview(company.id, issue.id, reviewer.id);

  const denied = await fetch(`http://localhost:3100/api/companies/${company.id}/issues/${issue.id}/execution-decisions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      decision: "approved",
      note: "Attempting to skip the active reviewer stage",
      actorAgentId: approver.id,
    }),
  });
  expect(denied.ok).toBe(false);
  expect(denied.status).toBeGreaterThanOrEqual(400);
});

test("review-only policy completes when reviewer approves", async () => {
  const seed = String(Date.now());
  const { company, executor, reviewer } = await createSignoffFixture(seed);
  const issue = await createPolicyIssue(company.id, executor.id, `Signoff review-only ${seed}`, [
    { type: "review", participants: [{ type: "agent", agentId: reviewer.id }] },
  ]);

  await markDoneAndWaitForReview(company.id, issue.id, reviewer.id);

  const decision = await api<IssueState>(`/companies/${company.id}/issues/${issue.id}/execution-decisions`, {
    method: "POST",
    body: {
      decision: "approved",
      note: "Approved in review-only policy",
      actorAgentId: reviewer.id,
    },
  });
  expect(decision.status).toBe("done");
  expect(decision.executionState?.status).toBe("completed");
  expect(decision.executionState?.completedStageIds).toHaveLength(1);
});
