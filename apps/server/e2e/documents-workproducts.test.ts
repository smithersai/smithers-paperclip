import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Documents and Work Products", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let issueId: string;
  let docId: string;
  let firstRevisionId: string;
  let workProductId: string;
  let secondaryWorkProductId: string;
  let deletedWorkProductId: string;

  it("setup: create company + issue", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Doc Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const issueRes = await ctx.request.post(
      `/api/companies/${companyId}/issues`,
      {
        data: { title: "Doc test issue" },
      }
    );
    expect(issueRes.status).toBe(201);
    issueId = (await issueRes.json()).id;
  });

  it("create a document with key 'plan'", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents`,
      {
        data: {
          key: "plan",
          body: "# Version 1\n\nThis is the original plan.",
        },
      }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("plan");
    expect(body.body).toBe("# Version 1\n\nThis is the original plan.");
    docId = body.id;
  });

  it("get document by key", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.key).toBe("plan");
    expect(body.body).toBe("# Version 1\n\nThis is the original plan.");
  });

  it("update the document (creates revision)", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents`,
      {
        data: {
          key: "plan",
          body: "# Version 2\n\nUpdated plan with more detail.",
          changeSummary: "Added more detail",
        },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe(
      "# Version 2\n\nUpdated plan with more detail."
    );
    // The doc id stays the same on upsert
    expect(body.id).toBe(docId);
  });

  it("get revisions - should have at least 1 (the old version)", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    // We updated once, so there is 1 revision (the snapshot of version 1)
    expect(body.length).toBeGreaterThanOrEqual(1);
    // The revision should contain the old body
    const rev = body.find(
      (r: any) => r.body === "# Version 1\n\nThis is the original plan."
    );
    expect(rev).toBeTruthy();
    firstRevisionId = rev.id;
  });

  it("restore to first revision", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/restore/${firstRevisionId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe("# Version 1\n\nThis is the original plan.");
  });

  it("verify document body matches first version", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe("# Version 1\n\nThis is the original plan.");
  });

  it("revisions now have 2 entries (snapshot of v1 + snapshot of v2 before restore)", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(2);
  });

  it("list documents for issue", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBe(1);
    expect(body[0].key).toBe("plan");
  });

  it("create a work product", async () => {
    const res = await ctx.request.post(
      `/api/issues/${issueId}/work-products`,
      {
        data: {
          title: "PR #42 - API schema changes",
          type: "pull_request",
          provider: "github",
          url: "https://github.com/org/repo/pull/42",
          externalId: "42",
          isPrimary: true,
          summary: "Schema changes for the new API endpoints",
        },
      }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("PR #42 - API schema changes");
    expect(body.type).toBe("pull_request");
    expect(body.provider).toBe("github");
    expect(body.url).toBe("https://github.com/org/repo/pull/42");
    expect(body.externalId).toBe("42");
    expect(body.status).toBe("active");
    workProductId = body.id;
  });

  it("list work products for issue", async () => {
    const res = await ctx.request.get(
      `/api/issues/${issueId}/work-products`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((wp: any) => wp.id === workProductId);
    expect(found).toBeTruthy();
    expect(found.title).toBe("PR #42 - API schema changes");
  });

  it("creating a second primary work product demotes the prior primary transactionally", async () => {
    const res = await ctx.request.post(`/api/issues/${issueId}/work-products`, {
      data: {
        title: "Preview deployment",
        type: "preview_url",
        provider: "vercel",
        url: "https://preview.example.com",
        isPrimary: true,
      },
    });
    expect(res.status).toBe(201);
    secondaryWorkProductId = (await res.json()).id;

    const listRes = await ctx.request.get(`/api/issues/${issueId}/work-products`);
    expect(listRes.ok).toBeTruthy();
    const products = await listRes.json();
    const primaryIds = products.filter((product: any) => product.isPrimary).map((product: any) => product.id);
    expect(primaryIds).toEqual([secondaryWorkProductId]);
  });

  it("update work product", async () => {
    const res = await ctx.request.patch(
      `/api/work-products/${workProductId}`,
      {
        data: {
          title: "PR #42 - API schema (merged)",
          status: "merged",
          reviewState: "approved",
        },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.title).toBe("PR #42 - API schema (merged)");
    expect(body.status).toBe("merged");
    expect(body.reviewState).toBe("approved");
  });

  it("delete work product", async () => {
    await ensureWorkProduct();

    const target = secondaryWorkProductId || workProductId;
    deletedWorkProductId = target;
    const res = await ctx.request.delete(
      `/api/work-products/${target}`
    );
    expect(res.status).toBe(204);
  });

  it("deleted work product returns 404", async () => {
    const res = await ctx.request.patch(
      `/api/work-products/${deletedWorkProductId ?? workProductId}`,
      {
        data: { title: "should fail" },
      }
    );
    expect(res.status).toBe(404);
  });

  it("create document without key returns 400", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents`,
      {
        data: { body: "no key" },
      }
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("create work product without required fields returns 400", async () => {
    const res = await ctx.request.post(
      `/api/issues/${issueId}/work-products`,
      {
        data: { title: "Missing type and provider" },
      }
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("issue detail includes documents and work products arrays", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.documents).toBeTruthy();
    expect(Array.isArray(body.documents)).toBe(true);
    expect(body.workProducts).toBeTruthy();
    expect(Array.isArray(body.workProducts)).toBe(true);
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });

  async function ensureWorkProduct() {
    if (workProductId) return;

    if (!companyId) {
      const companyRes = await ctx.request.post("/api/companies", {
        data: { name: "Doc Co" },
      });
      expect(companyRes.status).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!issueId) {
      const issueRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
        data: { title: "Doc test issue" },
      });
      expect(issueRes.status).toBe(201);
      issueId = (await issueRes.json()).id;
    }

    const workProductRes = await ctx.request.post(`/api/issues/${issueId}/work-products`, {
      data: {
        title: "PR #42 - API schema changes",
        type: "pull_request",
        provider: "github",
        url: "https://github.com/org/repo/pull/42",
        externalId: "42",
        isPrimary: true,
        summary: "Schema changes for the new API endpoints",
      },
    });
    expect(workProductRes.status).toBe(201);
    workProductId = (await workProductRes.json()).id;
  }
});
