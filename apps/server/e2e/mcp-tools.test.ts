import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Database } from "bun:sqlite";

type JsonRpcResponse = {
  id: number;
  result?: any;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
};

const SERVER_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

class McpTestClient {
  private child: ChildProcessWithoutNullStreams;
  private instanceDir: string;
  private baseUrl: string;
  private nextId = 1;
  private buffer = "";
  private stderr = "";
  private pending = new Map<number, {
    resolve: (response: JsonRpcResponse) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }>();

  constructor() {
    this.instanceDir = mkdtempSync(resolve(tmpdir(), "paperclip-mcp-e2e-"));
    const port = String(62000 + Math.floor(Math.random() * 500));
    const gatewayPort = String(63000 + Math.floor(Math.random() * 500));
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.child = spawn(process.execPath, ["src/index.ts", "--mcp"], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        INSTANCE_DIR: this.instanceDir,
        PORT: port,
        SMITHERS_GATEWAY_PORT: gatewayPort,
      },
      stdio: "pipe",
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr += chunk;
    });
    this.child.on("exit", (code, signal) => {
      const error = new Error(`MCP server exited with code ${code} signal ${signal}. stderr:\n${this.stderr}`);
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      this.pending.clear();
    });
  }

  async initialize() {
    await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: {
        name: "paperclip-e2e",
        version: "0.0.0",
      },
    });
    this.notify("notifications/initialized", {});
  }

  async listTools() {
    return (await this.request("tools/list", {})).tools as Array<{ name: string }>;
  }

  async callTool(name: string, args: Record<string, unknown>) {
    return (await this.request("tools/call", { name, arguments: args })).structuredContent;
  }

  async postJson(path: string, body: Record<string, unknown>) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await response.json().catch(() => null);
    return { status: response.status, json };
  }

  seedAgent(companyId: string, name: string): { id: string } {
    const id = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const urlKeyBase = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "agent";
    const urlKey = `${urlKeyBase}-${id.slice(0, 8)}`;
    const db = new Database(resolve(this.instanceDir, "paperclip.db"));
    try {
      db.prepare(`
        INSERT INTO agents (
          id, company_id, name, url_key, role, status, runtime_type, runtime_config, permissions, metadata, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'active', 'test_mock', '{}', '{}', '{}', ?, ?)
      `).run(id, companyId, name, urlKey, "engineer", now, now);
    } finally {
      db.close();
    }
    return { id };
  }

  close() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("MCP client closed"));
    }
    this.pending.clear();
    this.child.kill("SIGTERM");
    rmSync(this.instanceDir, { recursive: true, force: true });
  }

  private request(method: string, params: Record<string, unknown>) {
    const id = this.nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    const response = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}. stderr:\n${this.stderr}`));
      }, 30_000);
      this.pending.set(id, {
        resolve: (rpcResponse) => {
          if (rpcResponse.error) {
            reject(new Error(`${method} failed: ${rpcResponse.error.message}`));
            return;
          }
          resolve(rpcResponse.result);
        },
        reject,
        timer,
      });
    });

    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    return response;
  }

  private notify(method: string, params: Record<string, unknown>) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  private onStdout(chunk: string) {
    this.buffer += chunk;
    while (true) {
      const index = this.buffer.indexOf("\n");
      if (index === -1) break;
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let response: JsonRpcResponse;
      try {
        response = JSON.parse(line) as JsonRpcResponse;
      } catch {
        // Ignore non-JSON log lines emitted by startup/runtime paths.
        continue;
      }
      if (typeof response.id !== "number") continue;
      const pending = this.pending.get(response.id);
      if (!pending) continue;
      this.pending.delete(response.id);
      clearTimeout(pending.timer);
      pending.resolve(response);
    }
  }
}

describe("Product MCP tools", () => {
  let client: McpTestClient;

  beforeAll(async () => {
    client = new McpTestClient();
    await client.initialize();
  }, 30_000);

  afterAll(() => {
    client.close();
  });

  it("lists product MCP tools", async () => {
    const tools = await client.listTools();
    const names = tools.map((tool) => tool.name);

    expect(names).toEqual(expect.arrayContaining([
      "list_companies",
      "create_company",
      "get_company",
      "list_agents",
      "get_agent",
      "list_issues",
      "get_issue",
      "create_issue",
      "update_issue",
      "checkout_issue",
      "add_comment",
      "list_goals",
      "list_projects",
      "get_dashboard",
      "invoke_heartbeat",
      "list_approvals",
      "approve",
      "reject",
    ]));
  });

  it("executes create company, list companies, and create issue tools", async () => {
    const createdCompany = await client.callTool("create_company", {
      name: `MCP Tools Co ${Date.now()}`,
    });
    expect(createdCompany.ok).toBe(true);
    const company = createdCompany.data.company;

    const companies = await client.callTool("list_companies", {});
    expect(companies.ok).toBe(true);
    expect(companies.data.companies.some((item: any) => item.id === company.id)).toBe(true);

    const agent = client.seedAgent(company.id, `MCP Checkout Agent ${Date.now()}`);
    expect(typeof agent.id).toBe("string");

    const created = await client.callTool("create_issue", {
      companyId: company.id,
      title: "Created through MCP",
      description: "E2E coverage for product MCP tools",
      priority: "high",
      agentAssigneeId: agent.id,
    });
    expect(created.ok).toBe(true);
    expect(created.data.issue.id).toBeTruthy();
    expect(created.data.issue.companyId).toBe(company.id);
    expect(created.data.issue.title).toBe("Created through MCP");

    const issues = await client.callTool("list_issues", { companyId: company.id });
    expect(issues.ok).toBe(true);
    expect(issues.data.issues.some((issue: any) => issue.id === created.data.issue.id)).toBe(true);

    const checkout = await client.callTool("checkout_issue", {
      companyId: company.id,
      issueId: created.data.issue.id,
      agentId: agent.id,
      runId: "mcp-checkout-run",
    });
    expect(checkout.ok).toBe(true);
    expect(checkout.data.checkout).toMatchObject({
      issueId: created.data.issue.id,
      agentId: agent.id,
      runId: "mcp-checkout-run",
    });
    expect(checkout.data.issue.checkoutRunId).toBe("mcp-checkout-run");
  });
});
