import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { getSqlite } from "../src/domain/db/client.js";

describe("Issue stale lock recovery", () => {
  let ctx: TestContext;
  let companyId: string;
  let issueId: string;
  let agentA: string;
  let agentB: string;

  beforeAll(async () => {
    ctx = await setupTestApp();

    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Stale Lock Co" },
    });
    companyId = (await companyRes.json()).id as string;

    const agentARes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Stale Agent A", role: "engineer" },
    });
    agentA = (await agentARes.json()).id as string;

    const agentBRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Stale Agent B", role: "engineer" },
    });
    agentB = (await agentBRes.json()).id as string;

    const issueRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Stale lock issue", status: "todo" },
    });
    issueId = (await issueRes.json()).id as string;
  });

  afterAll(() => {
    ctx.cleanup();
  });

  it("adopts stale checkout locks instead of permanently blocking the issue", async () => {
    const db = getSqlite();
    const now = Math.floor(Date.now() / 1000);
    const staleRunId = "stale-lock-run";

    db.prepare(
      `INSERT INTO heartbeat_runs (
        id, company_id, agent_id, issue_id, source, trigger_detail, reason, status, created_at, updated_at, finished_at
      ) VALUES (?, ?, ?, ?, 'on_demand', 'manual', 'stale run', 'failed', ?, ?, ?)`,
    ).run(staleRunId, companyId, agentA, issueId, now - 3600, now - 3600, now - 3500);

    db.prepare(
      `UPDATE issues
       SET status = 'in_progress',
           agent_assignee_id = ?,
           checkout_run_id = ?,
           execution_run_id = ?,
           execution_agent_key = ?,
           execution_lock_at = ?,
           updated_at = ?
       WHERE id = ? AND company_id = ?`,
    ).run(agentA, staleRunId, staleRunId, agentA, now - 3600, now - 3600, issueId, companyId);

    const res = await ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/checkout`, {
      data: { agentId: agentB, runId: "fresh-run" },
    });
    expect(res.status).toBe(200);
    const issue = await res.json() as any;
    expect(issue.checkoutRunId).toBe("fresh-run");
    expect(issue.executionRunId).toBe("fresh-run");
    expect(issue.assigneeAgentId ?? issue.agentAssigneeId).toBe(agentB);
  });
});
