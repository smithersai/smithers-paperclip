import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Issue Checkout Concurrency", () => {
  let ctx: TestContext;
  let companyId: string;
  let issueId: string;
  let agentA: string;
  let agentB: string;

  beforeAll(async () => {
    ctx = await setupTestApp();

    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Concurrency Co" },
    });
    const company = await companyRes.json();
    companyId = company.id;

    const agentARes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Agent A", role: "engineer" },
    });
    agentA = (await agentARes.json()).id;

    const agentBRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Agent B", role: "engineer" },
    });
    agentB = (await agentBRes.json()).id;

    const issueRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Concurrent checkout target", status: "todo" },
    });
    issueId = (await issueRes.json()).id;
  });

  afterAll(() => {
    ctx.cleanup();
  });

  it("allows exactly one checkout winner under concurrent requests", async () => {
    const [first, second] = await Promise.all([
      ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/checkout`, {
        data: { agentId: agentA, runId: "run-a" },
      }),
      ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/checkout`, {
        data: { agentId: agentB, runId: "run-b" },
      }),
    ]);

    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const issueRes = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}`);
    const issue = await issueRes.json();
    expect(issue.status).toBe("in_progress");
    expect([agentA, agentB]).toContain(issue.assigneeAgentId ?? issue.agentAssigneeId);
    expect(["run-a", "run-b"]).toContain(issue.checkoutRunId);
  });
});
