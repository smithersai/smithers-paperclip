import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Approval bridge", () => {
  let ctx: TestContext;
  let companyId: string;
  let executorId: string;
  let approverId: string;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  it("setup: create company and policy actors", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Approval Bridge Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const executorRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Policy Executor", runtimeType: "claude_local" },
    });
    expect(executorRes.status).toBe(201);
    executorId = (await executorRes.json()).id;

    const approverRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Policy Approver", runtimeType: "claude_local" },
    });
    expect(approverRes.status).toBe(201);
    approverId = (await approverRes.json()).id;
  });

  it("workflow-blocking approval decision resumes waiting Smithers run", async () => {
    const issueRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: `Bridge approval issue ${Date.now()}`,
        status: "in_progress",
        agentAssigneeId: executorId,
        executionPolicy: {
          mode: "normal",
          stages: [{ type: "approval", participants: [{ type: "agent", agentId: approverId }] }],
        },
      },
    });
    expect(issueRes.status).toBe(201);
    const issue = await issueRes.json();

    const transitionRes = await ctx.request.patch(`/api/companies/${companyId}/issues/${issue.id}`, {
      data: { status: "done" },
    });
    expect(transitionRes.ok).toBeTruthy();

    const waiting = await pollIssue(
      ctx,
      companyId,
      issue.id,
      (candidate) =>
        candidate.status === "in_review" &&
        candidate.executionState?.status === "pending" &&
        candidate.executionState?.currentStageType === "approval" &&
        candidate.executionState?.approvalNodeId,
    );

    expect(waiting.executionState.workflowRunId).toBeTruthy();
    expect(waiting.executionState.currentApprovalId).toBeTruthy();

    const approvalsRes = await ctx.request.get(`/api/companies/${companyId}/approvals?status=pending`);
    expect(approvalsRes.ok).toBeTruthy();
    const approvals = await approvalsRes.json();
    const pendingApproval = approvals.find(
      (approval: any) =>
        approval.type === "issue_execution_approval" &&
        approval.linkedIssueId === issue.id &&
        approval.status === "pending",
    );
    expect(pendingApproval?.id).toBeTruthy();

    const decisionRes = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${pendingApproval.id}/approve`,
      {
        data: { note: "Ship it." },
      },
    );
    expect(decisionRes.ok).toBeTruthy();

    const completed = await pollIssue(
      ctx,
      companyId,
      issue.id,
      (candidate) =>
        candidate.status === "done" &&
        candidate.executionState?.status === "completed" &&
        (candidate.executionState?.completedStageIds?.length ?? 0) >= 1,
    );

    expect(completed.executionState.lastDecisionOutcome).toBe("approved");
    expect(completed.executionState.currentApprovalId).toBeNull();

    const approvalRes = await ctx.request.get(`/api/companies/${companyId}/approvals/${pendingApproval.id}`);
    expect(approvalRes.ok).toBeTruthy();
    const approved = await approvalRes.json();
    expect(approved.status).toBe("approved");
    expect(approved.decisionNote).toBe("Ship it.");
  });

  it("hire approval flow activates approved hires and leaves rejected hires pending approval", async () => {
    const companyPatch = await ctx.request.patch(`/api/companies/${companyId}`, {
      data: { requireBoardApproval: true },
    });
    expect(companyPatch.ok).toBeTruthy();

    const approvedHireRes = await ctx.request.post(`/api/companies/${companyId}/agent-hires`, {
      data: {
        name: `Pending Hire ${Date.now()}`,
        role: "engineer",
        adapterType: "claude_local",
      },
    });
    expect(approvedHireRes.status).toBe(201);
    const approvedHire = await approvedHireRes.json();
    expect(approvedHire.agent.status).toBe("pending_approval");
    expect(approvedHire.approval.type).toBe("hire_agent");
    expect(approvedHire.approval.status).toBe("pending");

    const approveHire = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${approvedHire.approval.id}/approve`,
      { data: { note: "Approved hire." } },
    );
    expect(approveHire.ok).toBeTruthy();

    const approvedAgentRes = await ctx.request.get(`/api/companies/${companyId}/agents/${approvedHire.agent.id}`);
    expect(approvedAgentRes.ok).toBeTruthy();
    const approvedAgent = await approvedAgentRes.json();
    expect(approvedAgent.status).toBe("active");

    const rejectedHireRes = await ctx.request.post(`/api/companies/${companyId}/agent-hires`, {
      data: {
        name: `Rejected Hire ${Date.now()}`,
        role: "designer",
        adapterType: "claude_local",
      },
    });
    expect(rejectedHireRes.status).toBe(201);
    const rejectedHire = await rejectedHireRes.json();
    expect(rejectedHire.agent.status).toBe("pending_approval");

    const rejectHire = await ctx.request.post(
      `/api/companies/${companyId}/approvals/${rejectedHire.approval.id}/reject`,
      { data: { note: "Not now." } },
    );
    expect(rejectHire.ok).toBeTruthy();

    const rejectedAgentRes = await ctx.request.get(`/api/companies/${companyId}/agents/${rejectedHire.agent.id}`);
    expect(rejectedAgentRes.ok).toBeTruthy();
    const rejectedAgent = await rejectedAgentRes.json();
    expect(rejectedAgent.status).toBe("pending_approval");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});

async function pollIssue(
  ctx: TestContext,
  companyId: string,
  issueId: string,
  predicate: (issue: any) => boolean,
) {
  let matched: any = null;
  await expect
    .poll(async () => {
      const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}`);
      if (!res.ok) {
        return false;
      }
      const issue = await res.json();
      if (predicate(issue)) {
        matched = issue;
        return true;
      }
      return false;
    }, { timeout: 15_000, interval: 200 })
    .toBeTruthy();
  return matched;
}
