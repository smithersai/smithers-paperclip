import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("Agent Instructions Bundle", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  let companyId: string;
  let agentId: string;
  let externalRoot: string | null = null;
  const sentinelInstructions = [
    "# Agent Instructions",
    "",
    "INSTRUCTION_SENTINEL: follow this managed bundle.",
    "Repeat this line so token counts prove the heartbeat prompt included the bundle.",
    "INSTRUCTION_SENTINEL ".repeat(180),
  ].join("\n");

  afterAll(async () => {
    if (externalRoot) {
      rmSync(externalRoot, { recursive: true, force: true });
    }
    await ctx.cleanup();
  });

  it("setup: create company and test mock agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: {
        name: "Agent Instructions Co",
        description: "Company context for instruction bundle tests",
      },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Instruction Runner",
        role: "engineer",
        title: "Instruction Test Agent",
        runtimeType: "test_mock",
        capabilities: ["coding", "status-reporting"],
      },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("default managed bundle has AGENT.md", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/agents/${agentId}/instructions-bundle`);
    expect(res.ok).toBeTruthy();
    const bundle = await res.json();

    expect(bundle.mode).toBe("managed");
    expect(bundle.entryFile).toBe("AGENT.md");
    expect(bundle.resolvedEntryPath).toContain("AGENT.md");
    expect(bundle.managedRootPath).toContain(`companies/${companyId}/agents/${agentId}/instructions`);
    expect(bundle.rootPath).toBe(bundle.managedRootPath);
    expect(bundle.editable).toBe(true);

    const entry = bundle.files.find((file: any) => file.path === "AGENT.md");
    expect(entry).toBeTruthy();
    expect(entry.isEntryFile).toBe(true);

    const fileRes = await ctx.request.get(
      `/api/companies/${companyId}/agents/${agentId}/instructions-bundle/file?path=AGENT.md`,
    );
    expect(fileRes.ok).toBeTruthy();
    const file = await fileRes.json();
    expect(file.content).toContain("Agent Instructions Co");
    expect(file.content).toContain("Instruction Runner");
    expect(file.content).toContain("- coding");
  });

  it("managed file CRUD persists instruction files", async () => {
    await ensureInstructionAgent();

    const putRes = await ctx.request.put(`/api/companies/${companyId}/agents/${agentId}/instructions-bundle/file`, {
      data: {
        path: "notes/TOOLS.md",
        content: "# Tools\n\nUse focused local checks.",
      },
    });
    expect(putRes.ok).toBeTruthy();
    expect((await putRes.json()).path).toBe("notes/TOOLS.md");

    const getRes = await ctx.request.get(
      `/api/companies/${companyId}/agents/${agentId}/instructions-bundle/file?path=${encodeURIComponent("notes/TOOLS.md")}`,
    );
    expect(getRes.ok).toBeTruthy();
    expect((await getRes.json()).content).toContain("focused local checks");

    const listRes = await ctx.request.get(`/api/companies/${companyId}/agents/${agentId}/instructions-bundle`);
    expect(listRes.ok).toBeTruthy();
    const paths = (await listRes.json()).files.map((file: any) => file.path);
    expect(paths).toContain("AGENT.md");
    expect(paths).toContain("notes/TOOLS.md");

    const deleteRes = await ctx.request.delete(
      `/api/companies/${companyId}/agents/${agentId}/instructions-bundle/file?path=${encodeURIComponent("notes/TOOLS.md")}`,
    );
    expect(deleteRes.status).toBe(204);

    const afterDeleteRes = await ctx.request.get(`/api/companies/${companyId}/agents/${agentId}/instructions-bundle`);
    expect(afterDeleteRes.ok).toBeTruthy();
    const afterDeletePaths = (await afterDeleteRes.json()).files.map((file: any) => file.path);
    expect(afterDeletePaths).not.toContain("notes/TOOLS.md");
  });

  it("external mode reads an absolute instruction root", async () => {
    externalRoot = mkdtempSync(join(tmpdir(), "paperclip-agent-instructions-"));
    writeFileSync(join(externalRoot, "CLAUDE.md"), "# External Instructions\n\nUse the external bundle.", "utf8");

    const patchRes = await ctx.request.patch(
      `/api/agents/${agentId}/instructions-bundle?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          mode: "external",
          rootPath: externalRoot,
        },
      },
    );
    expect(patchRes.ok).toBeTruthy();
    const bundle = await patchRes.json();
    expect(bundle.mode).toBe("external");
    expect(bundle.rootPath).toBe(externalRoot);
    expect(bundle.entryFile).toBe("CLAUDE.md");
    expect(bundle.resolvedEntryPath).toBe(join(externalRoot, "CLAUDE.md"));
    expect(bundle.editable).toBe(false);

    const fileRes = await ctx.request.get(
      `/api/agents/${agentId}/instructions-bundle/file?companyId=${encodeURIComponent(companyId)}&path=CLAUDE.md`,
    );
    expect(fileRes.ok).toBeTruthy();
    expect((await fileRes.json()).content).toContain("external bundle");
  });

  it("heartbeat prompt includes managed entry file content", async () => {
    const switchRes = await ctx.request.patch(
      `/api/agents/${agentId}/instructions-bundle?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          mode: "managed",
          rootPath: null,
          entryFile: "AGENT.md",
        },
      },
    );
    expect(switchRes.ok).toBeTruthy();

    const saveRes = await ctx.request.put(
      `/api/agents/${agentId}/instructions-bundle/file?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          path: "AGENT.md",
          content: sentinelInstructions,
        },
      },
    );
    expect(saveRes.ok).toBeTruthy();

    const invokeRes = await ctx.request.post(
      `/api/agents/${agentId}/heartbeat/invoke?companyId=${encodeURIComponent(companyId)}`,
      {
        data: {
          source: "on_demand",
          triggerDetail: "manual",
          reason: "Instruction bundle prompt test",
        },
      },
    );
    expect(invokeRes.status).toBe(201);
    const run = await invokeRes.json();

    const finished = await waitForRun(run.id);
    expect(finished.status).toBe("succeeded");
    expect(finished.inputTokens).toBeGreaterThan(Math.floor(sentinelInstructions.length / 4));
  });

  async function ensureInstructionAgent() {
    if (companyId && agentId) return;

    const companyRes = await ctx.request.post("/api/companies", {
      data: {
        name: "Agent Instructions Co",
        description: "Company context for instruction bundle tests",
      },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Instruction Runner",
        role: "engineer",
        title: "Instruction Test Agent",
        runtimeType: "test_mock",
        capabilities: ["coding", "status-reporting"],
      },
    });
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  }

  async function waitForRun(runId: string) {
    const started = Date.now();
    while (Date.now() - started < 10_000) {
      const res = await ctx.request.get(`/api/heartbeat-runs/${runId}`);
      if (res.ok) {
        const run = await res.json();
        if (run.status === "succeeded" || run.status === "failed" || run.status === "cancelled") {
          return run;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`Heartbeat run ${runId} did not finish`);
  }
});
