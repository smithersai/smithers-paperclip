import { test, expect } from "@playwright/test";

test.describe.serial("Agent Lifecycle", () => {
  let companyId: string;
  let ceoId: string;
  let engineerId: string;
  let apiKeyId: string;

  test("setup: create a company", async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: { name: "Agent Test Co" },
    });
    expect(res.status()).toBe(201);
    companyId = (await res.json()).id;
  });

  test("create CEO agent with claude_local runtime", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Alice CEO",
        role: "executive",
        title: "Chief Executive Officer",
        runtimeType: "claude_local",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Alice CEO");
    expect(body.role).toBe("executive");
    expect(body.title).toBe("Chief Executive Officer");
    expect(body.runtimeType).toBe("claude_local");
    expect(body.status).toBe("active");
    ceoId = body.id;
  });

  test("CEO has auto-generated urlKey", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/agents/${ceoId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    // slugify("Alice CEO") -> "alice-ceo"
    expect(body.urlKey).toMatch(/^alice-ceo/);
  });

  test("CEO has default role and capabilities", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/agents/${ceoId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.role).toBe("executive");
    // capabilities defaults to empty array
    expect(body.capabilities).toEqual([]);
  });

  test("create engineer agent that reports to CEO", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Bob Engineer",
        role: "engineer",
        title: "Senior Engineer",
        runtimeType: "codex_local",
        reportsTo: ceoId,
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Bob Engineer");
    expect(body.reportsTo).toBe(ceoId);
    expect(body.runtimeType).toBe("codex_local");
    engineerId = body.id;
  });

  test("verify reportsTo relationship", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/agents/${engineerId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.reportsTo).toBe(ceoId);
  });

  test("list agents shows 2", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/agents`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBe(2);
  });

  test("update agent title", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/agents/${engineerId}`,
      {
        data: { title: "Principal Engineer" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.title).toBe("Principal Engineer");
  });

  test("pause agent with reason", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/agents/${engineerId}/pause`,
      {
        data: { reason: "On vacation" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
    expect(body.pauseReason).toBe("On vacation");
  });

  test("verify status is paused", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/agents/${engineerId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("paused");
  });

  test("resume agent", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/agents/${engineerId}/resume`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
    // pauseReason should be cleared
    expect(body.pauseReason).toBeNull();
  });

  test("verify status is active", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/agents/${engineerId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("active");
  });

  test("create API key for agent", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/agents/${engineerId}/keys`,
      {
        data: { name: "test-key" },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.key).toBeTruthy();
    expect(body.key).toMatch(/^pcp_/);
    expect(body.keyPrefix).toBeTruthy();
    expect(body.keyPrefix).toMatch(/^pcp_/);
    expect(body.name).toBe("test-key");
    apiKeyId = body.id;
  });

  test("list API keys includes the created key", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/agents/${engineerId}/keys`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((k: any) => k.id === apiKeyId);
    expect(found).toBeTruthy();
    expect(found.name).toBe("test-key");
    // The full key should NOT be returned in list
    expect(found.key).toBeUndefined();
  });

  test("revoke API key", async ({ request }) => {
    await ensureRevocableApiKey(request);

    const res = await request.delete(
      `/api/companies/${companyId}/agents/${engineerId}/keys/${apiKeyId}`
    );
    expect(res.status()).toBe(204);
  });

  test("terminate agent (irreversible)", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/agents/${engineerId}/terminate`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("terminated");
  });

  test("verify terminated status", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/agents/${engineerId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("terminated");
  });

  test("cannot pause a terminated agent", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/agents/${engineerId}/pause`,
      {
        data: { reason: "try" },
      }
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  test("cannot create key for terminated agent", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/agents/${engineerId}/keys`,
      {
        data: { name: "should-fail" },
      }
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  test("create agent without name returns 400", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: { role: "general" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });

  async function ensureRevocableApiKey(request: any) {
    if (companyId && engineerId && apiKeyId) return;

    if (!companyId) {
      const companyRes = await request.post("/api/companies", {
        data: { name: "Agent Test Co" },
      });
      expect(companyRes.status()).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!engineerId) {
      const agentRes = await request.post(`/api/companies/${companyId}/agents`, {
        data: {
          name: "Bob Engineer",
          role: "engineer",
          title: "Senior Engineer",
          runtimeType: "codex_local",
        },
      });
      expect(agentRes.status()).toBe(201);
      engineerId = (await agentRes.json()).id;
    }

    const keyRes = await request.post(
      `/api/companies/${companyId}/agents/${engineerId}/keys`,
      { data: { name: "test-key" } }
    );
    expect(keyRes.status()).toBe(201);
    apiKeyId = (await keyRes.json()).id;
  }
});
