import { expect, request as apiRequest, test, type APIRequestContext } from "@playwright/test";
import { execFileSync, type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const invalidCompanyId = "00000000-0000-0000-0000-000000000000";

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

test.describe.serial("Auth and Access Control", () => {
  let companyId: string;
  let otherCompanyId: string;
  let agentId: string;
  let inviteToken: string;

  let authServer: ChildProcessWithoutNullStreams | undefined;
  let authContext: APIRequestContext;
  let authBaseURL: string;
  let authInstanceDir: string;
  let scopedBoardToken: string;
  let authCompanyId: string;
  let authOtherCompanyId: string;
  let authAgentKey: string;
  let authUserToken: string;

  test.beforeAll(async () => {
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
      },
      stdio: "pipe",
    });

    await waitForHealth(authBaseURL);
    authContext = await apiRequest.newContext({ baseURL: authBaseURL });
  });

  test.afterAll(async () => {
    await authContext?.dispose();
    if (authServer) {
      authServer.kill();
      await new Promise((resolveDone) => authServer?.once("exit", resolveDone));
    }
    if (authInstanceDir) {
      rmSync(authInstanceDir, { recursive: true, force: true });
    }
  });

  test("setup: create companies and agent", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Auth Access Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const otherCompanyRes = await request.post("/api/companies", {
      data: { name: "Auth Access Other Co" },
    });
    expect(otherCompanyRes.status()).toBe(201);
    otherCompanyId = (await otherCompanyRes.json()).id;

    const agentRes = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Scoped Auth Agent",
        role: "engineer",
        runtimeType: "claude_local",
      },
    });
    expect(agentRes.status()).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  test("GET /api/auth/get-session returns local trusted session", async ({ request }) => {
    const res = await request.get("/api/auth/get-session");
    expect(res.ok()).toBeTruthy();

    const body = await res.json();
    expect(body.session.id).toBe("__local_session__");
    expect(body.session.userId).toBe("__local_board__");
    expect(body.user.email).toBe("local@localhost");
    expect(body.companyIds).toContain(companyId);
  });

  test("agent API key can be created and listed without exposing the key", async ({ request }) => {
    const createRes = await request.post(`/api/companies/${companyId}/agents/${agentId}/keys`, {
      data: { name: "scoped-agent-key" },
    });
    expect(createRes.status()).toBe(201);
    const created = await createRes.json();
    expect(created.key).toMatch(/^pcp_/);
    expect(created.keyPrefix).toBe(created.key.slice(0, 12));

    const listRes = await request.get(`/api/companies/${companyId}/agents/${agentId}/keys`);
    expect(listRes.ok()).toBeTruthy();
    const keys = await listRes.json();
    const found = keys.find((key: any) => key.id === created.id);
    expect(found).toBeTruthy();
    expect(found.name).toBe("scoped-agent-key");
    expect(found.key).toBeUndefined();
  });

  test("invite generation returns token and info endpoint returns redacted invite details", async ({ request }) => {
    const createRes = await request.post(`/api/companies/${companyId}/invites`, {
      data: {
        allowedJoinTypes: "agent",
        message: "Join this e2e company",
        defaultGrants: { canCreateIssues: true },
      },
    });
    expect(createRes.status()).toBe(201);
    const created = await createRes.json();
    expect(created.companyId).toBe(companyId);
    expect(created.token).toBeTruthy();
    expect(created.tokenPrefix).toBe(created.token.slice(0, 8));
    expect(created.allowedJoinTypes).toBe("agent");
    inviteToken = created.token;

    const infoRes = await request.get(`/api/invites/${inviteToken}`);
    expect(infoRes.ok()).toBeTruthy();
    const info = await infoRes.json();
    expect(info.companyId).toBe(companyId);
    expect(info.companyName).toBe("Auth Access Co");
    expect(info.allowedJoinTypes).toBe("agent");
    expect(info.message).toBe("Join this e2e company");
    expect(info.token).toBeUndefined();
  });

  test("invalid invite token returns 404", async ({ request }) => {
    const res = await request.get("/api/invites/not-a-real-token");
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("permission grants can be updated on an agent", async ({ request }) => {
    const res = await request.patch(`/api/agents/${agentId}/permissions`, {
      data: {
        canCreateAgents: true,
        canApproveBudgets: true,
        scopes: ["issues:write", "secrets:read"],
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.permissions.canCreateAgents).toBe(true);
    expect(body.permissions.canApproveBudgets).toBe(true);
    expect(body.permissions.scopes).toEqual(["issues:write", "secrets:read"]);
  });

  test("permission update for a missing agent returns 404", async ({ request }) => {
    const res = await request.patch(`/api/agents/${invalidCompanyId}/permissions`, {
      data: { canCreateAgents: true },
    });
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("setup: create authenticated-mode companies, user, and keys", async () => {
    const signUpRes = await authContext.post("/api/auth/sign-up/email", {
      data: {
        email: `auth-access-${randomBytes(6).toString("hex")}@example.com`,
        password: "correct horse battery staple",
        name: "Scoped Board User",
      },
    });
    expect(signUpRes.status()).toBe(201);
    const signUp = await signUpRes.json();
    const userId = signUp.user.id;
    authUserToken = signUp.token;
    const authHeaders = { Authorization: `Bearer ${authUserToken}` };

    const companyRes = await authContext.post("/api/companies", {
      data: { name: "Authenticated Scoped Co" },
      headers: authHeaders,
    });
    expect(companyRes.status()).toBe(201);
    authCompanyId = (await companyRes.json()).id;

    const otherCompanyRes = await authContext.post("/api/companies", {
      data: { name: "Authenticated Other Co" },
      headers: authHeaders,
    });
    expect(otherCompanyRes.status()).toBe(201);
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
    expect(agentRes.status()).toBe(201);
    const authAgentId = (await agentRes.json()).id;

    const keyRes = await authContext.post(`/api/companies/${authCompanyId}/agents/${authAgentId}/keys`, {
      data: { name: "authenticated-agent-key" },
      headers: authHeaders,
    });
    expect(keyRes.status()).toBe(201);
    authAgentKey = (await keyRes.json()).key;
  });

  test("board API key authenticates and is scoped to its company", async () => {
    const boardContext = await apiRequest.newContext({
      baseURL: authBaseURL,
      extraHTTPHeaders: { Authorization: `Bearer ${scopedBoardToken}` },
    });

    const sessionRes = await boardContext.get("/api/auth/get-session");
    expect(sessionRes.ok()).toBeTruthy();
    const session = await sessionRes.json();
    expect(session.user.email).toContain("@example.com");
    expect(session.companyIds).toEqual([authCompanyId]);

    const allowedRes = await boardContext.get(`/api/companies/${authCompanyId}/sidebar-badges`);
    expect(allowedRes.ok()).toBeTruthy();

    const deniedRes = await boardContext.get(`/api/companies/${authOtherCompanyId}/sidebar-badges`);
    expect(deniedRes.status()).toBe(403);
    const denied = await deniedRes.json();
    expect(denied.error.code).toBe("FORBIDDEN");

    await boardContext.dispose();
  });

  test("agent API key authenticates and denies cross-company access", async () => {
    const agentContext = await apiRequest.newContext({
      baseURL: authBaseURL,
      extraHTTPHeaders: { Authorization: `Bearer ${authAgentKey}` },
    });

    const allowedRes = await agentContext.get(`/api/companies/${authCompanyId}/sidebar-badges`);
    expect(allowedRes.ok()).toBeTruthy();

    const deniedRes = await agentContext.get(`/api/companies/${authOtherCompanyId}/sidebar-badges`);
    expect(deniedRes.status()).toBe(403);
    const denied = await deniedRes.json();
    expect(denied.error.code).toBe("FORBIDDEN");

    await agentContext.dispose();
  });

  test("invalid bearer token is rejected by session endpoint", async () => {
    const res = await authContext.get("/api/auth/get-session", {
      headers: { Authorization: "Bearer invalid-token" },
    });
    expect(res.status()).toBe(401);
  });

  test("cleanup: delete local companies", async ({ request }) => {
    const companyRes = await request.delete(`/api/companies/${companyId}`);
    expect(companyRes.ok()).toBeTruthy();

    const otherCompanyRes = await request.delete(`/api/companies/${otherCompanyId}`);
    expect(otherCompanyRes.ok()).toBeTruthy();
  });
});
