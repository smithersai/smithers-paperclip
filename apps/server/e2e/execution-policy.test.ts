import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Issue Execution Policy", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let executorId: string;
  let reviewerId: string;
  let approverId: string;

  async function createAgent(companyId: string, name: string) {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name, runtimeType: "claude_local" },
    });
    expect(res.status).toBe(201);
    return (await res.json()).id as string;
  }

  async function createPolicyIssue(
    companyId: string,
    executorId: string,
    executionPolicy: Record<string, unknown>,
  ) {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: `Execution policy issue ${Date.now()}`,
        status: "in_progress",
        agentAssigneeId: executorId,
        executionPolicy,
      },
    });
    expect(res.status).toBe(201);
    const issue = await res.json();
    expect(issue.executionPolicy).toBeTruthy();
    return issue;
  }

  async function pollIssue(
    companyId: string,
    issueId: string,
    predicate: (issue: any) => boolean,
  ) {
    let matched: any = null;
    await expect
      .poll(async () => {
        const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}`);
        expect(res.ok).toBeTruthy();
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

  it("setup: create company and agents", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Execution Policy Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    executorId = await createAgent(companyId, "Executor Agent");
    reviewerId = await createAgent(companyId, "Reviewer Agent");
    approverId = await createAgent(companyId, "Approver Agent");
  });

  it("review plus approval policy gates completion", async () => {
    const issue = await createPolicyIssue(companyId, executorId, {
      mode: "normal",
      stages: [
        { type: "review", participants: [{ type: "agent", agentId: reviewerId }] },
        { type: "approval", participants: [{ type: "agent", agentId: approverId }] },
      ],
    });

    const completeRes = await ctx.request.patch(`/api/companies/${companyId}/issues/${issue.id}`, {
      data: { status: "done" },
    });
    expect(completeRes.ok).toBeTruthy();

    let routed = await pollIssue(companyId, issue.id, (candidate) =>
      candidate.status === "in_review" &&
      candidate.agentAssigneeId === reviewerId &&
      candidate.executionState?.currentStageType === "review",
    );
    expect(routed.executionState.status).toBe("pending");
    expect(routed.executionState.returnAssignee).toMatchObject({
      type: "agent",
      agentId: executorId,
    });

    const reviewRes = await ctx.request.post(`/api/companies/${companyId}/issues/${issue.id}/execution-decisions`, {
      data: {
        decision: "approved",
        note: "Review passed.",
        actorAgentId: reviewerId,
      },
    });
    expect(reviewRes.ok).toBeTruthy();

    routed = await pollIssue(companyId, issue.id, (candidate) =>
      candidate.status === "in_review" &&
      candidate.agentAssigneeId === approverId &&
      candidate.executionState?.currentStageType === "approval",
    );
    expect(routed.executionState.completedStageIds).toHaveLength(1);

    const approvals = await ctx.request.get(`/api/companies/${companyId}/approvals?status=pending`);
    expect(approvals.ok).toBeTruthy();
    const approvalList = await approvals.json();
    expect(
      approvalList.some((approval: any) =>
        approval.type === "issue_execution_approval" &&
        approval.linkedIssueId === issue.id,
      ),
    ).toBeTruthy();

    const approvalRes = await ctx.request.post(`/api/companies/${companyId}/issues/${issue.id}/execution-decisions`, {
      data: {
        decision: "approved",
        note: "Approved for completion.",
        actorAgentId: approverId,
      },
    });
    expect(approvalRes.ok).toBeTruthy();

    const done = await pollIssue(companyId, issue.id, (candidate) =>
      candidate.status === "done" &&
      candidate.executionState?.status === "completed",
    );
    expect(done.completedAt).toBeTruthy();
    expect(done.executionState.completedStageIds).toHaveLength(2);
    expect(done.executionState.lastDecisionOutcome).toBe("approved");
  });

  it("changes_requested returns work to the original assignee", async () => {
    const issue = await createPolicyIssue(companyId, executorId, {
      stages: [
        { type: "review", participants: [{ type: "agent", agentId: reviewerId }] },
        { type: "approval", participants: [{ type: "agent", agentId: approverId }] },
      ],
    });

    const completeRes = await ctx.request.patch(`/api/companies/${companyId}/issues/${issue.id}`, {
      data: { status: "done" },
    });
    expect(completeRes.ok).toBeTruthy();
    await pollIssue(companyId, issue.id, (candidate) =>
      candidate.status === "in_review" && candidate.agentAssigneeId === reviewerId,
    );

    const changesRes = await ctx.request.post(`/api/companies/${companyId}/issues/${issue.id}/execution-decisions`, {
      data: {
        decision: "changes_requested",
        note: "Please handle the edge cases.",
        actorAgentId: reviewerId,
      },
    });
    expect(changesRes.ok).toBeTruthy();

    const returned = await pollIssue(companyId, issue.id, (candidate) =>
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

  it("auto mode starts review on completion", async () => {
    const issue = await createPolicyIssue(companyId, executorId, {
      mode: "auto",
      stages: [
        { type: "review", participants: [{ type: "agent", agentId: reviewerId }] },
      ],
    });

    const policyRes = await ctx.request.get(`/api/companies/${companyId}/issues/${issue.id}/execution-policy`);
    expect(policyRes.ok).toBeTruthy();
    const policy = await policyRes.json();
    expect(policy.executionPolicy.mode).toBe("auto");

    const completeRes = await ctx.request.patch(`/api/companies/${companyId}/issues/${issue.id}`, {
      data: { status: "done" },
    });
    expect(completeRes.ok).toBeTruthy();

    const routed = await pollIssue(companyId, issue.id, (candidate) =>
      candidate.status === "in_review" &&
      candidate.agentAssigneeId === reviewerId &&
      candidate.executionState?.currentStageType === "review",
    );
    expect(routed.executionState.status).toBe("pending");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
