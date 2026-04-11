import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "../../../packages/db/src/test-embedded-postgres.js";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SERVER_BOOTSTRAP = "import { main } from './apps/server/src/index.ts'; await main({ registerSignalHandlers: true });";
const MIGRATION_RECONCILIATION_SEED_SCRIPT = `
import { Database } from "bun:sqlite";

const dbPath = process.argv[1];
if (!dbPath) throw new Error("Missing database path");

const db = new Database(dbPath);
db.exec("INSERT OR IGNORE INTO companies (id, name, issue_prefix) VALUES ('co_legacy', 'Legacy Co', 'LEG')");
db.exec("INSERT OR IGNORE INTO projects (id, company_id, url_key, name) VALUES ('pr_legacy', 'co_legacy', 'legacy-project', 'Legacy Project')");
db.exec("INSERT OR REPLACE INTO project_workspaces (id, project_id, company_id, local_cwd, shared_key, created_at, updated_at) VALUES ('pw_legacy', 'pr_legacy', 'co_legacy', '/tmp/legacy-workspace', 'legacy-shared-key', unixepoch(), unixepoch())");
db.exec("UPDATE project_workspaces SET cwd = NULL, shared_workspace_key = NULL WHERE id = 'pw_legacy'");
db.close();
`;
const MIGRATION_RECONCILIATION_READ_SCRIPT = `
import { Database } from "bun:sqlite";

const dbPath = process.argv[1];
if (!dbPath) throw new Error("Missing database path");

const db = new Database(dbPath, { readonly: true });
const row = db
  .prepare("SELECT local_cwd, cwd, shared_key, shared_workspace_key FROM project_workspaces WHERE id = 'pw_legacy'")
  .get();
console.log(JSON.stringify(row ?? null));
db.close();
`;

const workspaces: string[] = [];
const runningServers: StartedServer[] = [];
const postgresCleanups: Array<() => Promise<void>> = [];
const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const itEmbeddedPostgres = embeddedPostgresSupport.supported ? it : it.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping PostgreSQL database-operations e2e coverage on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

describe("Database operations", () => {
  afterEach(async () => {
    while (runningServers.length > 0) {
      const server = runningServers.pop();
      if (server) {
        await server.stop();
      }
    }
    while (postgresCleanups.length > 0) {
      const cleanup = postgresCleanups.pop();
      if (cleanup) {
        await cleanup();
      }
    }
    while (workspaces.length > 0) {
      const workspace = workspaces.pop();
      if (workspace) {
        rmSync(workspace, { recursive: true, force: true });
      }
    }
  });

  it("Database backup - trigger backup and create backup files", () => {
    const workspace = registerWorkspace("paperclip-db-backup-");
    const instanceDir = join(workspace, "instance");
    const backupDir = join(workspace, "backup-package");
    seedRuntimeDatabases(instanceDir, {
      product: "product-backup-v1",
      smithers: "smithers-backup-v1",
      wal: "product-backup-wal-v1",
    });

    const result = runBun([
      "apps/server/src/cli/index.ts",
      "db:backup",
      "--output",
      backupDir,
    ], runtimeEnv(instanceDir));

    expect(result.status).toBe(0);
    expect(result.output).toContain("Backup created:");
    expect(existsSync(join(backupDir, "paperclip.db"))).toBe(true);
    expect(existsSync(join(backupDir, "paperclip.db-wal"))).toBe(true);
    expect(existsSync(join(backupDir, "smithers.db"))).toBe(true);
    expect(existsSync(join(backupDir, "manifest.json"))).toBe(true);

    const manifest = JSON.parse(readFileSync(join(backupDir, "manifest.json"), "utf8")) as {
      files?: string[];
    };
    expect(manifest.files ?? []).toEqual(
      expect.arrayContaining(["paperclip.db", "paperclip.db-wal", "smithers.db"]),
    );
  });

  it("Database restore - restore from backup and preserve data integrity", () => {
    const workspace = registerWorkspace("paperclip-db-restore-");
    const instanceDir = join(workspace, "instance");
    const backupDir = join(workspace, "backup-package");
    const productDbPath = join(instanceDir, "paperclip.db");
    const smithersDbPath = join(instanceDir, "smithers.db");

    seedRuntimeDatabases(instanceDir, {
      product: "product-original-v1",
      smithers: "smithers-original-v1",
      wal: "product-original-wal-v1",
    });

    const backup = runBun([
      "apps/server/src/cli/index.ts",
      "db:backup",
      "--output",
      backupDir,
    ], runtimeEnv(instanceDir));
    expect(backup.status).toBe(0);

    writeFileSync(productDbPath, "product-mutated-v2", "utf8");
    writeFileSync(`${productDbPath}-wal`, "product-mutated-wal-v2", "utf8");
    writeFileSync(smithersDbPath, "smithers-mutated-v2", "utf8");

    const restore = runBun([
      "apps/server/src/cli/index.ts",
      "db:restore",
      backupDir,
      "--force",
    ], runtimeEnv(instanceDir));

    expect(restore.status).toBe(0);
    expect(restore.output).toContain("Restore source:");
    expect(readFileSync(productDbPath, "utf8")).toBe("product-original-v1");
    expect(readFileSync(`${productDbPath}-wal`, "utf8")).toBe("product-original-wal-v1");
    expect(readFileSync(smithersDbPath, "utf8")).toBe("smithers-original-v1");
  });

  it("Migration status - all required migrations are applied", async () => {
    const workspace = registerWorkspace("paperclip-db-migration-status-");
    const instanceDir = join(workspace, "instance");
    const ports = await reservePortPair();

    const server = await startServer(
      runtimeEnv(instanceDir, ports, { MIGRATIONS_AUTO_APPLY: "true" }),
      ports.apiPort,
    );
    runningServers.push(server);

    const response = await fetch(`${server.apiBase}/api/health/status`);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      status?: string;
      schema?: { status?: string; missingTables?: string[] };
      dependencies?: { schema?: { status?: string; missingTables?: string[] } };
    };
    expect(body.status).toBe("ok");
    expect(body.schema?.status).toBe("ok");
    expect(body.dependencies?.schema?.status).toBe("ok");
    expect(body.schema?.missingTables ?? []).toEqual([]);
  });

  itEmbeddedPostgres(
    "Migration listing and status - embedded PostgreSQL reports pending migrations then up-to-date",
    async () => {
      const workspace = registerWorkspace("paperclip-db-pg-migration-status-");
      const configPath = join(workspace, "paperclip-config.json");
      const embeddedDataDir = join(workspace, "embedded-postgres");
      const embeddedPort = await freePort();
      writeFileSync(
        configPath,
        JSON.stringify({
          database: {
            mode: "embedded-postgres",
            embeddedPostgresDataDir: embeddedDataDir,
            embeddedPostgresPort: embeddedPort,
          },
        }),
        "utf8",
      );

      const env = postgresCliEnv({
        PAPERCLIP_CONFIG: configPath,
        DATABASE_URL: "",
      });

      const before = runBun(["packages/db/src/migration-status.ts", "--json"], env, 120_000);
      expect(before.status).toBe(0);
      const beforeStatus = parseLastJsonLine<MigrationStatusPayload>(before.output);
      expect(beforeStatus.source ?? "").toMatch(/^embedded-postgres@\d+$/);
      expect(beforeStatus.status).toBe("needsMigrations");
      expect(beforeStatus.pendingMigrations?.length ?? 0).toBeGreaterThan(0);
      expect(beforeStatus.pendingMigrations?.[0]).toMatch(/\.sql$/);

      const migrate = runBun(["packages/db/src/migrate.ts"], env, 120_000);
      expect(migrate.status).toBe(0);
      expect(migrate.output).toContain("Migrating database via embedded-postgres@");

      const after = runBun(["packages/db/src/migration-status.ts", "--json"], env, 120_000);
      expect(after.status).toBe(0);
      const afterStatus = parseLastJsonLine<MigrationStatusPayload>(after.output);
      expect(afterStatus.source ?? "").toMatch(/^embedded-postgres@\d+$/);
      expect(afterStatus.status).toBe("upToDate");
      expect(afterStatus.pendingMigrations ?? []).toEqual([]);
    },
    120_000,
  );

  it("Migration auto-apply - pending migrations run on startup", async () => {
    const workspace = registerWorkspace("paperclip-db-migration-auto-apply-");
    const instanceDir = join(workspace, "instance");

    const failedPorts = await reservePortPair();
    const failedStart = await runServerUntilExit(
      runtimeEnv(instanceDir, failedPorts, { MIGRATIONS_AUTO_APPLY: "false" }),
      10_000,
    );
    expect(failedStart.timedOut).toBe(false);
    expect(failedStart.code).not.toBe(0);
    expect(failedStart.output).toContain("Database schema is missing required tables");

    const successfulPorts = await reservePortPair();
    const server = await startServer(
      runtimeEnv(instanceDir, successfulPorts, { MIGRATIONS_AUTO_APPLY: "true" }),
      successfulPorts.apiPort,
    );
    runningServers.push(server);

    const response = await fetch(`${server.apiBase}/api/health`);
    expect(response.status).toBe(200);
    const body = await response.json() as {
      status?: string;
      schema?: { status?: string };
      dependencies?: { schema?: { status?: string } };
    };
    expect(body.status).toBe("ok");
    expect(body.schema?.status).toBe("ok");
    expect(body.dependencies?.schema?.status).toBe("ok");
  });

  itEmbeddedPostgres(
    "PostgreSQL support - migration status resolves external DATABASE_URL targets",
    async () => {
      const db = await startEmbeddedPostgresTestDatabase("paperclip-db-pg-external-status-");
      postgresCleanups.push(db.cleanup);

      const status = runBun(
        ["packages/db/src/migration-status.ts", "--json"],
        postgresCliEnv({ DATABASE_URL: db.connectionString }),
        120_000,
      );
      expect(status.status).toBe(0);

      const payload = parseLastJsonLine<MigrationStatusPayload>(status.output);
      expect(payload.source).toBe("DATABASE_URL");
      expect(payload.status).toBe("upToDate");
      expect(payload.pendingMigrations ?? []).toEqual([]);
    },
    120_000,
  );

  it("Migration history reconciliation - startup reconciles legacy workspace rows", async () => {
    const workspace = registerWorkspace("paperclip-db-migration-reconciliation-");
    const instanceDir = join(workspace, "instance");
    const productDbPath = join(instanceDir, "paperclip.db");

    const bootstrapPorts = await reservePortPair();
    const bootstrapServer = await startServer(
      runtimeEnv(instanceDir, bootstrapPorts, { MIGRATIONS_AUTO_APPLY: "true" }),
      bootstrapPorts.apiPort,
    );
    await bootstrapServer.stop();

    const seedLegacyRow = runBun(
      ["-e", MIGRATION_RECONCILIATION_SEED_SCRIPT, productDbPath],
      runtimeEnv(instanceDir),
    );
    expect(seedLegacyRow.status).toBe(0);

    const reconciliationPorts = await reservePortPair();
    const reconciliationServer = await startServer(
      runtimeEnv(instanceDir, reconciliationPorts, { MIGRATIONS_AUTO_APPLY: "true" }),
      reconciliationPorts.apiPort,
    );
    await reconciliationServer.stop();

    const readReconciledRow = runBun(
      ["-e", MIGRATION_RECONCILIATION_READ_SCRIPT, productDbPath],
      runtimeEnv(instanceDir),
    );
    expect(readReconciledRow.status).toBe(0);

    const row = parseLastJsonLine<{
      local_cwd: string;
      cwd: string;
      shared_key: string;
      shared_workspace_key: string;
    } | null>(readReconciledRow.output);
    expect(row).not.toBeNull();
    expect(row?.cwd).toBe(row?.local_cwd);
    expect(row?.shared_workspace_key).toBe(row?.shared_key);
  });
});

type StartedServer = {
  apiBase: string;
  stop: () => Promise<void>;
  output: () => string;
};

type BunRunResult = {
  status: number | null;
  output: string;
};

type MigrationStatusPayload = {
  source?: string;
  status?: "upToDate" | "needsMigrations";
  tableCount?: number;
  pendingMigrations?: string[];
};

type ExitedServerResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  output: string;
  timedOut: boolean;
};

function registerWorkspace(prefix: string): string {
  const workspace = mkdtempSync(join(tmpdir(), prefix));
  workspaces.push(workspace);
  return workspace;
}

function seedRuntimeDatabases(
  instanceDir: string,
  values: { product: string; smithers: string; wal: string },
) {
  mkdirSync(instanceDir, { recursive: true });
  const productDbPath = join(instanceDir, "paperclip.db");
  const smithersDbPath = join(instanceDir, "smithers.db");
  writeFileSync(productDbPath, values.product, "utf8");
  writeFileSync(`${productDbPath}-wal`, values.wal, "utf8");
  writeFileSync(smithersDbPath, values.smithers, "utf8");
}

function runtimeEnv(
  instanceDir: string,
  ports?: { apiPort: number; gatewayPort: number },
  overrides: Record<string, string> = {},
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DEPLOYMENT_MODE: "local_trusted",
    EXPOSURE: "private",
    HOST: "127.0.0.1",
    DATABASE_MODE: "sqlite-compat",
    INSTANCE_DIR: instanceDir,
    PORT: String(ports?.apiPort ?? 3100),
    SMITHERS_GATEWAY_PORT: String(ports?.gatewayPort ?? 3101),
    SMITHERS_DB_PATH: join(instanceDir, "smithers.db"),
    STORAGE_PROVIDER: "local",
    SECRET_PROVIDER: "local",
    TELEMETRY: "false",
    ...overrides,
  };
}

function postgresCliEnv(overrides: Record<string, string>): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...overrides,
  };
}

function runBun(args: string[], env: NodeJS.ProcessEnv, timeoutMs = 30_000): BunRunResult {
  const result = spawnSync("bun", args, {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
    timeout: timeoutMs,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

function parseLastJsonLine<T>(output: string): T {
  const lastLine = output
    .trim()
    .split(/\r?\n/)
    .at(-1);
  if (!lastLine) {
    throw new Error("Expected JSON output from Bun subprocess");
  }
  return JSON.parse(lastLine) as T;
}

async function startServer(env: NodeJS.ProcessEnv, apiPort: number): Promise<StartedServer> {
  const child = spawn("bun", ["-e", SERVER_BOOTSTRAP], {
    cwd: REPO_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });

  const apiBase = `http://127.0.0.1:${apiPort}`;
  await waitForHealth(`${apiBase}/api/health`, child, () => output, 15_000);

  return {
    apiBase,
    output: () => output,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      const exited = await waitForExit(child, 5_000);
      if (!exited) {
        child.kill("SIGKILL");
        await waitForExit(child, 2_000);
      }
    },
  };
}

async function runServerUntilExit(
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<ExitedServerResult> {
  const child = spawn("bun", ["-e", SERVER_BOOTSTRAP], {
    cwd: REPO_ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });

  const exit = await waitForExit(child, timeoutMs);
  if (exit) {
    return {
      code: exit.code,
      signal: exit.signal,
      output,
      timedOut: false,
    };
  }

  child.kill("SIGTERM");
  await waitForExit(child, 2_000);
  return {
    code: child.exitCode,
    signal: child.signalCode as NodeJS.Signals | null,
    output,
    timedOut: true,
  };
}

async function waitForHealth(
  url: string,
  child: ChildProcessWithoutNullStreams,
  output: () => string,
  timeoutMs: number,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Server exited before health check became ready.\n${output()}`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Ignore transient connect errors while the server boots.
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for server health endpoint.\n${output()}`);
}

async function waitForExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<{ code: number | null; signal: NodeJS.Signals | null } | null> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return {
      code: child.exitCode,
      signal: child.signalCode as NodeJS.Signals | null,
    };
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(null);
    }, timeoutMs);
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      resolve({ code, signal });
    };
    child.once("exit", onExit);
  });
}

async function reservePortPair(): Promise<{ apiPort: number; gatewayPort: number }> {
  for (let attempt = 0; attempt < 20; attempt++) {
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
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
