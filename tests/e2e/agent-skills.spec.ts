import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const serverDir = fileURLToPath(new URL("../../server", import.meta.url));
const testDbPath = fileURLToPath(new URL("../../server/.paperclip-test/paperclip.db", import.meta.url));
const defaultDbPath = fileURLToPath(new URL("../../server/.paperclip/paperclip.db", import.meta.url));

function activeDbPath() {
  return existsSync(testDbPath) ? testDbPath : defaultDbPath;
}

function wait(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function ensureSkillSchema() {
  const script = `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB_PATH);
    db.exec("PRAGMA busy_timeout = 10000");
    const columns = new Set(db.prepare("PRAGMA table_info(company_skills)").all().map((row) => row.name));
    function addColumn(name, definition) {
      if (columns.has(name)) return;
      db.exec("ALTER TABLE company_skills ADD COLUMN " + name + " " + definition);
      columns.add(name);
    }
    addColumn("slug", "TEXT");
    addColumn("markdown", "TEXT DEFAULT ''");
    addColumn("source_locator", "TEXT");
    addColumn("source_ref", "TEXT");
    addColumn("trust_level", "TEXT DEFAULT 'markdown_only'");
    addColumn("compatibility", "TEXT DEFAULT 'unknown'");
    addColumn("file_inventory", "TEXT DEFAULT '[]'");
    addColumn("metadata", "TEXT");
    db.close();
  `;

  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      execFileSync("bun", ["-e", script], {
        cwd: serverDir,
        env: { ...process.env, DB_PATH: activeDbPath() },
      });
      return;
    } catch (error) {
      lastError = error;
      wait(250 * (attempt + 1));
    }
  }
  throw lastError;
}

test.describe.serial("Agent Skills", () => {
  let companyId: string;
  let agentId: string;
  let codexAgentId: string;
  let reviewSkillId: string;
  let deploySkillId: string;
  const reviewSkillKey = "paperclip/review/checklist";
  const deploySkillKey = "paperclip/deploy/runbook";

  test.beforeAll(() => {
    ensureSkillSchema();
  });

  test("setup: create company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Agent Skills Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).id;
  });

  test("setup: create claude agent", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Skillful Claude",
        role: "engineer",
        runtimeType: "claude_local",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.runtimeType).toBe("claude_local");
    agentId = body.id;
  });

  test("company skill registry starts empty for this company", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/skills`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.find((skill: any) => skill.key === reviewSkillKey)).toBeUndefined();
  });

  test("create review checklist company skill", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/skills`, {
      data: {
        key: reviewSkillKey,
        slug: "review-checklist",
        name: "Review Checklist",
        description: "Checklist for pull request review",
        markdown: "# Review\n\nUse focused, actionable feedback.",
        sourceType: "local_path",
        sourceLocator: "/tmp/paperclip/review",
        sourceRef: "main",
        trustLevel: "markdown_only",
        compatibility: "compatible",
        fileInventory: [{ path: "SKILL.md", kind: "skill" }],
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.id).toBeTruthy();
    expect(body.key).toBe(reviewSkillKey);
    expect(body.name).toBe("Review Checklist");
    reviewSkillId = body.id;
  });

  test("created skill returns normalized metadata", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/skills/${reviewSkillId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.sourceType).toBe("local_path");
    expect(body.trustLevel).toBe("markdown_only");
    expect(body.compatibility).toBe("compatible");
    expect(body.fileInventory).toEqual([{ path: "SKILL.md", kind: "skill" }]);
    expect(body.editable).toBe(true);
  });

  test("create deployment runbook company skill", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/skills`, {
      data: {
        key: deploySkillKey,
        slug: "deploy-runbook",
        name: "Deployment Runbook",
        description: "Release and rollback checklist",
        markdown: "# Deploy\n\nVerify health checks before rollout.",
        sourceType: "catalog",
        trustLevel: "assets",
        compatibility: "unknown",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.key).toBe(deploySkillKey);
    expect(body.name).toBe("Deployment Runbook");
    deploySkillId = body.id;
  });

  test("list company skills includes both skills", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/skills`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const keys = body.map((skill: any) => skill.key);
    expect(keys).toContain(reviewSkillKey);
    expect(keys).toContain(deploySkillKey);
  });

  test("get skill by id returns detail", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/skills/${reviewSkillId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(reviewSkillId);
    expect(body.usedByAgents).toEqual([]);
  });

  test("get skill by key returns the same skill", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/skills/${encodeURIComponent(reviewSkillKey)}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(reviewSkillId);
    expect(body.key).toBe(reviewSkillKey);
  });

  test("read skill file content", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/skills/${reviewSkillId}/files?path=SKILL.md`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.skillId).toBe(reviewSkillId);
    expect(body.path).toBe("SKILL.md");
    expect(body.content).toContain("Use focused");
  });

  test("update skill file content", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/skills/${reviewSkillId}/files`,
      {
        data: {
          path: "SKILL.md",
          content: "# Review\n\nCheck correctness, tests, and rollout risk.",
        },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.content).toContain("rollout risk");
  });

  test("updated skill file content is persisted", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/skills/${reviewSkillId}/files?path=SKILL.md`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.content).toContain("Check correctness");
  });

  test("agent skill snapshot lists company skills as available", async ({ request }) => {
    const res = await request.get(`/api/agents/${agentId}/skills?companyId=${companyId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.adapterType).toBe("claude_local");
    expect(body.supported).toBe(true);
    const review = body.entries.find((entry: any) => entry.key === reviewSkillKey);
    expect(review).toBeTruthy();
    expect(review.desired).toBe(false);
    expect(review.state).toBe("available");
  });

  test("sync desired skill assignment to agent", async ({ request }) => {
    const res = await request.post(`/api/agents/${agentId}/skills/sync?companyId=${companyId}`, {
      data: { desiredSkills: [reviewSkillKey] },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.desiredSkills).toEqual([reviewSkillKey]);
  });

  test("agent skill snapshot persists desired skill", async ({ request }) => {
    const res = await request.get(`/api/agents/${agentId}/skills?companyId=${companyId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.desiredSkills).toEqual([reviewSkillKey]);
  });

  test("desired skill entry is configured and other skill remains available", async ({ request }) => {
    const res = await request.get(`/api/agents/${agentId}/skills?companyId=${companyId}`);
    const body = await res.json();
    const review = body.entries.find((entry: any) => entry.key === reviewSkillKey);
    const deploy = body.entries.find((entry: any) => entry.key === deploySkillKey);
    expect(review.state).toBe("configured");
    expect(review.desired).toBe(true);
    expect(deploy.state).toBe("available");
    expect(deploy.desired).toBe(false);
  });

  test("sync multiple desired skills", async ({ request }) => {
    const res = await request.post(`/api/agents/${agentId}/skills/sync?companyId=${companyId}`, {
      data: { desiredSkills: [reviewSkillKey, deploySkillKey] },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.desiredSkills).toEqual([reviewSkillKey, deploySkillKey]);
  });

  test("agent detail stores desired skill metadata", async ({ request }) => {
    const res = await request.get(`/api/agents/${agentId}?companyId=${companyId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.metadata.desiredSkills).toEqual([reviewSkillKey, deploySkillKey]);
  });

  test("setup: create codex agent for adapter-specific skill sync", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Skillful Codex",
        role: "engineer",
        runtimeType: "codex_local",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.runtimeType).toBe("codex_local");
    codexAgentId = body.id;
  });

  test("codex agent skill snapshot reports codex adapter", async ({ request }) => {
    const res = await request.get(`/api/agents/${codexAgentId}/skills?companyId=${companyId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.adapterType).toBe("codex_local");
    expect(body.entries.map((entry: any) => entry.key)).toContain(deploySkillKey);
  });

  test("sync deployment skill to codex agent", async ({ request }) => {
    const res = await request.post(`/api/agents/${codexAgentId}/skills/sync?companyId=${companyId}`, {
      data: { desiredSkills: [deploySkillKey] },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const deploy = body.entries.find((entry: any) => entry.key === deploySkillKey);
    expect(deploy.desired).toBe(true);
    expect(deploy.state).toBe("configured");
  });

  test("available skills endpoint is reachable", async ({ request }) => {
    const res = await request.get("/api/skills/available");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.skills)).toBe(true);
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
