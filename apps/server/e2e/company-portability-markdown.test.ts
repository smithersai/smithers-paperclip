import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { setupTestApp, type TestContext } from "./helpers.js";

describe("Company markdown portability", () => {
  let ctx: TestContext;
  let sourceCompanyId = "";
  let importedCompanyId = "";
  let sourceAgentId = "";
  let sourceProjectId = "";
  let sourceIssueId = "";
  let sourceRoutineId = "";
  let exportedFiles: Record<string, unknown> = {};

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(async () => {
    if (sourceCompanyId) {
      await ctx.request.delete(`/api/companies/${sourceCompanyId}`);
    }
    if (importedCompanyId) {
      await ctx.request.delete(`/api/companies/${importedCompanyId}`);
    }
    ctx.cleanup();
  });

  it("exports markdown-first package via /exports and /exports/preview", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: {
        name: "Markdown Source Co",
        description: "Portability source",
      },
    });
    expect(companyRes.status).toBe(201);
    sourceCompanyId = (await companyRes.json()).id as string;

    const agentRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/agents`, {
      data: {
        name: "Markdown Agent",
        role: "engineer",
        runtimeType: "claude_local",
        runtimeConfig: {
          apiKey: "pcp_markdown_should_not_leak",
          workspacePath: "/Users/local/private/path",
        },
      },
    });
    expect(agentRes.status).toBe(201);
    sourceAgentId = (await agentRes.json()).id as string;

    const projectRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/projects`, {
      data: {
        name: "Markdown Project",
        leadAgentId: sourceAgentId,
      },
    });
    expect(projectRes.status).toBe(201);
    sourceProjectId = (await projectRes.json()).id as string;

    const issueRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/issues`, {
      data: {
        title: "Markdown Issue",
        projectId: sourceProjectId,
        agentAssigneeId: sourceAgentId,
      },
    });
    expect(issueRes.status).toBe(201);
    sourceIssueId = (await issueRes.json()).id as string;

    const routineRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/routines`, {
      data: {
        title: "Markdown Routine",
        assigneeId: sourceAgentId,
        projectId: sourceProjectId,
        parentIssueId: sourceIssueId,
      },
    });
    expect(routineRes.status).toBe(201);
    sourceRoutineId = (await routineRes.json()).id as string;

    const triggerRes = await ctx.request.post(
      `/api/companies/${sourceCompanyId}/routines/${sourceRoutineId}/triggers`,
      {
        data: {
          type: "schedule",
          cronExpression: "*/15 * * * *",
          timezone: "UTC",
          signingSecret: "routine_secret_should_not_leak",
        },
      },
    );
    expect(triggerRes.status).toBe(201);

    const previewRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/exports/preview`, {
      data: {},
    });
    expect(previewRes.status).toBe(200);
    const preview = await previewRes.json();
    expect(preview.rootPath).toBe("markdown-source-co");
    expect(preview.fileInventory.some((file: any) => file.path === "COMPANY.md")).toBe(true);
    expect(preview.fileInventory.some((file: any) => file.path === ".paperclip.yaml")).toBe(true);
    expect(preview.fileInventory.some((file: any) => file.path === "README.md")).toBe(true);
    expect(preview.counts.agents).toBe(1);
    expect(preview.counts.projects).toBe(1);
    expect(preview.counts.issues).toBe(1);
    expect(preview.paperclipExtensionPath).toBe(".paperclip.yaml");

    const exportRes = await ctx.request.post(`/api/companies/${sourceCompanyId}/exports`, {
      data: {},
    });
    expect(exportRes.status).toBe(200);
    const bundle = await exportRes.json();
    exportedFiles = bundle.files;
    expect(bundle.manifest.company?.name).toBe("Markdown Source Co");
    expect(typeof bundle.files["COMPANY.md"]).toBe("string");
    expect(typeof bundle.files[".paperclip.yaml"]).toBe("string");
    expect(typeof bundle.files["README.md"]).toBe("string");

    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain("pcp_markdown_should_not_leak");
    expect(serialized).not.toContain("routine_secret_should_not_leak");
    expect(serialized).not.toContain("/Users/local/private/path");

    const companyMarkdown = String(bundle.files["COMPANY.md"] ?? "");
    expect(companyMarkdown).toContain('schema: "agentcompanies/v1"');
    const extensionYaml = String(bundle.files[".paperclip.yaml"] ?? "");
    expect(extensionYaml).toContain('schema: "paperclip/v1"');
    expect(extensionYaml).toContain("fidelityMapJson:");
  });

  it("supports markdown import preview with deterministic plans and collisions", async () => {
    const res = await ctx.request.post("/api/companies/import/preview", {
      data: {
        source: {
          type: "inline",
          files: exportedFiles,
        },
        target: {
          mode: "existing_company",
          companyId: sourceCompanyId,
        },
        collisionStrategy: "skip",
      },
    });
    expect(res.status).toBe(200);
    const preview = await res.json();
    expect(preview.errors).toEqual([]);
    expect(preview.plan.companyAction).toBe("update");
    expect(preview.plan.agentPlans[0]?.action).toBe("skip");
    expect(preview.plan.projectPlans[0]?.action).toBe("skip");
    expect(preview.plan.issuePlans[0]?.action).toBe("skip");
    expect(preview.selectedAgentSlugs).toContain("markdown-agent");
    expect(preview.manifest.issues[0]?.routine?.triggers.length).toBeGreaterThan(0);
  });

  it("imports markdown package into a new company and keeps timers disabled", async () => {
    const importRes = await ctx.request.post("/api/companies/import", {
      data: {
        source: {
          type: "inline",
          files: exportedFiles,
        },
        target: {
          mode: "new_company",
          newCompanyName: "Markdown Imported Co",
        },
        collisionStrategy: "rename",
      },
    });
    expect(importRes.status).toBe(201);
    const imported = await importRes.json();
    expect(imported.company.action).toBe("created");
    importedCompanyId = imported.company.id as string;
    expect(imported.agents[0]?.action).toBe("created");

    const agentsRes = await ctx.request.get(`/api/companies/${importedCompanyId}/agents`);
    expect(agentsRes.status).toBe(200);
    const agents = await agentsRes.json();
    expect(agents.length).toBe(1);
    expect(agents[0].metadata.timerHeartbeatEnabled).toBe(false);

    const routinesRes = await ctx.request.get(`/api/companies/${importedCompanyId}/routines`);
    expect(routinesRes.status).toBe(200);
    const routines = await routinesRes.json();
    expect(routines.length).toBe(1);
    expect(routines[0].status).toBe("paused");

    const routineDetailRes = await ctx.request.get(`/api/companies/${importedCompanyId}/routines/${routines[0].id}`);
    expect(routineDetailRes.status).toBe(200);
    const detail = await routineDetailRes.json();
    expect(Array.isArray(detail.triggers)).toBe(true);
    expect(detail.triggers.length).toBeGreaterThan(0);
    expect(detail.triggers[0].enabled).toBeFalsy();
  });
});
