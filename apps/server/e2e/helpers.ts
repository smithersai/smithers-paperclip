/**
 * Shared test helpers for API e2e tests.
 *
 * Creates an in-memory Hono app with a fresh SQLite database per test suite,
 * and exposes a Playwright-style `request` object so the original test logic
 * stays almost identical.
 */

import { Hono } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerConfig } from "../src/config.js";
import { closeDatabase, initDatabase } from "../src/domain/db/client.js";
import { migrateDatabase } from "../src/domain/db/migrate.js";
import { resolveInstancePath } from "../src/instance.js";
import { initSecrets, resetSecretsForTest } from "../src/secrets/index.js";
import { initStorage, resetStorageForTest } from "../src/storage/index.js";
import { createConfiguredStorageProvider } from "../src/storage/provider.js";

const SHARED_INSTANCE_DIR = mkdtempSync(join(tmpdir(), "paperclip-test-e2e-shared-"));
const SHARED_SMITHERS_DB_PATH = join(SHARED_INSTANCE_DIR, "smithers.db");

export interface TestRequest {
  get(url: string, opts?: { headers?: Record<string, string> }): Promise<Response>;
  post(url: string, opts?: { data?: unknown; headers?: Record<string, string> }): Promise<Response>;
  patch(url: string, opts?: { data?: unknown; headers?: Record<string, string> }): Promise<Response>;
  put(url: string, opts?: { data?: unknown; headers?: Record<string, string> }): Promise<Response>;
  delete(url: string, opts?: { headers?: Record<string, string> }): Promise<Response>;
}

export interface TestContext {
  app: Hono;
  request: TestRequest;
  config: ServerConfig;
  gateway: { close: () => Promise<void> } | null;
  cleanup: () => void;
}

export async function setupTestApp(
  configOverrides: Partial<ServerConfig> = {},
  databasePath = ":memory:",
): Promise<TestContext> {
  closeDatabase();
  const generatedInstanceDir = configOverrides.instanceDir ?? SHARED_INSTANCE_DIR;
  const reservedApiPort = await freePort();
  // An available API port says nothing about whether its neighbor is free.
  let reservedGatewayPort = await freePort();
  while (reservedGatewayPort === reservedApiPort) reservedGatewayPort = await freePort();
  process.env.INSTANCE_DIR = generatedInstanceDir;
  process.env.SMITHERS_DB_PATH = SHARED_SMITHERS_DB_PATH;
  process.env.SMITHERS_GATEWAY_PORT = String(reservedGatewayPort);

  const db = initDatabase({ path: databasePath });
  await migrateDatabase(db);

  const config: ServerConfig = {
    deploymentMode: "local_trusted",
    exposure: "private",
    databaseMode: "sqlite-compat",
    port: reservedApiPort,
    host: "127.0.0.1",
    instanceDir: generatedInstanceDir,
    storageProvider: "local",
    secretProvider: "local",
    telemetry: false,
    ...configOverrides,
  };
  const instancePath = resolveInstancePath(config);
  initSecrets(instancePath, {
    provider: config.secretProvider,
    externalKeyMaterial: process.env.EXTERNAL_SECRET_KEY,
  });
  const storage = createConfiguredStorageProvider(config, instancePath);
  initStorage(storage.provider, storage.health);

  const { createWorkflowGateway } = await import("../src/workflows/gateway.js");
  const { attachGatewayLiveEventBridge } = await import("../src/events/compatibility-translator.js");
  const { createApiApp } = await import("../src/api/app.js");
  const gateway = createWorkflowGateway();
  attachGatewayLiveEventBridge(gateway);
  await gateway.listen({ port: reservedGatewayPort });

  const app = new Hono();
  app.route("/api", createApiApp(db, config));

  const request: TestRequest = {
    get: (url, opts) => app.request(url, { headers: opts?.headers ?? {} }),
    post: (url, opts) =>
      app.request(url, {
        method: "POST",
        body: opts?.data !== undefined ? JSON.stringify(opts.data) : undefined,
        headers: {
          ...(opts?.data !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(opts?.headers ?? {}),
        },
      }),
    patch: (url, opts) =>
      app.request(url, {
        method: "PATCH",
        body: opts?.data !== undefined ? JSON.stringify(opts.data) : undefined,
        headers: {
          ...(opts?.data !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(opts?.headers ?? {}),
        },
      }),
    put: (url, opts) =>
      app.request(url, {
        method: "PUT",
        body: opts?.data !== undefined ? JSON.stringify(opts.data) : undefined,
        headers: {
          ...(opts?.data !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(opts?.headers ?? {}),
        },
      }),
    delete: (url, opts) => app.request(url, { method: "DELETE", headers: opts?.headers ?? {} }),
  };

  const context: TestContext = {
    app,
    request,
    config,
    gateway,
    cleanup: () => {
      if (context.gateway) {
        void context.gateway.close();
      }
      closeDatabase();
      resetStorageForTest();
      resetSecretsForTest();
      if (configOverrides.instanceDir) {
        rmSync(generatedInstanceDir, { recursive: true, force: true });
      }
    },
  };

  return context;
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
