import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const testDbPath = fileURLToPath(new URL("../../server/.paperclip-test/paperclip.db", import.meta.url));
const defaultDbPath = fileURLToPath(new URL("../../server/.paperclip/paperclip.db", import.meta.url));

function activeDbPath() {
  return existsSync(testDbPath) ? testDbPath : defaultDbPath;
}

function runDbJson<T>(script: string, env: Record<string, string> = {}): T {
  const output = execFileSync("bun", ["-e", script], {
    cwd: serverDir,
    env: { ...process.env, DB_PATH: activeDbPath(), ...env },
  });
  return JSON.parse(output.toString("utf8")) as T;
}

function ensureFinanceSchema() {
  const script = `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB_PATH);
    const columns = new Set(db.prepare("PRAGMA table_info(finance_events)").all().map((row) => row.name));
    function addColumn(name, definition) {
      if (columns.has(name)) return;
      db.exec("ALTER TABLE finance_events ADD COLUMN " + name + " " + definition);
      columns.add(name);
    }
    addColumn("agent_id", "TEXT");
    addColumn("issue_id", "TEXT");
    addColumn("project_id", "TEXT");
    addColumn("goal_id", "TEXT");
    addColumn("heartbeat_run_id", "TEXT");
    addColumn("cost_event_id", "TEXT");
    addColumn("billing_code", "TEXT");
    addColumn("event_kind", "TEXT");
    addColumn("direction", "TEXT");
    addColumn("amount_cents", "REAL");
    addColumn("currency", "TEXT DEFAULT 'USD'");
    addColumn("model", "TEXT");
    addColumn("execution_adapter_type", "TEXT");
    addColumn("pricing_tier", "TEXT");
    addColumn("region", "TEXT");
    addColumn("estimated", "INTEGER DEFAULT 0");
    addColumn("external_invoice_id", "TEXT");
    addColumn("metadata_json", "TEXT");
    addColumn("occurred_at", "INTEGER");
    db.close();
  `;

  execFileSync("bun", ["-e", script], {
    cwd: serverDir,
    env: { ...process.env, DB_PATH: activeDbPath() },
  });
}

function seedFinanceEvent(input: {
  companyId: string;
  agentId: string;
  issueId: string;
  projectId: string;
  costEventId: string;
}) {
  const script = `
    import { Database } from "bun:sqlite";
    import { randomUUID } from "node:crypto";
    const db = new Database(process.env.DB_PATH);
    db.exec("PRAGMA busy_timeout = 5000");
    const now = Math.floor(Date.now() / 1000);
    const id = randomUUID();
    const columns = new Set(db.prepare("PRAGMA table_info(finance_events)").all().map((row) => row.name));
    const values = {
      id,
      company_id: process.env.COMPANY_ID,
      agent_id: process.env.AGENT_ID,
      issue_id: process.env.ISSUE_ID,
      project_id: process.env.PROJECT_ID,
      cost_event_id: process.env.COST_EVENT_ID,
      billing_code: "FIN-ATTR-1",
      kind: "inference_charge",
      event_kind: "inference_charge",
      direction: "debit",
      description: "Attributed inference charge",
      debit_cents: 199,
      credit_cents: 0,
      amount_cents: 199,
      unit: "request",
      quantity: 1,
      provider: "openai",
      biller: "openai",
      model: "gpt-4.1",
      currency: "USD",
      estimated: 0,
      metadata_json: JSON.stringify({ source: "cost-attribution-e2e" }),
      occurred_at: now,
      created_at: now,
    };
    const keys = Object.keys(values).filter((key) => columns.has(key));
    db.prepare(
      "INSERT INTO finance_events (" + keys.join(", ") + ") VALUES (" + keys.map(() => "?").join(", ") + ")"
    ).run(...keys.map((key) => values[key]));
    db.close();
    console.log(JSON.stringify({ id }));
  `;

  return runDbJson<{ id: string }>(script, {
    COMPANY_ID: input.companyId,
    AGENT_ID: input.agentId,
    ISSUE_ID: input.issueId,
    PROJECT_ID: input.projectId,
    COST_EVENT_ID: input.costEventId,
  }).id;
}

test.describe.serial("Cost Attribution", () => {
  let companyId: string;
  let agentId: string;
  let secondAgentId: string;
  let projectId: string;
  let issueId: string;
  let costEventId: string;
  let secondCostEventId: string;
  let financeEventId: string;

  test.beforeAll(() => {
    ensureFinanceSchema();
  });

  test("setup: create company and primary agent", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Cost Attribution Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Cost Owner", role: "engineer", runtimeType: "claude_local" },
    });
    expect(agentRes.status()).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  test("setup: create attributed project", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/projects`, {
      data: { name: "Costed Project", description: "Project with attributed spend" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Costed Project");
    projectId = body.id;
  });

  test("setup: create attributed issue", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Costed issue", projectId, billingCode: "FIN-ATTR-1" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.projectId).toBe(projectId);
    expect(body.billingCode).toBe("FIN-ATTR-1");
    issueId = body.id;
  });

  test("cost summary starts empty", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.totalCostCents).toBe(0);
    expect(body.eventCount).toBe(0);
  });

  test("cost breakdowns start empty", async ({ request }) => {
    const byAgent = await request.get(`/api/companies/${companyId}/costs/by-agent`);
    const byModel = await request.get(`/api/companies/${companyId}/costs/by-model`);
    const byProject = await request.get(`/api/companies/${companyId}/costs/by-project`);
    expect(await byAgent.json()).toEqual([]);
    expect(await byModel.json()).toEqual([]);
    expect(await byProject.json()).toEqual([]);
  });

  test("record cost event with full attribution", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/costs`, {
      data: {
        agentId,
        issueId,
        projectId,
        billingCode: "FIN-ATTR-1",
        provider: "openai",
        biller: "openai",
        billingType: "metered_api",
        model: "gpt-4.1",
        inputTokens: 1200,
        cachedInputTokens: 250,
        outputTokens: 350,
        costCents: 199,
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.agentId).toBe(agentId);
    expect(body.issueId).toBe(issueId);
    expect(body.projectId).toBe(projectId);
    expect(body.model).toBe("gpt-4.1");
    costEventId = body.id;
  });

  test("recorded cost event exposes token attribution", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/events`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((event: any) => event.id === costEventId);
    expect(found.inputTokens).toBe(1200);
    expect(found.cachedInputTokens).toBe(250);
    expect(found.outputTokens).toBe(350);
    expect(found.costCents).toBe(199);
  });

  test("cost summary includes attributed event", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs`);
    const body = await res.json();
    expect(body.totalCostCents).toBe(199);
    expect(body.totalInputTokens).toBe(1200);
    expect(body.totalCachedInputTokens).toBe(250);
    expect(body.totalOutputTokens).toBe(350);
    expect(body.eventCount).toBe(1);
  });

  test("cost-by-agent aggregation includes agent", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/by-agent`);
    const body = await res.json();
    const found = body.find((row: any) => row.agentId === agentId);
    expect(found.agentName).toBe("Cost Owner");
    expect(found.totalCostCents).toBe(199);
    expect(found.eventCount).toBe(1);
  });

  test("cost-by-model aggregation includes model and provider", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/by-model`);
    const body = await res.json();
    const found = body.find((row: any) => row.model === "gpt-4.1");
    expect(found.provider).toBe("openai");
    expect(found.totalCostCents).toBe(199);
    expect(found.totalOutputTokens).toBe(350);
  });

  test("cost-by-project aggregation includes project", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/by-project`);
    const body = await res.json();
    const found = body.find((row: any) => row.projectId === projectId);
    expect(found.projectName).toBe("Costed Project");
    expect(found.totalCostCents).toBe(199);
    expect(found.totalInputTokens).toBe(1200);
  });

  test("cost event list can filter by agent", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/events?agentId=${agentId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.map((event: any) => event.id)).toContain(costEventId);
    expect(body.every((event: any) => event.agentId === agentId)).toBe(true);
  });

  test("setup: create second agent for split attribution", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Second Cost Owner", role: "qa", runtimeType: "codex_local" },
    });
    expect(res.status()).toBe(201);
    secondAgentId = (await res.json()).id;
  });

  test("record second cost event on a different model", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/costs`, {
      data: {
        agentId: secondAgentId,
        provider: "anthropic",
        biller: "anthropic",
        billingType: "metered_api",
        model: "claude-3-5-sonnet",
        inputTokens: 400,
        outputTokens: 120,
        costCents: 51,
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.agentId).toBe(secondAgentId);
    secondCostEventId = body.id;
  });

  test("summary totals both cost events", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs`);
    const body = await res.json();
    expect(body.totalCostCents).toBe(250);
    expect(body.eventCount).toBe(2);
    expect(body.currentMonthSpend).toBe(250);
  });

  test("cost-by-agent separates agents", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/by-agent`);
    const body = await res.json();
    expect(body.find((row: any) => row.agentId === agentId).totalCostCents).toBe(199);
    expect(body.find((row: any) => row.agentId === secondAgentId).totalCostCents).toBe(51);
  });

  test("cost-by-model separates provider model pairs", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/by-model`);
    const body = await res.json();
    expect(body.find((row: any) => row.model === "gpt-4.1").totalCostCents).toBe(199);
    expect(body.find((row: any) => row.model === "claude-3-5-sonnet").totalCostCents).toBe(51);
  });

  test("project breakdown keeps attributed project row", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/by-project`);
    const body = await res.json();
    const projectRow = body.find((row: any) => row.projectId === projectId);
    expect(projectRow.totalCostCents).toBe(199);
    expect(body.map((row: any) => row.totalCostCents)).toContain(51);
  });

  test("agent detail exposes monthly spend", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/agents/${agentId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.spentMonthlyCents).toBe(199);
  });

  test("seed finance event for the primary cost event", () => {
    financeEventId = seedFinanceEvent({ companyId, agentId, issueId, projectId, costEventId });
    expect(financeEventId).toBeTruthy();
  });

  test("finance events include cost attribution", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/finance-events`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((event: any) => event.id === financeEventId);
    expect(found.costEventId).toBe(costEventId);
    expect(found.agentId).toBe(agentId);
    expect(found.issueId).toBe(issueId);
    expect(found.projectId).toBe(projectId);
    expect(found.amountCents).toBe(199);
  });

  test("finance summary includes debit amount", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/costs/finance-summary`);
    const body = await res.json();
    expect(body.debitCents).toBe(199);
    expect(body.creditCents).toBe(0);
    expect(body.netCents).toBe(199);
    expect(body.eventCount).toBe(1);
  });

  test("finance by kind and biller aggregate the seeded event", async ({ request }) => {
    const byKind = await request.get(`/api/companies/${companyId}/costs/finance-by-kind`);
    const byBiller = await request.get(`/api/companies/${companyId}/costs/finance-by-biller`);
    const kindRows = await byKind.json();
    const billerRows = await byBiller.json();
    expect(kindRows.find((row: any) => row.eventKind === "inference_charge").debitCents).toBe(199);
    expect(billerRows.find((row: any) => row.biller === "openai").debitCents).toBe(199);
  });

  test("cost event ids are distinct", () => {
    expect(costEventId).toBeTruthy();
    expect(secondCostEventId).toBeTruthy();
    expect(secondCostEventId).not.toBe(costEventId);
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
