import { test, expect } from "@playwright/test";

test.describe.serial("Labels and Inbox", () => {
  let companyId: string;
  let issueId: string;
  let labelId1: string;
  let labelId2: string;

  test("setup: create company + issue", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Label Inbox Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const issueRes = await request.post(
      `/api/companies/${companyId}/issues`,
      {
        data: { title: "Label test issue", priority: "medium" },
      }
    );
    expect(issueRes.status()).toBe(201);
    issueId = (await issueRes.json()).id;
  });

  // ──── Labels ────────────────────────────────────────────────────

  test("create a label 'bug'", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/labels`, {
      data: { name: "bug", color: "#FF0000" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("bug");
    expect(body.color).toBe("#FF0000");
    labelId1 = body.id;
  });

  test("create a label 'enhancement'", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/labels`, {
      data: { name: "enhancement", color: "#00FF00" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("enhancement");
    labelId2 = body.id;
  });

  test("duplicate label name returns 409", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/labels`, {
      data: { name: "bug" },
    });
    expect(res.status()).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("DUPLICATE");
  });

  test("list labels shows 2", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/labels`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBe(2);
    const names = body.map((l: any) => l.name);
    expect(names).toContain("bug");
    expect(names).toContain("enhancement");
  });

  test("assign label to issue", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/labels`,
      {
        data: { labelId: labelId1 },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.issueId).toBe(issueId);
    expect(body.labelId).toBe(labelId1);
  });

  test("duplicate label assignment returns 409", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/labels`,
      {
        data: { labelId: labelId1 },
      }
    );
    expect(res.status()).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("DUPLICATE");
  });

  test("issue detail includes labels", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.labels).toBeTruthy();
    expect(body.labels.length).toBe(1);
    expect(body.labels[0].name).toBe("bug");
  });

  test("filter issues by label", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues?label=bug`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeTruthy();
  });

  test("remove label from issue", async ({ request }) => {
    await ensureAssignedLabel(request);

    const res = await request.delete(
      `/api/companies/${companyId}/issues/${issueId}/labels/${labelId1}`
    );
    expect(res.status()).toBe(204);
  });

  test("issue no longer has the label", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.labels.length).toBe(0);
  });

  // ──── Inbox ─────────────────────────────────────────────────────

  test("inbox shows the issue", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/inbox`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    // The issue is in backlog status, should appear in inbox
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeTruthy();
  });

  test("mark issue as read", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/inbox/${issueId}/read`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.issueId).toBe(issueId);
    expect(body.readAt).toBeTruthy();
  });

  test("archive issue from inbox", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/inbox/${issueId}/archive`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.archived).toBe(true);
  });

  test("archived issue not in default inbox", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/inbox`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeUndefined();
  });

  test("archived issue appears in archived inbox view", async ({
    request,
  }) => {
    const res = await request.get(
      `/api/companies/${companyId}/inbox?archived=true`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeTruthy();
  });

  test("unarchive issue", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/inbox/${issueId}/unarchive`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.archived).toBe(false);
  });

  test("unarchived issue back in default inbox", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/inbox`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeTruthy();
  });

  test("mark issue as unread", async ({ request }) => {
    const res = await request.delete(
      `/api/companies/${companyId}/inbox/${issueId}/read`
    );
    expect(res.status()).toBe(204);
  });

  test("sidebar badges include inbox count", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/sidebar-badges`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(typeof body.inbox).toBe("number");
    expect(typeof body.approvals).toBe("number");
  });

  // ──── Top-level inbox actions ───────────────────────────────────

  test("top-level mark issue as read", async ({ request }) => {
    const res = await request.post(`/api/issues/${issueId}/read`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.issueId).toBe(issueId);
    expect(body.readAt).toBeTruthy();
  });

  test("top-level inbox archive", async ({ request }) => {
    const res = await request.post(
      `/api/issues/${issueId}/inbox-archive`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.archived).toBe(true);
  });

  test("top-level inbox unarchive", async ({ request }) => {
    const res = await request.delete(
      `/api/issues/${issueId}/inbox-archive`
    );
    expect(res.status()).toBe(204);
  });

  test("top-level mark issue as unread", async ({ request }) => {
    const res = await request.delete(`/api/issues/${issueId}/read`);
    expect(res.status()).toBe(204);
  });

  // ──── Cleanup ───────────────────────────────────────────────────

  test("delete label", async ({ request }) => {
    const res = await request.delete(
      `/api/companies/${companyId}/labels/${labelId2}`
    );
    expect(res.status()).toBe(204);
  });

  test("create label without name returns 400", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/labels`, {
      data: { color: "#000" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });

  async function ensureAssignedLabel(request: any) {
    if (companyId && issueId && labelId1) return;

    if (!companyId) {
      const companyRes = await request.post("/api/companies", {
        data: { name: "Label Inbox Co" },
      });
      expect(companyRes.status()).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!issueId) {
      const issueRes = await request.post(`/api/companies/${companyId}/issues`, {
        data: { title: "Label test issue", priority: "medium" },
      });
      expect(issueRes.status()).toBe(201);
      issueId = (await issueRes.json()).id;
    }

    if (!labelId1) {
      const labelRes = await request.post(`/api/companies/${companyId}/labels`, {
        data: { name: "bug", color: "#FF0000" },
      });
      expect(labelRes.status()).toBe(201);
      labelId1 = (await labelRes.json()).id;
    }

    const assignRes = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/labels`,
      { data: { labelId: labelId1 } }
    );
    expect([201, 409]).toContain(assignRes.status());
  }
});
