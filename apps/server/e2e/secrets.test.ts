import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const dbPath = fileURLToPath(new URL("../../server/.paperclip-test/paperclip.db", import.meta.url));

function ensureSecretsSchema() {
  const script = `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB_PATH);
    const columns = new Set(db.prepare("PRAGMA table_info(company_secrets)").all().map((row) => row.name));
    if (!columns.has("latest_version")) {
      db.exec("ALTER TABLE company_secrets ADD COLUMN latest_version INTEGER NOT NULL DEFAULT 0");
    }
    if (!columns.has("created_by_user_id")) {
      db.exec("ALTER TABLE company_secrets ADD COLUMN created_by_user_id TEXT");
    }
    db.close();
  `;

  execFileSync("bun", ["-e", script], {
    cwd: serverDir,
    env: { ...process.env, DB_PATH: dbPath },
  });
}

describe("Secrets Management", () => {
  let ctx: TestContext;

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let secretId: string;

  beforeAll(() => {
    ensureSecretsSchema();
  });

  it("setup: create a company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Secrets Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("create a secret", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/secrets`, {
      data: {
        name: "OPENAI_API_KEY",
        value: "sk-test-secret-value",
        description: "E2E secret",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBeTruthy();
    expect(body.companyId).toBe(companyId);
    expect(body.name).toBe("OPENAI_API_KEY");
    expect(body.provider).toBe("local_encrypted");
    expect(body.latestVersion).toBe(1);
    expect(body.value).toBeUndefined();
    expect(body.encryptedValue).toBeUndefined();
    secretId = body.id;
  });

  it("list secrets redacts secret values", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/secrets`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((secret: any) => secret.id === secretId);
    expect(found).toBeTruthy();
    expect(found.name).toBe("OPENAI_API_KEY");
    expect(found.latestVersion).toBe(1);
    expect(found.value).toBeUndefined();
    expect(found.encryptedValue).toBeUndefined();
    expect(JSON.stringify(found)).not.toContain("sk-test-secret-value");
  });

  it("duplicate secret name returns 409", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/secrets`, {
      data: { name: "OPENAI_API_KEY", value: "another-value" },
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("DUPLICATE");
  });

  it("rotate secret creates a new version", async () => {
    const res = await ctx.request.post(`/api/secrets/${secretId}/rotate`, {
      data: { value: "sk-rotated-secret-value" },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(secretId);
    expect(body.latestVersion).toBe(2);
    expect(body.value).toBeUndefined();
    expect(body.encryptedValue).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("sk-rotated-secret-value");
  });

  it("list secrets shows rotated version", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/secrets`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((secret: any) => secret.id === secretId);
    expect(found).toBeTruthy();
    expect(found.latestVersion).toBe(2);
  });

  it("rotate without value returns 400", async () => {
    const res = await ctx.request.post(`/api/secrets/${secretId}/rotate`, {
      data: {},
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("delete secret", async () => {
    const res = await ctx.request.delete(`/api/secrets/${secretId}`);
    expect(res.ok).toBeTruthy();
  });

  it("deleted secret is gone from list", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/secrets`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((secret: any) => secret.id === secretId);
    expect(found).toBeUndefined();
  });

  it("delete missing secret returns 404", async () => {
    const res = await ctx.request.delete(`/api/secrets/${secretId}`);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("create secret without value returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/secrets`, {
      data: { name: "MISSING_VALUE" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
