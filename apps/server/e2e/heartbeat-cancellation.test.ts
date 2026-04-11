import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { setupTestApp, type TestContext } from "./helpers.js";
import { getSqlite } from "../src/domain/db/client.js";

describe("Heartbeat cancellation projections", () => {
  let ctx: TestContext;
  let companyId: string;
  let agentId: string;
  let issueId: string;

  beforeAll(async () => {
    ctx = await setupTestApp();

    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Cancellation Co" },
    });
    companyId = (await companyRes.json()).id as string;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Cancel Agent", role: "engineer" },
    });
    agentId = (await agentRes.json()).id as string;

    const issueRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Cancelable issue", status: "todo" },
    });
    issueId = (await issueRes.json()).id as string;
  });

  afterAll(() => {
    ctx.cleanup();
  });

  it("cancels a running run and restores agent/issue lock state", async () => {
    const db = getSqlite();
    const now = Math.floor(Date.now() / 1000);
    const runId = randomUUID();
    const wakeupId = randomUUID();

    db.prepare(
      `INSERT INTO wakeup_requests (
        id, company_id, agent_id, source, trigger_detail, reason, status,
        claimed_by_run_id, created_at, updated_at
      ) VALUES (?, ?, ?, 'on_demand', 'manual', 'cancel test', 'claimed', ?, ?, ?)`,
    ).run(wakeupId, companyId, agentId, runId, now, now);

    db.prepare(
      `INSERT INTO heartbeat_runs (
        id, company_id, agent_id, issue_id, project_id, source, trigger_detail, reason,
        status, wakeup_request_id, started_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, 'on_demand', 'manual', 'cancel test', 'running', ?, ?, ?, ?)`,
    ).run(runId, companyId, agentId, issueId, wakeupId, now, now, now);

    db.prepare(
      `UPDATE agents SET status = 'running', updated_at = ? WHERE id = ? AND company_id = ?`,
    ).run(now, agentId, companyId);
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
    ).run(agentId, runId, runId, agentId, now, now, issueId, companyId);

    const cancelRes = await ctx.request.post(`/api/heartbeat-runs/${runId}/cancel`, { data: {} });
    expect(cancelRes.status).toBe(200);
    const cancelled = await cancelRes.json() as { status: string };
    expect(cancelled.status).toBe("cancelled");

    const runRow = db.prepare("SELECT status, finished_at FROM heartbeat_runs WHERE id = ?").get(runId) as any;
    expect(runRow.status).toBe("cancelled");
    expect(runRow.finished_at).toBeGreaterThan(0);

    const agentRow = db.prepare("SELECT status FROM agents WHERE id = ?").get(agentId) as any;
    expect(agentRow.status).toBe("active");

    const issueRow = db.prepare(
      "SELECT status, agent_assignee_id, checkout_run_id, execution_run_id, execution_lock_at FROM issues WHERE id = ?",
    ).get(issueId) as any;
    expect(issueRow.status).toBe("todo");
    expect(issueRow.agent_assignee_id).toBeNull();
    expect(issueRow.checkout_run_id).toBeNull();
    expect(issueRow.execution_run_id).toBeNull();
    expect(issueRow.execution_lock_at).toBeNull();

    const wakeupRow = db.prepare("SELECT status, run_id, error FROM wakeup_requests WHERE id = ?").get(wakeupId) as any;
    expect(wakeupRow.status).toBe("cancelled");
    expect(wakeupRow.run_id).toBe(runId);
    expect(String(wakeupRow.error ?? "")).toContain("Cancelled");
  });

  it("returns transcript log chunks using offset pagination", async () => {
    const db = getSqlite();
    const now = Math.floor(Date.now() / 1000);
    const runId = randomUUID();

    db.prepare(
      `INSERT INTO heartbeat_runs (
        id, company_id, agent_id, issue_id, source, trigger_detail, reason, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'on_demand', 'manual', 'log test', 'succeeded', ?, ?)`,
    ).run(runId, companyId, agentId, issueId, now, now);

    db.prepare(
      `INSERT INTO run_logs (id, run_id, company_id, level, message, data, created_at)
       VALUES (?, ?, ?, 'info', ?, ?, ?)`,
    ).run(
      randomUUID(),
      runId,
      companyId,
      "first chunk",
      JSON.stringify({ stream: "stdout", chunk: "first chunk", ts: new Date(now * 1000).toISOString() }),
      now,
    );
    db.prepare(
      `INSERT INTO run_logs (id, run_id, company_id, level, message, data, created_at)
       VALUES (?, ?, ?, 'error', ?, ?, ?)`,
    ).run(
      randomUUID(),
      runId,
      companyId,
      "second chunk",
      JSON.stringify({ stream: "stderr", chunk: "second chunk", ts: new Date((now + 1) * 1000).toISOString() }),
      now + 1,
    );

    const firstRes = await ctx.request.get(`/api/heartbeat-runs/${runId}/log?offset=0&limitBytes=60`);
    expect(firstRes.status).toBe(200);
    const first = await firstRes.json() as any;
    expect(typeof first.content).toBe("string");
    expect(first.content.length).toBeGreaterThan(0);
    expect(first.nextOffset).toBeTypeOf("number");

    const secondRes = await ctx.request.get(
      `/api/heartbeat-runs/${runId}/log?offset=${encodeURIComponent(String(first.nextOffset))}&limitBytes=600`,
    );
    expect(secondRes.status).toBe(200);
    const second = await secondRes.json() as any;
    expect(second.content).toContain("second chunk");
  });
});
