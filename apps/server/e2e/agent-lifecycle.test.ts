import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Agent Lifecycle", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let ceoId: string;
  let engineerId: string;
  let apiKeyId: string;

  it("setup: create a company", async () => {
    const res = await ctx.request.post("/api/companies", {
      data: { name: "Agent Test Co" },
    });
    expect(res.status).toBe(201);
    companyId = (await res.json()).id;
  });

  it("create CEO agent with claude_local runtime", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Alice CEO",
        role: "executive",
        title: "Chief Executive Officer",
        runtimeType: "claude_local",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Alice CEO");
    expect(body.role).toBe("executive");
    expect(body.title).toBe("Chief Executive Officer");
    expect(body.runtimeType).toBe("claude_local");
    expect(body.status).toBe("active");
    ceoId = body.id;
  });

  it("CEO has auto-generated urlKey", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/agents/${ceoId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    // slugify("Alice CEO") -> "alice-ceo"
    expect(body.urlKey).toMatch(/^alice-ceo/);
  });

  it("CEO has default role and capabilities", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/agents/${ceoId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.role).toBe("executive");
    // capabilities defaults to empty array
    expect(body.capabilities).toEqual([]);
  });

  it("create engineer agent that reports to CEO", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Bob Engineer",
        role: "engineer",
        title: "Senior Engineer",
        runtimeType: "codex_local",
        reportsTo: ceoId,
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Bob Engineer");
    expect(body.reportsTo).toBe(ceoId);
    expect(body.runtimeType).toBe("codex_local");
    engineerId = body.id;
  });

  it("verify reportsTo relationship", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/agents/${engineerId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
  });

  it("list agents shows 2", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/agents`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBe(2);
  });

  it("update agent title", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/agents/${engineerId}`,
      {
        data: { title: "Principal Engineer" },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.title).toBe("Principal Engineer");
  });

  it("pause agent with reason", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/agents/${engineerId}/pause`,
      {
        data: { reason: "On vacation" },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
    expect(body.pauseReason).toBe("On vacation");
  });

  it("verify status is paused", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/agents/${engineerId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
  });

  it("resume agent", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/agents/${engineerId}/resume`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
    // pauseReason should be cleared
    expect(body.pauseReason).toBeNull();
  });

  it("verify status is active", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/agents/${engineerId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
  });

  it("create API key for agent", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/agents/${engineerId}/keys`,
      {
        data: { name: "test-key" },
      }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.key).toBeTruthy();
    expect(body.key).toMatch(/^pcp_/);
    expect(body.keyPrefix).toBeTruthy();
    expect(body.keyPrefix).toMatch(/^pcp_/);
    expect(body.name).toBe("test-key");
    apiKeyId = body.id;
  });

  it("list API keys includes the created key", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/agents/${engineerId}/keys`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((k: any) => k.id === apiKeyId);
    expect(found).toBeTruthy();
    expect(found.name).toBe("test-key");
    // The full key should NOT be returned in list
    expect(found.key).toBeUndefined();
  });

  it("revoke API key", async () => {
    await ensureRevocableApiKey();

    const res = await ctx.request.delete(
      `/api/companies/${companyId}/agents/${engineerId}/keys/${apiKeyId}`
    );
    expect(res.status).toBe(204);
  });

  it("terminate agent (irreversible)", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/agents/${engineerId}/terminate`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("terminated");
  });

  it("verify terminated status", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/agents/${engineerId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("terminated");
  });

  it("cannot pause a terminated agent", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/agents/${engineerId}/pause`,
      {
        data: { reason: "try" },
      }
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  it("cannot create key for terminated agent", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/agents/${engineerId}/keys`,
      {
        data: { name: "should-fail" },
      }
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  it("create agent without name returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/agents`, {
      data: { role: "general" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });

  async function ensureRevocableApiKey() {
    if (companyId && engineerId && apiKeyId) return;

    if (!companyId) {
      const companyRes = await ctx.request.post("/api/companies", {
        data: { name: "Agent Test Co" },
      });
      expect(companyRes.status).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!engineerId) {
      const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
        data: {
          name: "Bob Engineer",
          role: "engineer",
          title: "Senior Engineer",
          runtimeType: "codex_local",
        },
      });
      expect(agentRes.status).toBe(201);
      engineerId = (await agentRes.json()).id;
    }

    const keyRes = await ctx.request.post(
      `/api/companies/${companyId}/agents/${engineerId}/keys`,
      { data: { name: "test-key" } }
    );
    expect(keyRes.status).toBe(201);
    apiKeyId = (await keyRes.json()).id;
  }
});
