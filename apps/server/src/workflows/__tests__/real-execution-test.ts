import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { Database } from "bun:sqlite";

type ServerHandle = {
  close: () => Promise<void>;
};

export async function main() {
  const workspace = mkdtempSync(join(tmpdir(), "smithers-real-execution-"));
  const envKeys = [
    "DEPLOYMENT_MODE",
    "HOST",
    "INSTANCE_DIR",
    "PORT",
    "SECRET_PROVIDER",
    "SMITHERS_DB_PATH",
    "SMITHERS_GATEWAY_PORT",
    "STORAGE_PROVIDER",
    "TELEMETRY",
  ];
  const originalEnv = snapshotEnv(envKeys);
  let server: ServerHandle | null = null;

  try {
    const { apiPort, gatewayPort } = await reservePortPair();
    process.env.DEPLOYMENT_MODE = "local_trusted";
    process.env.HOST = "127.0.0.1";
    process.env.INSTANCE_DIR = workspace;
    process.env.PORT = String(apiPort);
    process.env.SECRET_PROVIDER = "local";
    process.env.SMITHERS_DB_PATH = join(workspace, "smithers.db");
    process.env.SMITHERS_GATEWAY_PORT = String(gatewayPort);
    process.env.STORAGE_PROVIDER = "local";
    process.env.TELEMETRY = "false";

    const { main: startServer } = await import("../../index.js");
    const started = await startServer();
    assert(started && typeof started === "object" && "close" in started, "Server main() did not return a server handle");
    server = started;

    const apiBase = `http://127.0.0.1:${apiPort}/api`;
    const company = await postJson(`${apiBase}/companies`, {
      name: "Real Execution Co",
      description: "Process runtime heartbeat test",
    }, 201);
    assert(typeof company?.id === "string", `Company response did not include id: ${JSON.stringify(company)}`);

    const agent = await postJson(`${apiBase}/companies/${company.id}/agents`, {
      name: "Process Runtime Agent",
      role: "engineer",
      runtimeType: "process",
      runtimeConfig: {
        command: "echo",
        args: ["hello from agent"],
      },
    }, 201);
    assert(typeof agent?.id === "string", `Agent response did not include id: ${JSON.stringify(agent)}`);

    const issue = await postJson(`${apiBase}/companies/${company.id}/issues`, {
      title: "Exercise process runtime heartbeat",
      description: "The assigned process agent should execute locally.",
      agentAssigneeId: agent.id,
    }, 201);
    assert(typeof issue?.id === "string", `Issue response did not include id: ${JSON.stringify(issue)}`);

    const invoke = await postJson(`${apiBase}/agents/${agent.id}/heartbeat/invoke?companyId=${company.id}`, {
      issueId: issue.id,
      source: "on_demand",
      triggerDetail: "manual",
      reason: "Real process runtime execution test",
    }, [201, 202]);
    const invokedRun = invoke?.data ?? invoke;
    assert(typeof invokedRun?.id === "string", `Invoke response did not include run id: ${JSON.stringify(invoke)}`);

    const { getSqlite } = await import("../../domain/db/client.js");
    const db = getSqlite();
    const run = await waitFor(() => {
      const row = db.prepare("SELECT * FROM heartbeat_runs WHERE id = ?").get(invokedRun.id) as any;
      return row && ["succeeded", "failed", "cancelled"].includes(row.status) ? row : null;
    }, `Heartbeat run ${invokedRun.id} did not complete`);

    assert(run.status === "succeeded", `Heartbeat run ${invokedRun.id} status was ${run.status}: ${run.error ?? "no error"}`);

    const agentAfter = db.prepare("SELECT status FROM agents WHERE id = ?").get(agent.id) as any;
    assert(agentAfter?.status === "active", `Agent status was ${agentAfter?.status ?? "missing"}`);

    const smithersDb = new Database(join(workspace, "smithers.db"), { readonly: true });
    try {
      const execution = smithersDb
        .query("SELECT output, error FROM execution WHERE run_id = ? AND node_id = 'hb.execute'")
        .get(invokedRun.id) as any;
      assert(execution, "Missing Smithers execution output row");
      assert(String(execution.output ?? "").includes("hello from agent"), `Execution output was ${execution.output ?? "missing"}`);
      assert(execution.error === null, `Execution error was ${execution.error}`);
    } finally {
      smithersDb.close();
    }

    console.log("real process runtime heartbeat: ok");
  } finally {
    if (server) {
      await Promise.race([
        server.close(),
        new Promise((resolve) => setTimeout(resolve, 1_000)),
      ]);
    }
    await closeAppDatabase();
    restoreEnv(originalEnv);
    rmSync(workspace, { recursive: true, force: true });
  }
}

async function postJson(url: string, body: unknown, expectedStatus: number | number[]) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const responseBody = await response.json().catch(() => null) as any;
  const expectedStatuses = Array.isArray(expectedStatus) ? expectedStatus : [expectedStatus];
  assert(
    expectedStatuses.includes(response.status),
    `POST ${url} returned ${response.status}: ${JSON.stringify(responseBody)}`,
  );
  return responseBody;
}

async function waitFor<T>(check: () => T | null | false | undefined, failureMessage: string, timeoutMs = 10_000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(failureMessage);
}

async function reservePortPair(): Promise<{ apiPort: number; gatewayPort: number }> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const apiPort = await freePort();
    const gatewayPort = apiPort + 1;
    if (gatewayPort < 65535 && await canListen(gatewayPort)) {
      return { apiPort, gatewayPort };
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

function snapshotEnv(keys: string[]): Record<string, string | undefined> {
  return Object.fromEntries(keys.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

async function closeAppDatabase() {
  try {
    const { closeDatabase } = await import("../../domain/db/client.js");
    closeDatabase();
  } catch {
    // Database was never initialized.
  }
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
