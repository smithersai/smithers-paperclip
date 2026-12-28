import { Effect } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { Hono } from "hono";
import { Database } from "bun:sqlite";
import type { SmithersEvent } from "smthrs";
import type { ServerConfig } from "../../config.js";
import { initDatabase, closeDatabase, type AppDatabase } from "../../domain/db/client.js";
import { migrateDatabase } from "../../domain/db/migrate.js";

type TestIds = {
  companyId: string;
  agentId: string;
  projectId: string;
};

export async function main() {
  const originalCwd = process.cwd();
  const workspace = mkdtempSync(join(tmpdir(), "smithers-heartbeat-"));
  process.chdir(workspace);

  let gateway: { listen: (options: { port: number }) => Promise<unknown>; close: () => Promise<void> } | null = null;
  let apiServer: ReturnType<typeof Bun.serve> | null = null;

  try {
    const db = initDatabase({ path: join(workspace, "paperclip.db") });
    await migrateDatabase(db);
    const ids = seedBaseRecords(db);

    const { runWorkflow } = await import("smthrs");
    const workflow = (await import("../agent-heartbeat.workflow.js")).default;

    const directIssueId = "issue-direct";
    seedIssue(db, ids, directIssueId, 1);

    const directEvents: SmithersEvent[] = [];
    const directRunId = "heartbeat-direct-run";
    const directResult = await Effect.runPromise(runWorkflow(workflow, {
      runId: directRunId,
      input: {
        companyId: ids.companyId,
        agentId: ids.agentId,
        issueId: directIssueId,
        source: "on_demand",
        triggerDetail: "manual",
        reason: "Direct workflow test",
      },
      logDir: null,
      rootDir: workspace,
      onProgress: (event: SmithersEvent) => directEvents.push(event),
    }));

    assert(directResult.status === "finished", `Direct workflow status was ${directResult.status}`);
    assertFinishedNodes(directEvents, ["preflight", "checkout", "execute", "postprocess"]);
    assertRunSucceeded(db, directRunId, directIssueId);

    const { apiPort } = await reservePortPair();
    const config: ServerConfig = {
      deploymentMode: "local_trusted",
      exposure: "private",
      databaseMode: "sqlite-compat",
      port: apiPort,
      host: "127.0.0.1",
      instanceDir: workspace,
      storageProvider: "local",
      secretProvider: "local",
      telemetry: false,
    };

    const { createWorkflowGateway, gatewayPortForConfig } = await import("../gateway.js");
    const workflowGateway = createWorkflowGateway();
    gateway = workflowGateway;
    await workflowGateway.listen({ port: gatewayPortForConfig(config) });

    const { createApiApp } = await import("../../api/app.js");
    const root = new Hono();
    root.route("/api", createApiApp(db, config));
    apiServer = Bun.serve({
      port: apiPort,
      hostname: "127.0.0.1",
      fetch: root.fetch,
    });

    const apiIssueId = "issue-api";
    seedIssue(db, ids, apiIssueId, 2);

    const response = await fetch(`http://127.0.0.1:${apiPort}/api/agents/${ids.agentId}/heartbeat/invoke?companyId=${ids.companyId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        issueId: apiIssueId,
        source: "on_demand",
        triggerDetail: "manual",
        reason: "API workflow test",
      }),
    });
    const responseBody = await response.json() as any;
    assert(response.status === 202, `Invoke status was ${response.status}: ${JSON.stringify(responseBody)}`);
    const apiRun = responseBody?.data ?? responseBody;
    assert(typeof apiRun?.id === "string", `Invoke response did not include a run id: ${JSON.stringify(responseBody)}`);

    await waitFor(() => {
      const row = db.prepare("SELECT status FROM heartbeat_runs WHERE id = ?").get(apiRun.id) as any;
      return row?.status === "succeeded";
    }, `API run ${apiRun.id} did not succeed`);
    assertRunSucceeded(db, apiRun.id, apiIssueId);

    const smithersDb = new Database(join(workspace, "smithers.db"), { readonly: true });
    try {
      for (const nodeId of ["preflight", "checkout", "execute", "postprocess"]) {
        const table = nodeId === "postprocess" ? "run_result" : nodeId === "execute" ? "execution" : nodeId;
        const row = smithersDb.query(`SELECT node_id FROM ${table} WHERE run_id = ? AND node_id = ?`).get(apiRun.id, nodeId);
        assert(Boolean(row), `Missing Smithers output for ${nodeId}`);
      }
    } finally {
      smithersDb.close();
    }

    console.log("heartbeat workflow direct run: ok");
    console.log("heartbeat invoke API run: ok");
  } finally {
    apiServer?.stop(true);
    if (gateway) {
      await Promise.race([
        gateway.close(),
        new Promise((resolve) => setTimeout(resolve, 1_000)),
      ]);
    }
    closeDatabase();
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  }
}

function seedBaseRecords(db: AppDatabase): TestIds {
  const now = Math.floor(Date.now() / 1000);
  const ids = {
    companyId: "company-heartbeat-test",
    agentId: "agent-heartbeat-test",
    projectId: "project-heartbeat-test",
  };

  db.prepare(`
    INSERT INTO companies (id, name, description, status, issue_prefix, issue_counter, created_at, updated_at)
    VALUES (?, 'Heartbeat Test Co', 'Workflow test company', 'active', 'HBT', 0, ?, ?)
  `).run(ids.companyId, now, now);

  db.prepare(`
    INSERT INTO agents
    (id, company_id, name, url_key, role, status, capabilities, runtime_type, runtime_config, permissions, metadata, created_at, updated_at)
    VALUES (?, ?, 'Heartbeat Test Agent', 'heartbeat-test-agent', 'engineer', 'active', '[]', 'test_mock', ?, '{}', '{}', ?, ?)
  `).run(
    ids.agentId,
    ids.companyId,
    JSON.stringify({
      output: "Heartbeat mock execution completed",
      inputTokens: 11,
      outputTokens: 5,
      costCents: 0,
      sessionId: "test-session-heartbeat",
    }),
    now,
    now,
  );

  db.prepare(`
    INSERT INTO projects (id, company_id, url_key, name, status, created_at, updated_at)
    VALUES (?, ?, 'heartbeat-project', 'Heartbeat Project', 'active', ?, ?)
  `).run(ids.projectId, ids.companyId, now, now);

  return ids;
}

function seedIssue(db: AppDatabase, ids: TestIds, issueId: string, issueNumber: number) {
  const now = Math.floor(Date.now() / 1000);
  db.prepare(`
    INSERT INTO issues
    (id, company_id, project_id, title, description, status, priority, issue_number, identifier, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'Exercise the Smithers heartbeat workflow.', 'backlog', 'medium', ?, ?, ?, ?)
  `).run(
    issueId,
    ids.companyId,
    ids.projectId,
    `Heartbeat issue ${issueNumber}`,
    issueNumber,
    `HBT-${issueNumber}`,
    now,
    now,
  );
}

function assertRunSucceeded(db: AppDatabase, runId: string, issueId: string) {
  const run = db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(runId) as any;
  assert(run?.status === "succeeded", `Run ${runId} status was ${run?.status ?? "missing"}`);
  assert(run.input_tokens === 11, `Run ${runId} input_tokens was ${run.input_tokens}`);
  assert(run.output_tokens === 5, `Run ${runId} output_tokens was ${run.output_tokens}`);

  const agent = db.prepare("SELECT status FROM agents WHERE id = ?").get("agent-heartbeat-test") as any;
  assert(agent?.status === "active", `Agent status was ${agent?.status ?? "missing"}`);

  const issue = db.prepare("SELECT status, execution_lock_at, checkout_run_id, execution_run_id FROM issues WHERE id = ?").get(issueId) as any;
  assert(issue?.status === "in_progress", `Issue ${issueId} status was ${issue?.status ?? "missing"}`);
  assert(issue.execution_lock_at === null, `Issue ${issueId} lock was not released`);
  assert(issue.checkout_run_id === runId, `Issue ${issueId} checkout_run_id was ${issue.checkout_run_id}`);
  assert(issue.execution_run_id === runId, `Issue ${issueId} execution_run_id was ${issue.execution_run_id}`);
}

function assertFinishedNodes(events: SmithersEvent[], nodeIds: string[]) {
  const finished = new Set(
    events
      .filter((event): event is Extract<SmithersEvent, { type: "NodeFinished" }> => event.type === "NodeFinished")
      .map((event) => event.nodeId),
  );
  for (const nodeId of nodeIds) {
    assert(finished.has(nodeId), `Node did not finish: ${nodeId}`);
  }
}

async function waitFor(check: () => boolean, failureMessage: string, timeoutMs = 5_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(failureMessage);
}

async function reservePortPair(): Promise<{ apiPort: number }> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const apiPort = await freePort();
    if (apiPort < 65535 && await canListen(apiPort + 1)) {
      return { apiPort };
    }
  }
  throw new Error("Could not reserve adjacent API/Gateway ports");
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

if (import.meta.main) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
