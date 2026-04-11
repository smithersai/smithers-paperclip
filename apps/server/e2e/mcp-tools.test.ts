import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

type JsonRpcResponse = {
  id: number;
  result?: any;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
};

class McpTestClient {
  private child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private buffer = "";
  private stderr = "";
  private pending = new Map<number, {
    resolve: (response: JsonRpcResponse) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }>();

  constructor() {
    this.child = spawn("bun", ["src/index.ts", "--mcp"], {
      cwd: "server",
      env: {
        ...process.env,
        INSTANCE_DIR: ".paperclip-test",
        PORT: "4100",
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

  close() {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("MCP client closed"));
    }
    this.pending.clear();
    this.child.kill("SIGTERM");
  }

  private request(method: string, params: Record<string, unknown>) {
    const id = this.nextId++;
    const message = { jsonrpc: "2.0", id, method, params };
    const response = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}. stderr:\n${this.stderr}`));
      }, 10_000);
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
      const response = JSON.parse(line) as JsonRpcResponse;
      const pending = this.pending.get(response.id);
      if (!pending) continue;
      this.pending.delete(response.id);
      clearTimeout(pending.timer);
      pending.resolve(response);
    }
  }
}

describe("Product MCP tools", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let client: McpTestClient;

  beforeEach(async () => {
    client = new McpTestClient();
    await client.initialize();
  });

  afterEach(() => {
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

    const created = await client.callTool("create_issue", {
      companyId: company.id,
      title: "Created through MCP",
      description: "E2E coverage for product MCP tools",
      priority: "high",
    });
    expect(created.ok).toBe(true);
    expect(created.data.issue.id).toBeTruthy();
    expect(created.data.issue.companyId).toBe(company.id);
    expect(created.data.issue.title).toBe("Created through MCP");

    const issues = await client.callTool("list_issues", { companyId: company.id });
    expect(issues.ok).toBe(true);
    expect(issues.data.issues.some((issue: any) => issue.id === created.data.issue.id)).toBe(true);
  });
});
