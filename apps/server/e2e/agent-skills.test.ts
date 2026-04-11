import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Agent Skills", () => {
  let ctx: TestContext;

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;
  let codexAgentId: string;
  let reviewSkillId: string;
  let deploySkillId: string;
  const reviewSkillKey = "paperclip/review/checklist";
  const deploySkillKey = "paperclip/deploy/runbook";

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  it("setup: create company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Agent Skills Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("setup: create claude agent", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Skillful Claude",
        role: "engineer",
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.runtimeType).toBe("claude_local");
    agentId = body.id;
  });

  it("company skill registry starts empty for this company", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/skills`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.find((skill: any) => skill.key === reviewSkillKey)).toBeUndefined();
  });

  it("create review checklist company skill", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/skills`, {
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
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBeTruthy();
    expect(body.key).toBe(reviewSkillKey);
    expect(body.name).toBe("Review Checklist");
    reviewSkillId = body.id;
  });

  it("created skill returns normalized metadata", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/skills/${reviewSkillId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.sourceType).toBe("local_path");
    expect(body.trustLevel).toBe("markdown_only");
    expect(body.compatibility).toBe("compatible");
    expect(body.fileInventory).toEqual([{ path: "SKILL.md", kind: "skill" }]);
    expect(body.editable).toBe(true);
  });

  it("create deployment runbook company skill", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/skills`, {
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
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.key).toBe(deploySkillKey);
    expect(body.name).toBe("Deployment Runbook");
    deploySkillId = body.id;
  });

  it("list company skills includes both skills", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/skills`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const keys = body.map((skill: any) => skill.key);
    expect(keys).toContain(reviewSkillKey);
    expect(keys).toContain(deploySkillKey);
  });

  it("get skill by id returns detail", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/skills/${reviewSkillId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(reviewSkillId);
    expect(body.usedByAgents).toEqual([]);
  });

  it("get skill by key returns the same skill", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/skills/${encodeURIComponent(reviewSkillKey)}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(reviewSkillId);
    expect(body.key).toBe(reviewSkillKey);
  });

  it("read skill file content", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/skills/${reviewSkillId}/files?path=SKILL.md`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.skillId).toBe(reviewSkillId);
    expect(body.path).toBe("SKILL.md");
    expect(body.content).toContain("Use focused");
  });

  it("update skill file content", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/skills/${reviewSkillId}/files`,
      {
        data: {
          path: "SKILL.md",
          content: "# Review\n\nCheck correctness, tests, and rollout risk.",
        },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.content).toContain("rollout risk");
  });

  it("updated skill file content is persisted", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/skills/${reviewSkillId}/files?path=SKILL.md`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.content).toContain("Check correctness");
  });

  it("agent skill snapshot lists company skills as available", async () => {
    const res = await ctx.request.get(`/api/agents/${agentId}/skills?companyId=${companyId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.adapterType).toBe("claude_local");
    expect(body.supported).toBe(true);
    const review = body.entries.find((entry: any) => entry.key === reviewSkillKey);
    expect(review).toBeTruthy();
    expect(review.desired).toBe(false);
    expect(review.state).toBe("available");
  });

  it("sync desired skill assignment to agent", async () => {
    const res = await ctx.request.post(`/api/agents/${agentId}/skills/sync?companyId=${companyId}`, {
      data: { desiredSkills: [reviewSkillKey] },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.desiredSkills).toEqual([reviewSkillKey]);
  });

  it("agent skill snapshot persists desired skill", async () => {
    const res = await ctx.request.get(`/api/agents/${agentId}/skills?companyId=${companyId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.desiredSkills).toEqual([reviewSkillKey]);
  });

  it("desired skill entry is configured and other skill remains available", async () => {
    const res = await ctx.request.get(`/api/agents/${agentId}/skills?companyId=${companyId}`);
    const body = await res.json();
    const review = body.entries.find((entry: any) => entry.key === reviewSkillKey);
    const deploy = body.entries.find((entry: any) => entry.key === deploySkillKey);
    expect(review.state).toBe("configured");
    expect(review.desired).toBe(true);
    expect(deploy.state).toBe("available");
    expect(deploy.desired).toBe(false);
  });

  it("sync multiple desired skills", async () => {
    const res = await ctx.request.post(`/api/agents/${agentId}/skills/sync?companyId=${companyId}`, {
      data: { desiredSkills: [reviewSkillKey, deploySkillKey] },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.desiredSkills).toEqual([reviewSkillKey, deploySkillKey]);
  });

  it("agent detail stores desired skill metadata", async () => {
    const res = await ctx.request.get(`/api/agents/${agentId}?companyId=${companyId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.metadata.desiredSkills).toEqual([reviewSkillKey, deploySkillKey]);
  });

  it("setup: create codex agent for adapter-specific skill sync", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Skillful Codex",
        role: "engineer",
        runtimeType: "codex_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.runtimeType).toBe("codex_local");
    codexAgentId = body.id;
  });

  it("codex agent skill snapshot reports codex adapter", async () => {
    const res = await ctx.request.get(`/api/agents/${codexAgentId}/skills?companyId=${companyId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.adapterType).toBe("codex_local");
    expect(body.entries.map((entry: any) => entry.key)).toContain(deploySkillKey);
  });

  it("sync deployment skill to codex agent", async () => {
    const res = await ctx.request.post(`/api/agents/${codexAgentId}/skills/sync?companyId=${companyId}`, {
      data: { desiredSkills: [deploySkillKey] },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const deploy = body.entries.find((entry: any) => entry.key === deploySkillKey);
    expect(deploy.desired).toBe(true);
    expect(deploy.state).toBe("configured");
  });

  it("available skills endpoint is reachable", async () => {
    const res = await ctx.request.get("/api/skills/available");
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.skills)).toBe(true);
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
