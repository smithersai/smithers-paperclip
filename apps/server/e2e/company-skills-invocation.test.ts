import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Company Skills Invocation", () => {
  let ctx: TestContext;
  let companyId: string;
  let skillId: string;
  let endpointServer: ReturnType<typeof Bun.serve> | null = null;

  beforeAll(async () => {
    ctx = await setupTestApp();
    endpointServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        const payload = await req.json().catch(() => ({}));
        return new Response(JSON.stringify({ ok: true, echo: payload }), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });
  });

  afterAll(() => {
    endpointServer?.stop(true);
    ctx.cleanup();
  });

  it("setup: create company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Skill Invocation Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("create skill with schema and endpoint config", async () => {
    const endpointUrl = `http://127.0.0.1:${endpointServer!.port}/invoke`;
    const res = await ctx.request.post(`/api/companies/${companyId}/skills`, {
      data: {
        key: "paperclip/release/assistant",
        slug: "release-assistant",
        name: "Release Assistant",
        description: "Validate release inputs",
        markdown: "# Release\n\nValidate checklist.",
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            ticketId: { type: "string" },
          },
          required: ["ticketId"],
        },
        endpointUrl,
        endpointMethod: "POST",
        version: "1.2.3",
      },
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("paperclip/release/assistant");
    expect(body.endpointUrl).toBe(endpointUrl);
    expect(body.endpointMethod).toBe("POST");
    expect(body.version).toBe("1.2.3");
    expect(body.active).toBe(true);
    skillId = body.id;
  });

  it("invoke validates parameters", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/skills/${skillId}/invoke`, {
      data: { input: {} },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("invoke succeeds and tracks invocation metadata", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/skills/${skillId}/invoke`, {
      data: { input: { ticketId: "PC-123" } },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.result.ok).toBe(true);
    expect(body.skill.invocationCount).toBeGreaterThanOrEqual(1);
    expect(body.skill.lastInvokedAt).toBeTruthy();
  });

  it("version endpoint bumps the patch version", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/skills/${skillId}/version`, {
      data: {},
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.version).toBe("1.2.4");
  });

  it("deactivate blocks invocation", async () => {
    const deactivate = await ctx.request.post(`/api/companies/${companyId}/skills/${skillId}/deactivate`, {
      data: {},
    });
    expect(deactivate.ok).toBeTruthy();
    const state = await deactivate.json();
    expect(state.active).toBe(false);

    const invoke = await ctx.request.post(`/api/companies/${companyId}/skills/${skillId}/invoke`, {
      data: { input: { ticketId: "PC-124" } },
    });
    expect(invoke.status).toBe(409);
    const error = await invoke.json();
    expect(error.error.code).toBe("INACTIVE");
  });

  it("built-in skills registry endpoints are available", async () => {
    const list = await ctx.request.get("/api/skills/built-ins");
    expect(list.ok).toBeTruthy();
    const listBody = await list.json();
    expect(Array.isArray(listBody.skills)).toBe(true);
    expect(listBody.skills.length).toBeGreaterThan(0);

    const key = listBody.skills[0].key;
    const detail = await ctx.request.get(`/api/skills/built-ins/${encodeURIComponent(key)}`);
    expect(detail.ok).toBeTruthy();
    const detailBody = await detail.json();
    expect(detailBody.key).toBe(key);
  });
});
