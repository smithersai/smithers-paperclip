import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { execFileSync, type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const invalidCompanyId = "00000000-0000-0000-0000-000000000000";

function createFetchContext(baseURL: string, extraHeaders: Record<string, string> = {}) {
  return {
    get: (url: string, opts?: { headers?: Record<string, string> }) =>
      fetch(`${baseURL}${url}`, { headers: { ...extraHeaders, ...opts?.headers } }),
    post: (url: string, opts?: { data?: unknown; headers?: Record<string, string> }) =>
      fetch(`${baseURL}${url}`, {
        method: "POST",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: { "Content-Type": "application/json", ...extraHeaders, ...opts?.headers },
      }),
    patch: (url: string, opts?: { data?: unknown; headers?: Record<string, string> }) =>
      fetch(`${baseURL}${url}`, {
        method: "PATCH",
        body: opts?.data ? JSON.stringify(opts.data) : undefined,
        headers: { "Content-Type": "application/json", ...extraHeaders, ...opts?.headers },
      }),
    delete: (url: string) =>
      fetch(`${baseURL}${url}`, { method: "DELETE", headers: extraHeaders }),
  };
}

async function waitForHealth(baseURL: string) {
  const deadline = Date.now() + 15_000;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseURL}/api/health`);
      if (res.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveTimeout) => setTimeout(resolveTimeout, 250));
  }

  throw new Error(`Timed out waiting for ${baseURL}/api/health: ${String(lastError)}`);
}

function seedBoardApiKey(input: {
  dbPath: string;
  token: string;
  userId: string;
  companyId: string;
}) {
  const script = `
    import { Database } from "bun:sqlite";
    import { randomUUID } from "node:crypto";
    const db = new Database(process.env.DB_PATH);
    const now = Math.floor(Date.now() / 1000);
    db.prepare(
      "INSERT INTO board_api_keys (id, name, key_hash, key_prefix, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(randomUUID(), "e2e-board-key", process.env.KEY_HASH, process.env.KEY_PREFIX, process.env.USER_ID, now);
    db.prepare("DELETE FROM company_memberships WHERE user_id = ?").run(process.env.USER_ID);
    db.prepare(
      "INSERT OR IGNORE INTO company_memberships (id, company_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(randomUUID(), process.env.COMPANY_ID, process.env.USER_ID, "admin", now);
    db.close();
  `;

  execFileSync("bun", ["-e", script], {
    cwd: serverDir,
    env: {
      ...process.env,
      DB_PATH: input.dbPath,
      KEY_HASH: createHash("sha256").update(input.token).digest("hex"),
      KEY_PREFIX: input.token.slice(0, 12),
      USER_ID: input.userId,
      COMPANY_ID: input.companyId,
    },
  });
}

describe("Auth and Access Control", () => {
  let ctx: TestContext;

  let companyId: string;
  let otherCompanyId: string;
  let agentId: string;
  let inviteToken: string;

  let authServer: ChildProcessWithoutNullStreams | undefined;
  let authContext: ReturnType<typeof createFetchContext>;
  let authBaseURL: string;
  let authInstanceDir: string;
  let scopedBoardToken: string;
  let authCompanyId: string;
  let authOtherCompanyId: string;
  let authAgentKey: string;
  let authUserToken: string;

  beforeAll(async () => {
    ctx = await setupTestApp();
    const port = 3310 + Number(process.env.TEST_WORKER_INDEX ?? 0) * 10;
    authBaseURL = `http://127.0.0.1:${port}`;
    authInstanceDir = mkdtempSync(join(tmpdir(), "paperclip-auth-access-"));

    authServer = spawn("bun", ["src/index.ts"], {
      cwd: serverDir,
      env: {
        ...process.env,
        DEPLOYMENT_MODE: "authenticated",
        INSTANCE_DIR: authInstanceDir,
        PORT: String(port),
        HOST: "127.0.0.1",
        SMITHERS_GATEWAY_PORT: String(port + 1),
      },
      stdio: "pipe",
    });

    await waitForHealth(authBaseURL);
    authContext = createFetchContext(authBaseURL);
  });

  afterAll(async () => {
    ctx.cleanup();
    if (authServer) {
      authServer.kill();
      await new Promise((resolveDone) => authServer?.once("exit", resolveDone));
    }
    if (authInstanceDir) {
      rmSync(authInstanceDir, { recursive: true, force: true });
    }
  });

  it("setup: create companies and agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Auth Access Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const otherCompanyRes = await ctx.request.post("/api/companies", {
      data: { name: "Auth Access Other Co" },
    });
    expect(otherCompanyRes.status).toBe(201);
    otherCompanyId = (await otherCompanyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Scoped Auth Agent",
        role: "engineer",
        runtimeType: "claude_local",
      },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("GET /api/auth/get-session returns local trusted session", async () => {
    const res = await ctx.request.get("/api/auth/get-session");
    expect(res.ok).toBeTruthy();

    const body = await res.json();
    expect(body.session.id).toBe("__local_session__");
    expect(body.session.userId).toBe("__local_board__");
    expect(body.user.email).toBe("local@localhost");
    expect(body.companyIds).toContain(companyId);
  });

  it("agent API key can be created and listed without exposing the key", async () => {
    const createRes = await ctx.request.post(`/api/companies/${companyId}/agents/${agentId}/keys`, {
      data: { name: "scoped-agent-key" },
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.key).toMatch(/^pcp_/);
    expect(created.keyPrefix).toBe(created.key.slice(0, 12));

    const listRes = await ctx.request.get(`/api/companies/${companyId}/agents/${agentId}/keys`);
    expect(listRes.ok).toBeTruthy();
    const keys = await listRes.json();
    const found = keys.find((key: any) => key.id === created.id);
    expect(found).toBeTruthy();
    expect(found.name).toBe("scoped-agent-key");
    expect(found.key).toBeUndefined();
  });

  it("invite generation returns token and info endpoint returns redacted invite details", async () => {
    const createRes = await ctx.request.post(`/api/companies/${companyId}/invites`, {
      data: {
        allowedJoinTypes: "agent",
        message: "Join this e2e company",
        defaultGrants: { canCreateIssues: true },
      },
    });
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.companyId).toBe(companyId);
    expect(created.token).toBeTruthy();
    expect(created.tokenPrefix).toBe(created.token.slice(0, 8));
    expect(created.allowedJoinTypes).toBe("agent");
    inviteToken = created.token;

    const infoRes = await ctx.request.get(`/api/invites/${inviteToken}`);
    expect(infoRes.ok).toBeTruthy();
    const info = await infoRes.json();
    expect(info.companyId).toBe(companyId);
    expect(info.companyName).toBe("Auth Access Co");
    expect(info.allowedJoinTypes).toBe("agent");
    expect(info.message ?? info.inviteMessage).toBe("Join this e2e company");
    expect(info.token).toBeUndefined();
  });

  it("invalid invite token returns 404", async () => {
    const res = await ctx.request.get("/api/invites/not-a-real-token");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("permission grants can be updated on an agent", async () => {
    const res = await ctx.request.patch(`/api/agents/${agentId}/permissions`, {
      data: {
        canCreateAgents: true,
        canApproveBudgets: true,
        scopes: ["issues:write", "secrets:read"],
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.permissions.canCreateAgents).toBe(true);
    expect(body.permissions.canApproveBudgets).toBe(true);
    expect(body.permissions.scopes).toEqual(["issues:write", "secrets:read"]);
  });

  it("permission update for a missing agent returns 404", async () => {
    const res = await ctx.request.patch(`/api/agents/${invalidCompanyId}/permissions`, {
      data: { canCreateAgents: true },
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("setup: create authenticated-mode companies, user, and keys", async () => {
    const signUpRes = await authContext.post("/api/auth/sign-up/email", {
      data: {
        email: `auth-access-${randomBytes(6).toString("hex")}@example.com`,
        password: "correct horse battery staple",
        name: "Scoped Board User",
      },
    });
    expect(signUpRes.status).toBe(201);
    const signUp = await signUpRes.json();
    const userId = signUp.user.id;
    authUserToken = signUp.token;
    const authHeaders = { Authorization: `Bearer ${authUserToken}` };

    const companyRes = await authContext.post("/api/companies", {
      data: { name: "Authenticated Scoped Co" },
      headers: authHeaders,
    });
    expect(companyRes.status).toBe(201);
    authCompanyId = (await companyRes.json()).id;

    const otherCompanyRes = await authContext.post("/api/companies", {
      data: { name: "Authenticated Other Co" },
      headers: authHeaders,
    });
    expect(otherCompanyRes.status).toBe(201);
    authOtherCompanyId = (await otherCompanyRes.json()).id;

    scopedBoardToken = `board_${randomBytes(32).toString("hex")}`;
    seedBoardApiKey({
      dbPath: resolve(authInstanceDir, "paperclip.db"),
      token: scopedBoardToken,
      userId,
      companyId: authCompanyId,
    });

    const agentRes = await authContext.post(`/api/companies/${authCompanyId}/agents`, {
      data: { name: "Authenticated Agent", runtimeType: "claude_local" },
      headers: authHeaders,
    });
    expect(agentRes.status).toBe(201);
    const authAgentId = (await agentRes.json()).id;

    const keyRes = await authContext.post(`/api/companies/${authCompanyId}/agents/${authAgentId}/keys`, {
      data: { name: "authenticated-agent-key" },
      headers: authHeaders,
    });
    expect(keyRes.status).toBe(201);
    authAgentKey = (await keyRes.json()).key;
  });

  it("board API key authenticates and is scoped to its company", async () => {
    const boardContext = createFetchContext(authBaseURL, { Authorization: `Bearer ${scopedBoardToken}` });

    const sessionRes = await boardContext.get("/api/auth/get-session");
    expect(sessionRes.ok).toBeTruthy();
    const session = await sessionRes.json();
    expect(session.user.email).toContain("@example.com");
    expect(session.companyIds).toEqual([authCompanyId]);

    const allowedRes = await boardContext.get(`/api/companies/${authCompanyId}/sidebar-badges`);
    expect(allowedRes.ok).toBeTruthy();

    const deniedRes = await boardContext.get(`/api/companies/${authOtherCompanyId}/sidebar-badges`);
    expect(deniedRes.status).toBe(403);
    const denied = await deniedRes.json();
    expect(denied.error.code).toBe("FORBIDDEN");
  });

  it("agent API key authenticates and denies cross-company access", async () => {
    const agentContext = createFetchContext(authBaseURL, { Authorization: `Bearer ${authAgentKey}` });

    const allowedRes = await agentContext.get(`/api/companies/${authCompanyId}/sidebar-badges`);
    expect(allowedRes.ok).toBeTruthy();

    const deniedRes = await agentContext.get(`/api/companies/${authOtherCompanyId}/sidebar-badges`);
    expect(deniedRes.status).toBe(403);
    const denied = await deniedRes.json();
    expect(denied.error.code).toBe("FORBIDDEN");
  });

  it("invalid bearer token is rejected by session endpoint", async () => {
    const res = await authContext.get("/api/auth/get-session", {
      headers: { Authorization: "Bearer invalid-token" },
    });
    expect(res.status).toBe(401);
  });

  it("cleanup: delete local companies", async () => {
    const companyRes = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(companyRes.ok).toBeTruthy();

    const otherCompanyRes = await ctx.request.delete(`/api/companies/${otherCompanyId}`);
    expect(otherCompanyRes.ok).toBeTruthy();
  });
});
