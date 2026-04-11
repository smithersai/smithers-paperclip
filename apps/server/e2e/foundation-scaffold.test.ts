import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RunningServer } from "../src/index.js";

const ENV_KEYS = [
  "DEPLOYMENT_MODE",
  "EXPOSURE",
  "HOST",
  "INSTANCE_DIR",
  "PORT",
  "SECRET_PROVIDER",
  "SMITHERS_GATEWAY_PORT",
  "SMITHERS_DB_PATH",
  "STORAGE_PROVIDER",
  "TELEMETRY",
] as const;

describe("Foundation scaffold", () => {
  let server: RunningServer | null = null;
  let workspace = "";
  let instanceDir = "";
  let apiPort = 0;
  let gatewayPort = 0;
  let previousEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), "paperclip-foundation-scaffold-"));
    instanceDir = join(workspace, "instance");
    const ports = await reservePortPair();
    apiPort = ports.apiPort;
    gatewayPort = ports.gatewayPort;
    previousEnv = snapshotEnv();

    process.env.DEPLOYMENT_MODE = "local_trusted";
    process.env.EXPOSURE = "private";
    process.env.HOST = "127.0.0.1";
    process.env.INSTANCE_DIR = instanceDir;
    process.env.PORT = String(apiPort);
    process.env.SECRET_PROVIDER = "local";
    process.env.SMITHERS_GATEWAY_PORT = String(gatewayPort);
    process.env.SMITHERS_DB_PATH = join(instanceDir, "smithers.db");
    process.env.STORAGE_PROVIDER = "local";
    process.env.TELEMETRY = "false";

    const { main } = await import("../src/index.js");
    const started = await main();
    if (!started || typeof started !== "object") {
      throw new Error("Server startup did not return a running handle");
    }
    server = started;
  });

  afterAll(async () => {
    if (server) {
      await server.close();
    }
    restoreEnv(previousEnv);
    rmSync(workspace, { recursive: true, force: true });
  });

  it("serves static and API health endpoints", async () => {
    const liveness = await fetch(`http://127.0.0.1:${apiPort}/health`);
    expect(liveness.status).toBe(200);
    expect(await liveness.json()).toEqual({ status: "ok" });

    const apiHealth = await fetch(`http://127.0.0.1:${apiPort}/api/health`);
    expect(apiHealth.status).toBe(200);
    const body = await apiHealth.json() as {
      status: string;
      bootstrapStatus: string;
    };
    expect(body.status).toBe("ok");
    expect(body.bootstrapStatus).toBe("needs_setup");
  });

  it("creates Smithers internal tables and initial schema tables on empty instance", () => {
    const smithersDb = new Database(join(instanceDir, "smithers.db"), { readonly: true });
    try {
      const tableRows = smithersDb
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        )
        .all() as Array<{ name: string }>;
      const tableNames = new Set(tableRows.map((row) => row.name));

      // Core Smithers durability tables.
      expect(tableNames.has("_smithers_runs")).toBe(true);
      expect(tableNames.has("_smithers_nodes")).toBe(true);
      expect(tableNames.has("_smithers_attempts")).toBe(true);

      // Initial app workflow/product output schema tables.
      expect(tableNames.has("workflow_route")).toBe(true);
      expect(tableNames.has("preflight")).toBe(true);
      expect(tableNames.has("run_result")).toBe(true);
    } finally {
      smithersDb.close();
    }
  });
});

function snapshotEnv(): Record<string, string | undefined> {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot: Record<string, string | undefined>) {
  for (const key of ENV_KEYS) {
    const value = snapshot[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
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
