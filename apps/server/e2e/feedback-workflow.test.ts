import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { getSqlite } from "../src/domain/db/client.js";
import { nowEpoch } from "../src/api/helpers.js";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Feedback workflow", () => {
  let ctx: TestContext;
  const token = "feedback-user-token";

  beforeAll(async () => {
    ctx = await setupTestApp({ deploymentMode: "authenticated" });
    seedBoardUserSession({
      userId: "feedback-user",
      email: "feedback-user@example.com",
      token,
    });
  }, 30000);

  afterAll(() => {
    ctx?.cleanup();
  });

  it("captures vote/trace and exports a sanitized bundle", async () => {
    const company = await createCompany("Feedback Co", token);
    const issue = await createIssue(company.id, token, "Feedback issue");
    const comment = await createComment(company.id, issue.id, token, "token=super-secret-value");

    const voteRes = await ctx.request.post(`/api/issues/${issue.id}/feedback-votes`, {
      data: {
        targetType: "issue_comment",
        targetId: comment.id,
        vote: "up",
        reason: "useful",
        allowSharing: false,
      },
      headers: authHeaders(token),
    });
    expect(voteRes.status).toBe(201);
    const vote = await voteRes.json() as { id: string; targetType: string; targetId: string; vote: string };
    expect(vote.targetType).toBe("issue_comment");
    expect(vote.targetId).toBe(comment.id);
    expect(vote.vote).toBe("up");

    const tracesRes = await ctx.request.get(`/api/issues/${issue.id}/feedback-traces`, {
      headers: authHeaders(token),
    });
    expect(tracesRes.status).toBe(200);
    const traces = await tracesRes.json() as Array<{ id: string; feedbackVoteId: string }>;
    const trace = traces.find((row) => row.feedbackVoteId === vote.id);
    expect(trace).toBeTruthy();

    const exportRes = await ctx.request.post(`/api/companies/${company.id}/feedback/export`, {
      data: {
        traceIds: [trace?.id],
        includeLocalOnly: true,
      },
      headers: authHeaders(token),
    });
    expect(exportRes.status).toBe(201);
    const exported = await exportRes.json() as {
      bundleData?: {
        traceCount?: number;
      };
    };

    expect(exported.bundleData?.traceCount).toBe(1);

    const exportsRes = await ctx.request.get(`/api/companies/${company.id}/feedback/exports`, {
      headers: authHeaders(token),
    });
    expect(exportsRes.status).toBe(200);
    const exportsList = await exportsRes.json() as Array<{ bundleData?: unknown }>;
    expect(exportsList.length).toBeGreaterThan(0);

    const serialized = JSON.stringify(exportsList[0]?.bundleData ?? {});
    expect(serialized).not.toContain("super-secret-value");
  });

  async function createCompany(name: string, authToken: string) {
    const res = await ctx.request.post("/api/companies", {
      data: { name: `${name} ${Date.now()}-${Math.random().toString(16).slice(2, 8)}` },
      headers: authHeaders(authToken),
    });
    expect(res.status).toBe(201);
    return await res.json() as { id: string };
  }

  async function createIssue(companyId: string, authToken: string, title: string) {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title, priority: "medium" },
      headers: authHeaders(authToken),
    });
    expect(res.status).toBe(201);
    return await res.json() as { id: string };
  }

  async function createComment(companyId: string, issueId: string, authToken: string, body: string) {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/comments`, {
      data: { body },
      headers: authHeaders(authToken),
    });
    expect(res.status).toBe(201);
    return await res.json() as { id: string; body: string };
  }
});

function seedBoardUserSession(input: { userId: string; email: string; token: string }) {
  const db = getSqlite();
  const now = nowEpoch();
  db.prepare(
    `INSERT INTO users (id, email, name, password_hash, is_instance_admin, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET email = excluded.email, is_instance_admin = 1, updated_at = excluded.updated_at`,
  ).run(input.userId, input.email, input.userId, "hash", now, now);

  db.prepare(
    `INSERT INTO sessions (id, user_id, token, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, expires_at = excluded.expires_at`,
  ).run(
    randomUUID(),
    input.userId,
    sha256(input.token),
    now + 60 * 60,
    now,
  );
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}
