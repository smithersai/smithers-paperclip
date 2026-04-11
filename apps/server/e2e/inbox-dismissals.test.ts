import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { getSqlite } from "../src/domain/db/client.js";
import { nowEpoch } from "../src/api/helpers.js";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Inbox dismissals", () => {
  let ctx: TestContext;
  const userOneToken = "inbox-user-one-token";
  const userTwoToken = "inbox-user-two-token";

  beforeAll(async () => {
    ctx = await setupTestApp({ deploymentMode: "authenticated" });
    seedBoardUserSession({
      userId: "user-one",
      email: "user-one@example.com",
      token: userOneToken,
    });
    seedBoardUserSession({
      userId: "user-two",
      email: "user-two@example.com",
      token: userTwoToken,
    });
  }, 30000);

  afterAll(() => {
    ctx?.cleanup();
  });

  it("upserts dismissals per user and isolates them across users and companies", async () => {
    const companyA = await createCompany("Dismissals A", userOneToken);
    const companyB = await createCompany("Dismissals B", userOneToken);

    const listBefore = await listDismissals(companyA.id, userOneToken);
    expect(listBefore).toEqual([]);

    const firstDismissal = await dismiss(companyA.id, userOneToken, "alert:budget");
    expect(firstDismissal.itemKey).toBe("alert:budget");

    await new Promise((resolve) => setTimeout(resolve, 5));
    const secondDismissal = await dismiss(companyA.id, userOneToken, "alert:budget");
    expect(secondDismissal.id).toBe(firstDismissal.id);

    const listUserOneCompanyA = await listDismissals(companyA.id, userOneToken);
    expect(listUserOneCompanyA).toHaveLength(1);
    expect(new Date(listUserOneCompanyA[0].dismissedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(firstDismissal.dismissedAt).getTime(),
    );

    const listUserTwoCompanyAInitial = await listDismissals(companyA.id, userTwoToken);
    expect(listUserTwoCompanyAInitial).toEqual([]);

    const userTwoDismissal = await dismiss(companyA.id, userTwoToken, "alert:budget");
    expect(userTwoDismissal.id).not.toBe(firstDismissal.id);

    const listUserTwoCompanyA = await listDismissals(companyA.id, userTwoToken);
    expect(listUserTwoCompanyA).toHaveLength(1);
    expect(listUserTwoCompanyA[0].itemKey).toBe("alert:budget");

    const companyBDismissal = await dismiss(companyB.id, userOneToken, "alert:budget");
    expect(companyBDismissal.id).not.toBe(firstDismissal.id);

    const listUserOneCompanyB = await listDismissals(companyB.id, userOneToken);
    expect(listUserOneCompanyB).toHaveLength(1);
    expect(listUserOneCompanyB[0].itemKey).toBe("alert:budget");

    const listUserOneCompanyAAfter = await listDismissals(companyA.id, userOneToken);
    expect(listUserOneCompanyAAfter).toHaveLength(1);
  });

  async function createCompany(name: string, token: string) {
    const res = await ctx.request.post("/api/companies", {
      data: { name: `${name} ${Date.now()}-${Math.random().toString(16).slice(2, 8)}` },
      headers: authHeaders(token),
    });
    expect(res.status).toBe(201);
    return await res.json() as { id: string };
  }

  async function listDismissals(companyId: string, token: string) {
    const res = await ctx.request.get(`/api/companies/${companyId}/inbox-dismissals`, {
      headers: authHeaders(token),
    });
    expect(res.status).toBe(200);
    return await res.json() as Array<{ id: string; itemKey: string; dismissedAt: string }>;
  }

  async function dismiss(companyId: string, token: string, itemKey: string) {
    const res = await ctx.request.post(`/api/companies/${companyId}/inbox-dismissals`, {
      data: { itemKey },
      headers: authHeaders(token),
    });
    expect([200, 201]).toContain(res.status);
    return await res.json() as { id: string; itemKey: string; dismissedAt: string };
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
