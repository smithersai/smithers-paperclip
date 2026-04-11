import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getSqlite, initDatabase } from "../db/client.js";
import { migrateDatabase } from "../db/migrate.js";
import { agentService } from "./agent-service.js";
import { budgetService } from "./budget-service.js";
import { companyService } from "./company-service.js";

describe("budgetService", () => {
  beforeEach(async () => {
    closeDatabase();
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);
  });

  afterEach(() => {
    closeDatabase();
  });

  it("creates one active hard-stop incident with a linked override approval", () => {
    const { companyId, agentId } = seedCompanyAndAgent();
    const policy = budgetService.create(companyId, {
      scope: "agent",
      scopeId: agentId,
      amount: 100,
      hardStop: true,
      notifications: true,
    });
    expect(policy.id).toBeTruthy();

    const firstCostEventId = insertCostEvent({ companyId, agentId, costCents: 120 });
    const firstEvaluation = budgetService.evaluate(companyId, { costEventId: firstCostEventId });
    expect(firstEvaluation.breached).toBe(true);
    expect(firstEvaluation.incidents).toHaveLength(1);

    const secondCostEventId = insertCostEvent({ companyId, agentId, costCents: 30 });
    const secondEvaluation = budgetService.evaluate(companyId, { costEventId: secondCostEventId });
    expect(secondEvaluation.breached).toBe(true);

    const db = getSqlite();
    const incidents = db
      .prepare("SELECT * FROM budget_incidents WHERE company_id = ? AND budget_policy_id = ?")
      .all(companyId, policy.id) as Array<Record<string, any>>;
    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.status).toBe("active");
    expect(Number(incidents[0]?.observed_amount ?? 0)).toBeGreaterThanOrEqual(150);
    expect(typeof incidents[0]?.linked_approval_id).toBe("string");
    expect(String(incidents[0]?.linked_approval_id).length).toBeGreaterThan(0);

    const approvals = db
      .prepare("SELECT * FROM approvals WHERE company_id = ? AND type = 'budget_override_required'")
      .all(companyId) as Array<Record<string, any>>;
    expect(approvals).toHaveLength(1);
    expect(approvals[0]?.status).toBe("pending");
    expect(approvals[0]?.id).toBe(incidents[0]?.linked_approval_id);

    const guard = budgetService.checkInvocationAllowed(companyId, agentId, null);
    expect(guard.allowed).toBe(false);
    expect(guard.incidentId).toBe(incidents[0]?.id);

    const agent = db
      .prepare("SELECT status, pause_reason FROM agents WHERE id = ? AND company_id = ?")
      .get(agentId, companyId) as { status: string; pause_reason: string | null } | undefined;
    expect(agent?.status).toBe("paused");
    expect(agent?.pause_reason).toBe("budget");
  });

  it("resets stale monthly spend counters on invocation checks", () => {
    const { companyId, agentId } = seedCompanyAndAgent();
    const db = getSqlite();
    const now = Math.floor(Date.now() / 1000);

    db.prepare("UPDATE companies SET current_month_spend = ?, updated_at = ? WHERE id = ?").run(999, now, companyId);
    db
      .prepare("UPDATE agents SET current_month_spend = ?, updated_at = ? WHERE id = ? AND company_id = ?")
      .run(777, now, agentId, companyId);

    const guard = budgetService.checkInvocationAllowed(companyId, agentId, null);
    expect(guard.allowed).toBe(true);

    const company = db
      .prepare("SELECT current_month_spend FROM companies WHERE id = ?")
      .get(companyId) as { current_month_spend: number } | undefined;
    const agent = db
      .prepare("SELECT current_month_spend FROM agents WHERE id = ? AND company_id = ?")
      .get(agentId, companyId) as { current_month_spend: number } | undefined;

    expect(Number(company?.current_month_spend ?? -1)).toBe(0);
    expect(Number(agent?.current_month_spend ?? -1)).toBe(0);
  });

  it("reuses and updates an existing active incident idempotently", () => {
    const { companyId, agentId } = seedCompanyAndAgent();
    const policy = budgetService.create(companyId, {
      scope: "agent",
      scopeId: agentId,
      amount: 100,
      hardStop: true,
      notifications: true,
    });

    const db = getSqlite();
    const now = Math.floor(Date.now() / 1000);
    db.prepare(
      `INSERT INTO budget_incidents (
         id, company_id, budget_policy_id, observed_amount, threshold, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).run("budget-incident-existing", companyId, policy.id, 105, 100, now, now);

    const costEventId = insertCostEvent({ companyId, agentId, costCents: 125 });
    const result = budgetService.evaluate(companyId, { costEventId });

    expect(result.incidents).toHaveLength(1);
    expect(result.incidents[0]?.id).toBe("budget-incident-existing");
    expect(result.incidents[0]?.created).toBe(false);

    const incidents = db
      .prepare("SELECT id, status, observed_amount FROM budget_incidents WHERE company_id = ? AND budget_policy_id = ?")
      .all(companyId, policy.id) as Array<{ id: string; status: string; observed_amount: number }>;
    expect(incidents).toHaveLength(1);
    expect(incidents[0]?.id).toBe("budget-incident-existing");
    expect(incidents[0]?.status).toBe("active");
    expect(Number(incidents[0]?.observed_amount ?? 0)).toBeGreaterThanOrEqual(125);
  });

  it("raise_budget_and_resume resolves incident, updates policy, and resumes scope", () => {
    const { companyId, agentId } = seedCompanyAndAgent();
    const policy = budgetService.create(companyId, {
      scope: "agent",
      scopeId: agentId,
      amount: 100,
      hardStop: true,
      notifications: true,
    });

    const costEventId = insertCostEvent({ companyId, agentId, costCents: 130 });
    budgetService.evaluate(companyId, { costEventId });

    const db = getSqlite();
    const incident = db
      .prepare("SELECT id, linked_approval_id FROM budget_incidents WHERE company_id = ? AND budget_policy_id = ? AND status = 'active'")
      .get(companyId, policy.id) as { id: string; linked_approval_id: string | null } | undefined;
    expect(incident?.id).toBeTruthy();

    const resolved = budgetService.resolveIncident(companyId, incident!.id, "raise_budget_and_resume", { amount: 300 });
    expect(resolved?.status).toBe("resolved_resumed");

    const updatedPolicy = db
      .prepare("SELECT amount FROM budget_policies WHERE id = ? AND company_id = ?")
      .get(policy.id, companyId) as { amount: number } | undefined;
    expect(Number(updatedPolicy?.amount ?? 0)).toBe(300);

    const approval = db
      .prepare("SELECT status FROM approvals WHERE id = ? AND company_id = ?")
      .get(incident!.linked_approval_id, companyId) as { status: string } | undefined;
    expect(approval?.status).toBe("approved");

    const agent = db
      .prepare("SELECT status, pause_reason FROM agents WHERE id = ? AND company_id = ?")
      .get(agentId, companyId) as { status: string; pause_reason: string | null } | undefined;
    expect(agent?.status).toBe("active");
    expect(agent?.pause_reason).toBeNull();

    const guard = budgetService.checkInvocationAllowed(companyId, agentId, null);
    expect(guard.allowed).toBe(true);
  });

  it("keep_paused resolves incident without resuming scope and rejects linked override approval", () => {
    const { companyId, agentId } = seedCompanyAndAgent();
    const policy = budgetService.create(companyId, {
      scope: "agent",
      scopeId: agentId,
      amount: 90,
      hardStop: true,
      notifications: true,
    });

    const costEventId = insertCostEvent({ companyId, agentId, costCents: 100 });
    budgetService.evaluate(companyId, { costEventId });

    const db = getSqlite();
    const incident = db
      .prepare("SELECT id, linked_approval_id FROM budget_incidents WHERE company_id = ? AND budget_policy_id = ? AND status = 'active'")
      .get(companyId, policy.id) as { id: string; linked_approval_id: string | null } | undefined;
    expect(incident?.id).toBeTruthy();

    const resolved = budgetService.resolveIncident(companyId, incident!.id, "keep_paused");
    expect(resolved?.status).toBe("resolved_paused");

    const approval = db
      .prepare("SELECT status FROM approvals WHERE id = ? AND company_id = ?")
      .get(incident!.linked_approval_id, companyId) as { status: string } | undefined;
    expect(approval?.status).toBe("rejected");

    const agent = db
      .prepare("SELECT status, pause_reason FROM agents WHERE id = ? AND company_id = ?")
      .get(agentId, companyId) as { status: string; pause_reason: string | null } | undefined;
    expect(agent?.status).toBe("paused");
    expect(agent?.pause_reason).toBe("budget");
  });
});

function seedCompanyAndAgent() {
  const company = companyService.create({ name: `Budget Unit Co ${Date.now()}` });
  if (!company?.id) {
    throw new Error("Failed to create company for budget tests");
  }
  const agent = agentService.create(company.id, {
    name: `Budget Unit Agent ${Date.now()}`,
    runtimeType: "claude_local",
  });
  if (!agent?.id) {
    throw new Error("Failed to create agent for budget tests");
  }
  return { companyId: company.id as string, agentId: agent.id as string };
}

function insertCostEvent(input: { companyId: string; agentId: string; costCents: number }) {
  const id = randomUUID();
  const now = Math.floor(Date.now() / 1000);
  getSqlite()
    .prepare(
      `INSERT INTO cost_events (id, company_id, agent_id, cost_cents, input_tokens, output_tokens, occurred_at, created_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
    )
    .run(id, input.companyId, input.agentId, input.costCents, now, now);
  return id;
}
