import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

  it("logs one safe completion per request across the server and mounted API", async () => {
    const baseUrl = `http://127.0.0.1:${apiPort}`;
    const output: string[] = [];
    const capture = (...args: unknown[]) => {
      output.push(args.join(" "));
    };
    const spies = (["log", "info", "warn", "error", "debug"] as const)
      .map((level) => vi.spyOn(console, level).mockImplementation(capture));
    try {
      const sentinel = "private-sentinel";
      const requests = [
        ["GET", "/health", "/health", 200],
        ["GET", "/api/health", "/api/health", 200],
        ["GET", `/api/invites/${sentinel}`, "/api/invites/:token", 404],
        ["POST", `/api/invites/${sentinel}/accept`, "/api/invites/:token/accept", 404],
        ["OPTIONS", `/api/invites/${sentinel}`, "unmatched", 204],
        ["GET", `/api/companies/${sentinel}/events/ws`, "/api/companies/:companyId/events/ws", 404],
        ["GET", `/api/missing/${sentinel}`, "unmatched", 404],
        ["GET", `/missing/${sentinel}`, "unmatched", 404],
      ] as const;
      const ids = new Set<string>();
      for (const [method, url, path, status] of requests) {
        const response = await fetch(`${baseUrl}${url}?search=${sentinel}`, {
          method,
          headers: { "X-Request-Id": sentinel, "Content-Type": "application/json" },
          body: method === "POST" ? JSON.stringify({ name: sentinel }) : undefined,
        });
        expect(response.status).toBe(status);
        await response.text();
        const id = response.headers.get("X-Request-Id");
        if (!id) throw new Error("Missing X-Request-Id");
        ids.add(id);
        expect(output).toHaveLength(1);
        expect(output[0]).not.toContain(sentinel);
        expect(JSON.parse(output[0])).toMatchObject({
          message: "request completed",
          request_id: id,
          method,
          path,
          status,
        });
        output.length = 0;
      }
      expect(ids.size).toBe(requests.length);

      const scrape = await fetch(`${baseUrl}/api/metrics`);
      expect(scrape.status).toBe(200);
      const metrics = await scrape.text();
      expect(metrics).not.toContain(sentinel);
      expect(metrics).toContain('api_requests_total{method="GET",path="/api/companies/:companyId/events/ws",status="404"} 1');
      expect(scrape.headers.get("cache-control")).toBe("no-store");
      expect(metrics).toMatch(/^paperclip_smithers_metrics_available [01]$/m);
      expect(metrics).not.toContain('path="/health"');
      expect(metrics).toContain('api_requests_total{method="GET",path="/api/invites/:token",status="404"} 1');
      expect(metrics).toContain('api_requests_total{method="GET",path="unmatched",status="404"} 1');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("records successful and refused WebSocket handshakes on the same route template", async () => {
    const host = `127.0.0.1:${apiPort}`;
    const created = await fetch(`http://${host}/api/companies`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "WebSocket observation" }),
    });
    expect(created.ok).toBe(true);
    const { id } = await created.json() as { id: string };
    const path = `/api/companies/${id}/events/ws`;
    const template = "/api/companies/:companyId/events/ws";
    const refused = await fetch(`http://${host}${path}`);
    expect(refused.status).toBe(426);
    expect(refused.headers.get("X-Request-Id")).toBeTruthy();
    await refused.text();
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const ws = new WebSocket(`ws://${host}${path}?key=private-sentinel`);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("WebSocket upgrade failed"));
      });
      const lines = log.mock.calls.map(([line]) => String(line));
      expect(lines.some((line) => line.includes("private-sentinel") || line.includes(id))).toBe(false);
      expect(lines.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({
        path: template, method: "GET", status: 101, request_id: expect.any(String),
      })]);
    } finally {
      ws.close();
      log.mockRestore();
    }
    const metrics = await (await fetch(`http://${host}/api/metrics`)).text();
    expect(metrics).not.toContain(id);
    for (const status of [101, 426]) {
      expect(metrics).toContain(`api_requests_total{method="GET",path="${template}",status="${status}"} 1`);
    }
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
