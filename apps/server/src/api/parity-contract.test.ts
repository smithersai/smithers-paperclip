import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ServerConfig } from "../config.js";
import { createApiApp } from "./app.js";
import { closeDatabase, getSqlite, initDatabase } from "../domain/db/client.js";
import { migrateDatabase } from "../domain/db/migrate.js";

const TEST_CONFIG = (instanceDir: string): ServerConfig => ({
  deploymentMode: "local_trusted",
  exposure: "private",
  databaseMode: "sqlite-compat",
  port: 3100,
  host: "127.0.0.1",
  instanceDir,
  storageProvider: "local",
  secretProvider: "local",
  telemetry: false,
});

function nowEpoch() {
  return Math.floor(Date.now() / 1000);
}

async function setupApi() {
  const instanceDir = mkdtempSync(join(tmpdir(), "paperclip-smithers-api-"));
  initDatabase({ path: ":memory:" });
  await migrateDatabase(getSqlite());
  const app = createApiApp(getSqlite(), TEST_CONFIG(instanceDir));
  return { app, instanceDir };
}

function seedCompany(companyId = "co_1", name = "Acme", issuePrefix = "ACME") {
  const now = nowEpoch();
  getSqlite()
    .prepare(
      "INSERT INTO companies (id, name, issue_prefix, monthly_budget, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?)",
    )
    .run(companyId, name, issuePrefix, 0, now, now);
}

function seedAgent(params: {
  id: string;
  companyId: string;
  name: string;
  status?: string;
  runtimeConfig?: Record<string, unknown>;
  runtimeType?: string;
}) {
  const now = nowEpoch();
  getSqlite()
    .prepare(
      `INSERT INTO agents
       (id, company_id, name, url_key, role, status, runtime_type, runtime_config, permissions, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'general', ?, ?, ?, '{}', '{}', ?, ?)`,
    )
    .run(
      params.id,
      params.companyId,
      params.name,
      params.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      params.status ?? "active",
      params.runtimeType ?? "claude_local",
      JSON.stringify(params.runtimeConfig ?? {}),
      now,
      now,
    );
}

afterEach(() => {
  closeDatabase();
});

describe("parity contract routes", () => {
  it("rolls back agent config revisions and 404s on missing revisions", async () => {
    const { app, instanceDir } = await setupApi();
    try {
      seedCompany();
      seedAgent({
        id: "agent_1",
        companyId: "co_1",
        name: "Current Agent",
        runtimeConfig: { heartbeat: { enabled: false, intervalSec: 0 } },
      });

      const revisionConfig = {
        name: "Rolled Back Agent",
        role: "general",
        runtime_config: { heartbeat: { enabled: true, intervalSec: 120 } },
        capabilities: ["triage"],
        permissions: { canCreateAgents: true },
      };
      getSqlite()
        .prepare(
          "INSERT INTO agent_config_revisions (id, agent_id, company_id, config, changed_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run("rev_1", "agent_1", "co_1", JSON.stringify(revisionConfig), "__local_board__", nowEpoch());

      const missing = await app.request(
        "/agents/agent_1/config-revisions/rev_missing/rollback?companyId=co_1",
        { method: "POST" },
      );
      expect(missing.status).toBe(404);

      const response = await app.request(
        "/agents/agent_1/config-revisions/rev_1/rollback?companyId=co_1",
        { method: "POST" },
      );
      expect(response.status).toBe(200);
      const payload = await response.json() as Record<string, unknown>;
      expect(payload.name).toBe("Rolled Back Agent");
      expect(payload.runtimeConfig).toMatchObject({
        heartbeat: { enabled: true, intervalSec: 120 },
      });

      const updated = getSqlite()
        .prepare("SELECT name, runtime_config FROM agents WHERE id = ?")
        .get("agent_1") as { name: string; runtime_config: string };
      expect(updated.name).toBe("Rolled Back Agent");
      expect(JSON.parse(updated.runtime_config)).toMatchObject({
        heartbeat: { enabled: true, intervalSec: 120 },
      });
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("returns workspace operation logs with 404 on missing operations", async () => {
    const { app, instanceDir } = await setupApi();
    try {
      seedCompany();
      const missing = await app.request("/workspace-operations/missing/log");
      expect(missing.status).toBe(404);

      const now = nowEpoch();
      getSqlite()
        .prepare(
          `INSERT INTO workspace_operations
           (id, workspace_id, company_id, operation, status, logs, log_store, log_ref, started_at, finished_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "op_1",
          "ws_1",
          "co_1",
          "workspace_provision",
          "succeeded",
          JSON.stringify([{ ts: "2026-01-01T00:00:00.000Z", stream: "stdout", chunk: "hello world" }]),
          "inline",
          "op_1",
          now,
          now,
          now,
        );

      const response = await app.request("/workspace-operations/op_1/log?offset=0&limitBytes=12");
      expect(response.status).toBe(200);
      const payload = await response.json() as Record<string, unknown>;
      expect(payload.operationId).toBe("op_1");
      expect(typeof payload.content).toBe("string");
      expect((payload.content as string).length).toBeGreaterThan(0);
      expect(payload.nextOffset).toBeTypeOf("number");
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });

  it("derives scheduler heartbeat policy from runtime config", async () => {
    const { app, instanceDir } = await setupApi();
    try {
      seedCompany("co_1", "Acme", "ACME");
      seedCompany("co_2", "Bravo", "BRV");
      seedAgent({
        id: "agent_active",
        companyId: "co_1",
        name: "Scheduler Agent",
        runtimeConfig: { heartbeat: { enabled: true, intervalSec: 45 } },
      });
      seedAgent({
        id: "agent_paused",
        companyId: "co_2",
        name: "Paused Agent",
        status: "paused",
        runtimeConfig: { heartbeat: { enabled: true, intervalSec: 30 } },
      });

      const response = await app.request("/instance/scheduler-heartbeats");
      expect(response.status).toBe(200);
      const payload = await response.json() as Array<Record<string, unknown>>;

      const active = payload.find((item) => item.id === "agent_active");
      expect(active).toBeTruthy();
      expect(active?.intervalSec).toBe(45);
      expect(active?.heartbeatEnabled).toBe(true);
      expect(active?.schedulerActive).toBe(true);

      const paused = payload.find((item) => item.id === "agent_paused");
      expect(paused).toBeUndefined();
    } finally {
      rmSync(instanceDir, { recursive: true, force: true });
    }
  });
});
