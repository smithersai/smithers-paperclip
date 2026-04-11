import { afterEach, describe, expect, it } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

const ADAPTER_PARITY_TICKET = "036-runtime-adapter-parity";

describe("runtime adapter parity deferrals", () => {
  let ctx: TestContext | null = null;

  afterEach(() => {
    ctx?.cleanup();
    ctx = null;
  });

  it("keeps runtime adapter and skill discovery endpoints available", async () => {
    ctx = await setupTestApp();

    const adaptersRes = await ctx.request.get("/api/adapters");
    expect(adaptersRes.status).toBe(200);
    const adapters = await adaptersRes.json();
    expect(Array.isArray(adapters)).toBe(true);
    expect(adapters.length).toBeGreaterThan(0);

    const schemaRes = await ctx.request.get("/api/adapters/claude_local/config-schema");
    expect(schemaRes.status).toBe(200);
    const schema = await schemaRes.json();
    expect(typeof schema).toBe("object");

    const availableSkillsRes = await ctx.request.get("/api/skills/available");
    expect(availableSkillsRes.status).toBe(200);
    const availableSkills = await availableSkillsRes.json();
    expect(Array.isArray(availableSkills.skills)).toBe(true);
  });

  it("returns explicit 501 responses for deferred adapter mutation routes", async () => {
    ctx = await setupTestApp();

    const calls = [
      () => ctx!.request.post("/api/adapters/install", { data: { type: "claude_local" } }),
      () => ctx!.request.delete("/api/adapters/claude_local"),
      () => ctx!.request.patch("/api/adapters/claude_local", { data: { disabled: true } }),
      () => ctx!.request.patch("/api/adapters/claude_local/override", { data: { paused: true } }),
      () => ctx!.request.post("/api/adapters/claude_local/reload"),
      () => ctx!.request.post("/api/adapters/claude_local/reinstall"),
    ];

    for (const call of calls) {
      const response = await call();
      expect(response.status).toBe(501);
      const payload = await response.json();
      expect(payload.error.code).toBe("NOT_IMPLEMENTED");
      expect(payload.details.ticket).toBe(ADAPTER_PARITY_TICKET);
      expect(payload.details.blockedFromRelease).toBe(true);
    }
  });

  it("returns 501 for deferred claude-login runtime bridge", async () => {
    ctx = await setupTestApp();

    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Adapter Deferral Co" },
    });
    expect(companyRes.status).toBe(201);
    const companyId = (await companyRes.json()).id as string;

    const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Adapter Deferral Agent",
        runtimeType: "claude_local",
      },
    });
    expect(agentRes.status).toBe(201);
    const agentId = (await agentRes.json()).id as string;

    const claudeLoginRes = await ctx.request.post(`/api/agents/${agentId}/claude-login`);
    expect(claudeLoginRes.status).toBe(501);
    const payload = await claudeLoginRes.json();
    expect(payload.error.code).toBe("NOT_IMPLEMENTED");
    expect(payload.details.ticket).toBe(ADAPTER_PARITY_TICKET);
    expect(payload.details.blockedFromRelease).toBe(true);
  });
});
