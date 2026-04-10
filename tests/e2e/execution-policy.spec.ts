import { test, expect, type APIRequestContext } from "@playwright/test";

test.describe.serial("Issue Execution Policy", () => {
  let companyId: string;
  let executorId: string;
  let reviewerId: string;
  let approverId: string;

  test("setup: create company and agents", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Execution Policy Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    executorId = await createAgent(request, companyId, "Executor Agent");
    reviewerId = await createAgent(request, companyId, "Reviewer Agent");
    approverId = await createAgent(request, companyId, "Approver Agent");
  });

  test("review plus approval policy gates completion", async ({ request }) => {
    const issue = await createPolicyIssue(request, companyId, executorId, {
      mode: "normal",
      stages: [
        { type: "review", participants: [{ type: "agent", agentId: reviewerId }] },
        { type: "approval", participants: [{ type: "agent", agentId: approverId }] },
      ],
    });

    const completeRes = await request.patch(`/api/companies/${companyId}/issues/${issue.id}`, {
      data: { status: "done" },
    });
    expect(completeRes.ok()).toBeTruthy();

    let routed = await pollIssue(request, companyId, issue.id, (candidate) =>
      candidate.status === "in_review" &&
      candidate.agentAssigneeId === reviewerId &&
      candidate.executionState?.currentStageType === "review",
    );
    expect(routed.executionState.status).toBe("pending");
    expect(routed.executionState.returnAssignee).toMatchObject({
      type: "agent",
      agentId: executorId,
    });

    const reviewRes = await request.post(`/api/companies/${companyId}/issues/${issue.id}/execution-decisions`, {
      data: {
        decision: "approved",
        note: "Review passed.",
        actorAgentId: reviewerId,
      },
    });
    expect(reviewRes.ok()).toBeTruthy();

    routed = await pollIssue(request, companyId, issue.id, (candidate) =>
      candidate.status === "in_review" &&
      candidate.agentAssigneeId === approverId &&
      candidate.executionState?.currentStageType === "approval",
    );
    expect(routed.executionState.completedStageIds).toHaveLength(1);

    const approvals = await request.get(`/api/companies/${companyId}/approvals?status=pending`);
    expect(approvals.ok()).toBeTruthy();
    const approvalList = await approvals.json();
    expect(
      approvalList.some((approval: any) =>
        approval.type === "issue_execution_approval" &&
        approval.linkedIssueId === issue.id,
      ),
    ).toBeTruthy();

    const approvalRes = await request.post(`/api/companies/${companyId}/issues/${issue.id}/execution-decisions`, {
      data: {
        decision: "approved",
        note: "Approved for completion.",
        actorAgentId: approverId,
      },
    });
    expect(approvalRes.ok()).toBeTruthy();

    const done = await pollIssue(request, companyId, issue.id, (candidate) =>
      candidate.status === "done" &&
      candidate.executionState?.status === "completed",
    );
    expect(done.completedAt).toBeTruthy();
    expect(done.executionState.completedStageIds).toHaveLength(2);
    expect(done.executionState.lastDecisionOutcome).toBe("approved");
  });

  test("changes_requested returns work to the original assignee", async ({ request }) => {
    const issue = await createPolicyIssue(request, companyId, executorId, {
      stages: [
        { type: "review", participants: [{ type: "agent", agentId: reviewerId }] },
        { type: "approval", participants: [{ type: "agent", agentId: approverId }] },
      ],
    });

    const completeRes = await request.patch(`/api/companies/${companyId}/issues/${issue.id}`, {
      data: { status: "done" },
    });
    expect(completeRes.ok()).toBeTruthy();
    await pollIssue(request, companyId, issue.id, (candidate) =>
      candidate.status === "in_review" && candidate.agentAssigneeId === reviewerId,
    );

    const changesRes = await request.post(`/api/companies/${companyId}/issues/${issue.id}/execution-decisions`, {
      data: {
        decision: "changes_requested",
        note: "Please handle the edge cases.",
        actorAgentId: reviewerId,
      },
    });
    expect(changesRes.ok()).toBeTruthy();

    const returned = await pollIssue(request, companyId, issue.id, (candidate) =>
      candidate.status === "in_progress" &&
      candidate.agentAssigneeId === executorId &&
      candidate.executionState?.status === "changes_requested",
    );
    expect(returned.executionState.lastDecisionOutcome).toBe("changes_requested");
    expect(returned.executionState.returnAssignee).toMatchObject({
      type: "agent",
      agentId: executorId,
    });
  });

  test("auto mode starts review on completion", async ({ request }) => {
    const issue = await createPolicyIssue(request, companyId, executorId, {
      mode: "auto",
      stages: [
        { type: "review", participants: [{ type: "agent", agentId: reviewerId }] },
      ],
    });

    const policyRes = await request.get(`/api/companies/${companyId}/issues/${issue.id}/execution-policy`);
    expect(policyRes.ok()).toBeTruthy();
    const policy = await policyRes.json();
    expect(policy.executionPolicy.mode).toBe("auto");

    const completeRes = await request.patch(`/api/companies/${companyId}/issues/${issue.id}`, {
      data: { status: "done" },
    });
    expect(completeRes.ok()).toBeTruthy();

    const routed = await pollIssue(request, companyId, issue.id, (candidate) =>
      candidate.status === "in_review" &&
      candidate.agentAssigneeId === reviewerId &&
      candidate.executionState?.currentStageType === "review",
    );
    expect(routed.executionState.status).toBe("pending");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});

async function createAgent(request: APIRequestContext, companyId: string, name: string) {
  const res = await request.post(`/api/companies/${companyId}/agents`, {
    data: { name, runtimeType: "claude_local" },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).id as string;
}

async function createPolicyIssue(
  request: APIRequestContext,
  companyId: string,
  executorId: string,
  executionPolicy: Record<string, unknown>,
) {
  const res = await request.post(`/api/companies/${companyId}/issues`, {
    data: {
      title: `Execution policy issue ${Date.now()}`,
      status: "in_progress",
      agentAssigneeId: executorId,
      executionPolicy,
    },
  });
  expect(res.status()).toBe(201);
  const issue = await res.json();
  expect(issue.executionPolicy).toBeTruthy();
  return issue;
}

async function pollIssue(
  request: APIRequestContext,
  companyId: string,
  issueId: string,
  predicate: (issue: any) => boolean,
) {
  let matched: any = null;
  await expect
    .poll(async () => {
      const res = await request.get(`/api/companies/${companyId}/issues/${issueId}`);
      expect(res.ok()).toBeTruthy();
      const issue = await res.json();
      if (predicate(issue)) {
        matched = issue;
        return true;
      }
      return false;
    }, { timeout: 10_000 })
    .toBeTruthy();
  return matched;
}
