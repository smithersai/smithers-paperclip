import { afterEach, describe, expect, it } from "vitest";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { setupTestApp, type TestContext } from "./helpers.js";
import { getSqlite } from "../src/domain/db/client.js";
import { writeRuntimeEnv } from "../src/runtime-env.js";

type AuthSession = {
  token: string;
  user: { id: string };
  email: string;
};

async function signUp(ctx: TestContext, emailPrefix = "auth-policy"): Promise<AuthSession> {
  const email = `${emailPrefix}-${randomBytes(6).toString("hex")}@example.com`;
  const response = await ctx.request.post("/api/auth/sign-up/email", {
    data: {
      email,
      password: "correct horse battery staple",
      name: "Auth Policy User",
    },
  });
  expect(response.status).toBe(201);
  const session = await response.json();
  return { ...session, email };
}

async function createCompany(
  ctx: TestContext,
  token: string,
  name = "Policy Co",
): Promise<string> {
  const response = await ctx.request.post("/api/companies", {
    data: { name },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(201);
  return (await response.json()).id as string;
}

describe("Auth access policy", () => {
  let ctx: TestContext | null = null;

  afterEach(() => {
    ctx?.cleanup();
    ctx = null;
  });

  it("local trusted mode can mutate as implicit board", async () => {
    ctx = await setupTestApp();
    const response = await ctx.request.post("/api/companies", {
      data: { name: "Local Trusted Co" },
    });
    expect(response.status).toBe(201);
  });

  it("authenticated mode requires session or board key for board mutations", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const denied = await ctx.request.post("/api/companies", {
      data: { name: "Denied Co" },
    });
    expect(denied.status).toBe(401);
    const deniedList = await ctx.request.get("/api/companies");
    expect(deniedList.status).toBe(401);

    const session = await signUp(ctx);
    const allowed = await ctx.request.post("/api/companies", {
      data: { name: "Allowed Co" },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(allowed.status).toBe(201);
  });

  it("board API keys are hashed at rest and revocation blocks auth", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const session = await signUp(ctx);
    await createCompany(ctx, session.token, "Board Key Co");

    const created = await ctx.request.post("/api/auth/board-api-keys", {
      data: { name: "automation" },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(created.status).toBe(201);
    const key = await created.json();
    expect(key.key).toMatch(/^pcp_board_/);

    const row = getSqlite()
      .prepare("SELECT key_hash, revoked_at FROM board_api_keys WHERE id = ?")
      .get(key.id) as { key_hash: string; revoked_at: number | null };
    expect(row.key_hash).toBe(createHash("sha256").update(key.key).digest("hex"));
    expect(row.key_hash).not.toBe(key.key);
    expect(row.revoked_at).toBeNull();

    const usable = await ctx.request.get("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${key.key}` },
    });
    expect(usable.status).toBe(200);

    const revoke = await ctx.request.delete(`/api/auth/board-api-keys/${key.id}`, {
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(revoke.status).toBe(204);

    const revoked = await ctx.request.get("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${key.key}` },
    });
    expect(revoked.status).toBe(401);
  });

  it("sign-up/sign-in create sessions, invalid credentials fail, and expired sessions are rejected", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const session = await signUp(ctx, "sessions");

    const signIn = await ctx.request.post("/api/auth/sign-in/email", {
      data: {
        email: session.email,
        password: "correct horse battery staple",
      },
    });
    expect(signIn.status).toBe(200);
    const signedIn = await signIn.json();
    expect(typeof signedIn.token).toBe("string");
    expect(signedIn.user.id).toBe(session.user.id);

    const getSession = await ctx.request.get("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${signedIn.token}` },
    });
    expect(getSession.status).toBe(200);
    const currentSession = await getSession.json();
    expect(currentSession.user.id).toBe(session.user.id);
    expect(currentSession.session.userId).toBe(session.user.id);

    const invalidCredentials = await ctx.request.post("/api/auth/sign-in/email", {
      data: {
        email: session.email,
        password: "wrong-password",
      },
    });
    expect(invalidCredentials.status).toBe(401);

    const tokenHash = createHash("sha256").update(signedIn.token).digest("hex");
    getSqlite()
      .prepare("UPDATE sessions SET expires_at = ? WHERE token = ?")
      .run(nowEpoch() - 1, tokenHash);

    const expiredSession = await ctx.request.get("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${signedIn.token}` },
    });
    expect(expiredSession.status).toBe(401);
  });

  it("session revocation by ID invalidates that session", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const session = await signUp(ctx, "revoke");

    // Sign in twice to create two sessions
    const signIn1 = await ctx.request.post("/api/auth/sign-in/email", {
      data: {
        email: session.email,
        password: "correct horse battery staple",
      },
    });
    expect(signIn1.status).toBe(200);
    const session1 = await signIn1.json();

    const signIn2 = await ctx.request.post("/api/auth/sign-in/email", {
      data: {
        email: session.email,
        password: "correct horse battery staple",
      },
    });
    expect(signIn2.status).toBe(200);
    const session2 = await signIn2.json();

    // List sessions — should have at least 2 (sign-up session + 2 sign-ins)
    const listRes = await ctx.request.get("/api/auth/sessions", {
      headers: { Authorization: `Bearer ${session1.token}` },
    });
    expect(listRes.status).toBe(200);
    const sessions = await listRes.json();
    expect(sessions.length).toBeGreaterThanOrEqual(2);

    // Get the session ID for session2
    const session2TokenHash = createHash("sha256").update(session2.token).digest("hex");
    const session2Row = getSqlite()
      .prepare("SELECT id FROM sessions WHERE token = ?")
      .get(session2TokenHash) as { id: string };

    // Revoke session2 using session1's auth
    const revokeRes = await ctx.request.delete(`/api/auth/sessions/${session2Row.id}`, {
      headers: { Authorization: `Bearer ${session1.token}` },
    });
    expect(revokeRes.status).toBe(204);

    // session2 token should now be rejected
    const revokedCheck = await ctx.request.get("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${session2.token}` },
    });
    expect(revokedCheck.status).toBe(401);

    // session1 still works
    const session1Check = await ctx.request.get("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${session1.token}` },
    });
    expect(session1Check.status).toBe(200);
  });

  it("agent keys are scoped to company and mutation scopes", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const session = await signUp(ctx);
    const companyId = await createCompany(ctx, session.token, "Agent Scope Co");
    const otherCompanyId = await createCompany(ctx, session.token, "Agent Scope Other");

    const createdAgent = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Scoped Agent",
        runtimeType: "claude_local",
      },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(createdAgent.status).toBe(201);
    const agentId = (await createdAgent.json()).id as string;

    const readKeyRes = await ctx.request.post(`/api/companies/${companyId}/agents/${agentId}/keys`, {
      data: { name: "read-only", scopes: ["company:read"] },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(readKeyRes.status).toBe(201);
    const readKey = await readKeyRes.json();

    const allowedRead = await ctx.request.get(`/api/companies/${companyId}/sidebar-badges`, {
      headers: { Authorization: `Bearer ${readKey.key}` },
    });
    expect(allowedRead.status).toBe(200);

    const deniedCrossCompany = await ctx.request.get(`/api/companies/${otherCompanyId}/sidebar-badges`, {
      headers: { Authorization: `Bearer ${readKey.key}` },
    });
    expect(deniedCrossCompany.status).toBe(403);

    const deniedMutation = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Should Fail", runtimeType: "claude_local" },
      headers: { Authorization: `Bearer ${readKey.key}` },
    });
    expect(deniedMutation.status).toBe(403);
    expect((await deniedMutation.json()).error.code).toBe("INSUFFICIENT_SCOPE");

    const writeKeyRes = await ctx.request.post(`/api/companies/${companyId}/agents/${agentId}/keys`, {
      data: { name: "writer", scopes: ["company:write", "agents:create"] },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(writeKeyRes.status).toBe(201);
    const writeKey = await writeKeyRes.json();

    const allowedMutation = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Allowed", runtimeType: "claude_local" },
      headers: { Authorization: `Bearer ${writeKey.key}` },
    });
    expect(allowedMutation.status).toBe(201);

    getSqlite().prepare("UPDATE agents SET status = 'pending_approval' WHERE id = ?").run(agentId);
    const pendingAuth = await ctx.request.get(`/api/companies/${companyId}/sidebar-badges`, {
      headers: { Authorization: `Bearer ${readKey.key}` },
    });
    expect(pendingAuth.status).toBe(401);
  });

  it("company permission grants are enforced for invite creation", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const session = await signUp(ctx);
    const companyId = await createCompany(ctx, session.token, "Permission Co");

    const createdAgent = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { name: "Permission Agent", runtimeType: "claude_local" },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(createdAgent.status).toBe(201);
    const agentId = (await createdAgent.json()).id as string;

    const keyRes = await ctx.request.post(`/api/companies/${companyId}/agents/${agentId}/keys`, {
      data: { name: "permission-key", scopes: ["company:write"] },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(keyRes.status).toBe(201);
    const key = await keyRes.json();

    const denied = await ctx.request.post(`/api/companies/${companyId}/invites`, {
      data: { allowedJoinTypes: "agent" },
      headers: { Authorization: `Bearer ${key.key}` },
    });
    expect(denied.status).toBe(403);

    getSqlite()
      .prepare(
        `INSERT INTO permission_grants (id, company_id, principal_type, principal_id, permission_key, scope, granted_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'agent', ?, 'users:invite', NULL, ?, ?, ?)`,
      )
      .run(randomUUID(), companyId, agentId, session.user.id, nowEpoch(), nowEpoch());

    const allowed = await ctx.request.post(`/api/companies/${companyId}/invites`, {
      data: { allowedJoinTypes: "agent" },
      headers: { Authorization: `Bearer ${key.key}` },
    });
    expect(allowed.status).toBe(201);
  });

  it("invite accept and join approval create company membership for invited humans", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const owner = await signUp(ctx, "invite-owner");
    const invited = await signUp(ctx, "invite-user");
    const companyId = await createCompany(ctx, owner.token, "Invite Human Co");

    const inviteCreate = await ctx.request.post(`/api/companies/${companyId}/invites`, {
      data: {
        allowedJoinTypes: "human",
      },
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(inviteCreate.status).toBe(201);
    const invite = await inviteCreate.json();

    const acceptInvite = await ctx.request.post(`/api/invites/${invite.token}/accept`, {
      data: {
        requestType: "human",
      },
      headers: { Authorization: `Bearer ${invited.token}` },
    });
    expect(acceptInvite.status).toBe(200);
    const joinRequest = await acceptInvite.json();
    expect(joinRequest.status).toBe("pending_approval");

    const approveJoin = await ctx.request.post(
      `/api/companies/${companyId}/join-requests/${joinRequest.id}/approve`,
      {
        data: {},
        headers: { Authorization: `Bearer ${owner.token}` },
      },
    );
    expect(approveJoin.status).toBe(200);
    expect((await approveJoin.json()).status).toBe("approved");

    const membership = getSqlite()
      .prepare("SELECT id, role FROM company_memberships WHERE company_id = ? AND user_id = ?")
      .get(companyId, invited.user.id) as { id: string; role: string } | undefined;
    expect(membership).toBeTruthy();
    expect(membership?.role).toBe("member");
  });

  it("trusted-origin and private-hostname guards enforce authenticated private policy", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const privateDenied = await ctx.app.request("http://public.example/api/health");
    expect(privateDenied.status).toBe(403);

    writeRuntimeEnv(ctx.config.instanceDir, {
      PRIVATE_HOST_ALLOWLIST: "public.example",
    });
    const privateAllowed = await ctx.app.request("http://public.example/api/health");
    expect(privateAllowed.status).toBe(200);

    const session = await signUp(ctx, "guard");
    const signIn = await ctx.request.post("/api/auth/sign-in/email", {
      data: {
        email: session.email,
        password: "correct horse battery staple",
      },
    });
    expect(signIn.status).toBe(200);
    const cookieHeader = signIn.headers.get("set-cookie");
    expect(cookieHeader).toBeTruthy();
    const cookie = cookieHeader!.split(";")[0];

    const originDenied = await ctx.request.post("/api/companies", {
      data: { name: "Origin Blocked Co" },
      headers: { Cookie: cookie },
    });
    expect(originDenied.status).toBe(403);
    expect((await originDenied.json()).error.code).toBe("UNTRUSTED_ORIGIN");

    const originAllowed = await ctx.request.post("/api/companies", {
      data: { name: "Origin Allowed Co" },
      headers: {
        Cookie: cookie,
        Origin: "http://localhost",
        Referer: "http://localhost/companies/new",
      },
    });
    expect(originAllowed.status).toBe(201);

    const boardKeyRes = await ctx.request.post("/api/auth/board-api-keys", {
      data: { name: "origin-bypass" },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(boardKeyRes.status).toBe(201);
    const boardKey = await boardKeyRes.json();

    const boardKeyMutation = await ctx.request.post("/api/companies", {
      data: { name: "Board Key Mutation Co" },
      headers: { Authorization: `Bearer ${boardKey.key}` },
    });
    expect(boardKeyMutation.status).toBe(201);
  });

  it("board claim, invite/join, and CLI auth challenge transitions are represented", async () => {
    ctx = await setupTestApp({
      deploymentMode: "authenticated",
      exposure: "private",
    });

    const session = await signUp(ctx, "transitions");
    const companyId = await createCompany(ctx, session.token, "Transition Co");

    const boardClaimCreate = await ctx.request.post("/api/board-claim", {
      data: {},
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(boardClaimCreate.status).toBe(201);
    const boardClaim = await boardClaimCreate.json();

    const boardClaimStatus = await ctx.request.get(
      `/api/board-claim/${boardClaim.token}?code=${encodeURIComponent(boardClaim.code)}`,
    );
    expect(boardClaimStatus.status).toBe(200);
    expect((await boardClaimStatus.json()).status).toBe("available");

    const boardClaimApply = await ctx.request.post(`/api/board-claim/${boardClaim.token}/claim`, {
      data: { code: boardClaim.code },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(boardClaimApply.status).toBe(200);
    expect((await boardClaimApply.json()).claimed).toBe(true);

    const inviteCreate = await ctx.request.post(`/api/companies/${companyId}/invites`, {
      data: { allowedJoinTypes: "agent" },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(inviteCreate.status).toBe(201);
    const invite = await inviteCreate.json();

    const acceptAgent = await ctx.request.post(`/api/invites/${invite.token}/accept`, {
      data: {
        requestType: "agent",
        agentName: "Invite Agent",
        adapterType: "claude_local",
      },
    });
    expect(acceptAgent.status).toBe(200);
    const joinRequest = await acceptAgent.json();
    expect(joinRequest.status).toBe("pending_approval");
    expect(joinRequest.claimSecret).toBeTruthy();

    const approveJoin = await ctx.request.post(
      `/api/companies/${companyId}/join-requests/${joinRequest.id}/approve`,
      {
        data: {},
        headers: { Authorization: `Bearer ${session.token}` },
      },
    );
    expect(approveJoin.status).toBe(200);
    expect((await approveJoin.json()).status).toBe("approved");

    const claimKey = await ctx.request.post(`/api/join-requests/${joinRequest.id}/claim-api-key`, {
      data: { claimSecret: joinRequest.claimSecret },
    });
    expect(claimKey.status).toBe(200);
    const claimedKey = await claimKey.json();
    expect(claimedKey.token).toMatch(/^pcp_/);

    const cliChallenge = await ctx.request.post("/api/cli-auth/challenges", {
      data: {
        command: "paperclip auth",
        requestedAccess: "board",
      },
    });
    expect(cliChallenge.status).toBe(201);
    const challenge = await cliChallenge.json();

    const challengePending = await ctx.request.get(
      `/api/cli-auth/challenges/${challenge.id}?token=${encodeURIComponent(challenge.token)}`,
    );
    expect(challengePending.status).toBe(200);
    expect((await challengePending.json()).status).toBe("pending");

    const challengeApprove = await ctx.request.post(`/api/cli-auth/challenges/${challenge.id}/approve`, {
      data: { token: challenge.token },
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(challengeApprove.status).toBe(200);
    expect((await challengeApprove.json()).status).toBe("approved");
  });
});

function nowEpoch() {
  return Math.floor(Date.now() / 1000);
}
