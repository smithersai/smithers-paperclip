import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { AGENT_ICON_NAMES } from "@paperclipai/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ServerConfig } from "../src/config.js";
import { llmReflectionRoutes } from "../src/api/compatibility-routes/llms.js";
import { authMiddleware } from "../src/api/middleware/auth.js";
import {
  agentMutationScopeGuard,
  privateHostnameGuard,
  trustedOriginBoardMutationGuard,
} from "../src/api/middleware/request-guards.js";
import { closeDatabase, initDatabase, type AppDatabase } from "../src/domain/db/client.js";
import { migrateDatabase } from "../src/domain/db/migrate.js";
import { ghFetch, gitHubApiBase, resolveRawGitHubUrl } from "../src/domain/services/github-fetch-service.js";

type ReflectionTestContext = {
  app: Hono;
  db: AppDatabase;
  cleanup: () => void;
  request: {
    get: (url: string, opts?: { headers?: Record<string, string> }) => Promise<Response>;
  };
};

describe("LLM text reflection endpoints", () => {
  let ctx: ReflectionTestContext;

  beforeAll(async () => {
    ctx = await setupReflectionApp();
  }, 30000);

  afterAll(() => {
    ctx?.cleanup();
  });

  it("returns an agent configuration text index through the mounted /api app", async () => {
    const response = await ctx.request.get("/api/llms/agent-configuration.txt");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");

    const payload = await response.text();
    expect(payload).toContain("# Paperclip Agent Configuration Index");
    expect(payload).toContain("Installed adapters:");
    expect(payload).toContain("Related API endpoints:");
    expect(payload).toContain("GET /api/agents/:id/configuration");
    expect(payload).toMatch(/- [a-z0-9_]+: \/api\/llms\/agent-configuration\/[a-z0-9_]+/);
  });

  it("returns adapter-specific configuration documentation for installed adapters", async () => {
    const adapterType = await firstAdapterTypeFromIndex(ctx);
    expect(adapterType).toBeTruthy();

    const response = await ctx.request.get(`/api/llms/agent-configuration/${adapterType}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");

    const payload = await response.text();
    expect(payload).toContain(`# ${adapterType} agent configuration`);
    expect(payload).toContain(`Source schema endpoint: /api/adapters/${adapterType}/config-schema`);
    expect(payload).toContain("Fields:");
  });

  it("returns all available agent icons in text form", async () => {
    const response = await ctx.request.get("/api/llms/agent-icons.txt");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");

    const payload = await response.text();
    const iconsFromText = payload
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => line.slice(2).trim())
      .filter((line) => line.length > 0);

    expect(AGENT_ICON_NAMES.length).toBeGreaterThanOrEqual(40);
    expect(iconsFromText).toHaveLength(AGENT_ICON_NAMES.length);
    expect(iconsFromText).toEqual(expect.arrayContaining(AGENT_ICON_NAMES));
    expect(new Set(iconsFromText).size).toBe(AGENT_ICON_NAMES.length);
  });

  it("returns 404 for unknown adapter configuration docs", async () => {
    const response = await ctx.request.get("/api/llms/agent-configuration/definitely-not-a-real-adapter");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toContain("Unknown adapter type: definitely-not-a-real-adapter");
  });
});

describe("LLM reflection auth boundaries", () => {
  let ctx: ReflectionTestContext;
  let readOnlyAgentKey = "";
  let agentCreateKey = "";

  beforeAll(async () => {
    ctx = await setupReflectionApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });
    const seeded = seedAgentKeys(ctx.db);
    readOnlyAgentKey = seeded.readOnlyAgentKey;
    agentCreateKey = seeded.agentCreateKey;
  }, 30000);

  afterAll(() => {
    ctx?.cleanup();
  });

  it("returns 401 for unauthenticated reflection requests", async () => {
    const response = await ctx.request.get("/api/llms/agent-configuration.txt");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: {
        code: "UNAUTHORIZED",
        message: "Authentication required",
      },
    });
  });

  it("returns 403 for authenticated agents without agents:create scope", async () => {
    const response = await ctx.request.get("/api/llms/agent-configuration.txt", {
      headers: authHeaders(readOnlyAgentKey),
    });
    expect(response.status).toBe(403);
    const payload = await response.json();
    expect(payload.error.code).toBe("FORBIDDEN");
    expect(payload.error.message).toContain("Missing permission");
  });

  it("allows authenticated agents with agents:create scope", async () => {
    const response = await ctx.request.get("/api/llms/agent-configuration.txt", {
      headers: authHeaders(agentCreateKey),
    });
    expect(response.status).toBe(200);
    const payload = await response.text();
    expect(payload).toContain("# Paperclip Agent Configuration Index");
  });
});

describe("GitHub integration fetch service", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("builds GitHub API base URLs for github.com and enterprise hosts", () => {
    expect(gitHubApiBase("github.com")).toBe("https://api.github.com");
    expect(gitHubApiBase("www.github.com")).toBe("https://api.github.com");
    expect(gitHubApiBase("ghe.example.internal")).toBe("https://ghe.example.internal/api/v3");
  });

  it("resolves raw content URLs for github.com and enterprise hosts", () => {
    expect(resolveRawGitHubUrl("github.com", "paperclipai", "paperclip", "main", "/docs/readme.md"))
      .toBe("https://raw.githubusercontent.com/paperclipai/paperclip/main/docs/readme.md");
    expect(resolveRawGitHubUrl("ghe.example.internal", "paperclipai", "paperclip", "main", "/docs/readme.md"))
      .toBe("https://ghe.example.internal/raw/paperclipai/paperclip/main/docs/readme.md");
  });

  it("invokes ghFetch with forwarded options", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const url = `${gitHubApiBase("github.com")}/repos/paperclipai/paperclip`;

    const response = await ghFetch(url, {
      headers: {
        accept: "application/vnd.github+json",
      },
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(url, {
      headers: {
        accept: "application/vnd.github+json",
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("wraps network errors with host-aware messages", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("network down"));

    await expect(ghFetch("https://ghe.example.internal/api/v3/repos/paperclipai/paperclip")).rejects.toThrow(
      "Could not connect to ghe.example.internal",
    );
    await expect(ghFetch("not-a-valid-url")).rejects.toThrow("Could not connect to remote host");

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

async function setupReflectionApp(configOverrides: Partial<ServerConfig> = {}): Promise<ReflectionTestContext> {
  closeDatabase();
  const db = initDatabase({ path: ":memory:" });
  await migrateDatabase(db);

  const instanceDir = mkdtempSync(join(tmpdir(), "paperclip-text-reflection-e2e-"));
  const config: ServerConfig = {
    deploymentMode: "local_trusted",
    exposure: "private",
    databaseMode: "sqlite-compat",
    port: 3100,
    host: "127.0.0.1",
    instanceDir,
    storageProvider: "local",
    secretProvider: "local",
    telemetry: false,
    ...configOverrides,
  };

  const api = new Hono();
  api.use("*", privateHostnameGuard(config));
  api.use("*", authMiddleware(config));
  api.use("*", trustedOriginBoardMutationGuard(config));
  api.use("*", agentMutationScopeGuard());
  api.route("/", llmReflectionRoutes());

  const app = new Hono();
  app.route("/api", api);

  return {
    app,
    db,
    request: {
      get: (url, opts) => app.request(url, { headers: opts?.headers ?? {} }),
    },
    cleanup: () => {
      closeDatabase();
      rmSync(instanceDir, { recursive: true, force: true });
    },
  };
}

async function firstAdapterTypeFromIndex(ctx: ReflectionTestContext): Promise<string> {
  const response = await ctx.request.get("/api/llms/agent-configuration.txt");
  expect(response.status).toBe(200);
  const payload = await response.text();
  const adapterLine = payload
    .split("\n")
    .find((line) => /^- [a-z0-9_]+: \/api\/llms\/agent-configuration\/[a-z0-9_]+$/.test(line.trim()));
  if (!adapterLine) return "";
  const match = adapterLine.trim().match(/^- ([a-z0-9_]+): /);
  return match?.[1] ?? "";
}

function seedAgentKeys(db: AppDatabase): { readOnlyAgentKey: string; agentCreateKey: string } {
  const now = Math.floor(Date.now() / 1000);
  const companyId = randomUUID();
  const agentId = randomUUID();
  const issuePrefix = `LLM${randomBytes(3).toString("hex").toUpperCase()}`;

  db.prepare(
    "INSERT INTO companies (id, name, issue_prefix, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  ).run(companyId, "LLM Reflection Auth Co", issuePrefix, now, now);

  db.prepare(
    `INSERT INTO agents (id, company_id, name, url_key, status, runtime_type, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', 'claude_local', ?, ?)`,
  ).run(agentId, companyId, "LLM Reflection Agent", "llm-reflection-agent", now, now);

  const readOnlyAgentKey = `pcp_${randomBytes(24).toString("hex")}`;
  db.prepare(
    `INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, scopes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    agentId,
    companyId,
    "read-only",
    sha256(readOnlyAgentKey),
    readOnlyAgentKey.slice(0, 12),
    JSON.stringify(["company:read"]),
    now,
  );

  const agentCreateKey = `pcp_${randomBytes(24).toString("hex")}`;
  db.prepare(
    `INSERT INTO agent_api_keys (id, agent_id, company_id, name, key_hash, key_prefix, scopes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    agentId,
    companyId,
    "agent-create",
    sha256(agentCreateKey),
    agentCreateKey.slice(0, 12),
    JSON.stringify(["company:read", "agents:create"]),
    now,
  );

  return { readOnlyAgentKey, agentCreateKey };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}
