import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Labels and Inbox", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let issueId: string;
  let labelId1: string;
  let labelId2: string;

  it("setup: create company + issue", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Label Inbox Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const issueRes = await ctx.request.post(
      `/api/companies/${companyId}/issues`,
      {
        data: { title: "Label test issue", priority: "medium" },
      }
    );
    expect(issueRes.status).toBe(201);
    issueId = (await issueRes.json()).id;
  });

  // ──── Labels ────────────────────────────────────────────────────

  it("create a label 'bug'", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/labels`, {
      data: { name: "bug", color: "#FF0000" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("bug");
    expect(body.color).toBe("#FF0000");
    labelId1 = body.id;
  });

  it("create a label 'enhancement'", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/labels`, {
      data: { name: "enhancement", color: "#00FF00" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("enhancement");
    labelId2 = body.id;
  });

  it("duplicate label name returns 409", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/labels`, {
      data: { name: "bug" },
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("DUPLICATE");
  });

  it("list labels shows 2", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/labels`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBe(2);
    const names = body.map((l: any) => l.name);
    expect(names).toContain("bug");
    expect(names).toContain("enhancement");
  });

  it("assign label to issue", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/labels`,
      {
        data: { labelId: labelId1 },
      }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.issueId).toBe(issueId);
    expect(body.labelId).toBe(labelId1);
  });

  it("duplicate label assignment returns 409", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/labels`,
      {
        data: { labelId: labelId1 },
      }
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("DUPLICATE");
  });

  it("issue detail includes labels", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.labels).toBeTruthy();
    expect(body.labels.length).toBe(1);
    expect(body.labels[0].name).toBe("bug");
  });

  it("filter issues by label", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues?label=bug`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeTruthy();
  });

  it("remove label from issue", async () => {
    await ensureAssignedLabel();

    const res = await ctx.request.delete(
      `/api/companies/${companyId}/issues/${issueId}/labels/${labelId1}`
    );
    expect(res.status).toBe(204);
  });

  it("issue no longer has the label", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.labels.length).toBe(0);
  });

  // ──── Inbox ─────────────────────────────────────────────────────

  it("inbox shows the issue", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/inbox`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    // The issue is in backlog status, should appear in inbox
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeTruthy();
  });

  it("mark issue as read", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/inbox/${issueId}/read`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.issueId).toBe(issueId);
    expect(body.readAt).toBeTruthy();
  });

  it("archive issue from inbox", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/inbox/${issueId}/archive`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.archived).toBe(true);
  });

  it("archived issue not in default inbox", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/inbox`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeUndefined();
  });

  it("archived issue appears in archived inbox view", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/inbox?archived=true`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeTruthy();
  });

  it("unarchive issue", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/inbox/${issueId}/unarchive`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.archived).toBe(false);
  });

  it("unarchived issue back in default inbox", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/inbox`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    const found = body.find((i: any) => i.id === issueId);
    expect(found).toBeTruthy();
  });

  it("mark issue as unread", async () => {
    const res = await ctx.request.delete(
      `/api/companies/${companyId}/inbox/${issueId}/read`
    );
    expect(res.status).toBe(204);
  });

  it("sidebar badges include inbox count", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/sidebar-badges`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(typeof body.inbox).toBe("number");
    expect(typeof body.approvals).toBe("number");
  });

  // ──── Top-level inbox actions ───────────────────────────────────

  it("top-level mark issue as read", async () => {
    const res = await ctx.request.post(`/api/issues/${issueId}/read`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.issueId).toBe(issueId);
    expect(body.readAt).toBeTruthy();
  });

  it("top-level inbox archive", async () => {
    const res = await ctx.request.post(
      `/api/issues/${issueId}/inbox-archive`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.archived).toBe(true);
  });

  it("top-level inbox unarchive", async () => {
    const res = await ctx.request.delete(
      `/api/issues/${issueId}/inbox-archive`
    );
    expect(res.status).toBe(204);
  });

  it("top-level mark issue as unread", async () => {
    const res = await ctx.request.delete(`/api/issues/${issueId}/read`);
    expect(res.status).toBe(204);
  });

  // ──── Cleanup ───────────────────────────────────────────────────

  it("delete label", async () => {
    const res = await ctx.request.delete(
      `/api/companies/${companyId}/labels/${labelId2}`
    );
    expect(res.status).toBe(204);
  });

  it("create label without name returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/labels`, {
      data: { color: "#000" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });

  async function ensureAssignedLabel() {
    if (companyId && issueId && labelId1) return;

    if (!companyId) {
      const companyRes = await ctx.request.post("/api/companies", {
        data: { name: "Label Inbox Co" },
      });
      expect(companyRes.status).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!issueId) {
      const issueRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
        data: { title: "Label test issue", priority: "medium" },
      });
      expect(issueRes.status).toBe(201);
      issueId = (await issueRes.json()).id;
    }

    if (!labelId1) {
      const labelRes = await ctx.request.post(`/api/companies/${companyId}/labels`, {
        data: { name: "bug", color: "#FF0000" },
      });
      expect(labelRes.status).toBe(201);
      labelId1 = (await labelRes.json()).id;
    }

    const assignRes = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/labels`,
      { data: { labelId: labelId1 } }
    );
    expect([201, 409]).toContain(assignRes.status);
  }
});
