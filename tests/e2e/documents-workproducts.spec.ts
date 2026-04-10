import { test, expect } from "@playwright/test";

test.describe.serial("Documents and Work Products", () => {
  let companyId: string;
  let issueId: string;
  let docId: string;
  let firstRevisionId: string;
  let workProductId: string;

  test("setup: create company + issue", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Doc Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const issueRes = await request.post(
      `/api/companies/${companyId}/issues`,
      {
        data: { title: "Doc test issue" },
      }
    );
    expect(issueRes.status()).toBe(201);
    issueId = (await issueRes.json()).id;
  });

  test("create a document with key 'plan'", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents`,
      {
        data: {
          key: "plan",
          body: "# Version 1\n\nThis is the original plan.",
        },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("plan");
    expect(body.body).toBe("# Version 1\n\nThis is the original plan.");
    docId = body.id;
  });

  test("get document by key", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.key).toBe("plan");
    expect(body.body).toBe("# Version 1\n\nThis is the original plan.");
  });

  test("update the document (creates revision)", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents`,
      {
        data: {
          key: "plan",
          body: "# Version 2\n\nUpdated plan with more detail.",
          changeSummary: "Added more detail",
        },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe(
      "# Version 2\n\nUpdated plan with more detail."
    );
    // The doc id stays the same on upsert
    expect(body.id).toBe(docId);
  });

  test("get revisions - should have at least 1 (the old version)", async ({
    request,
  }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`
    );
    expect(res.ok()).toBeTruthy();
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

  test("restore to first revision", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/restore/${firstRevisionId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe("# Version 1\n\nThis is the original plan.");
  });

  test("verify document body matches first version", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe("# Version 1\n\nThis is the original plan.");
  });

  test("revisions now have 2 entries (snapshot of v1 + snapshot of v2 before restore)", async ({
    request,
  }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(2);
  });

  test("list documents for issue", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}/documents`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBe(1);
    expect(body[0].key).toBe("plan");
  });

  test("create a work product", async ({ request }) => {
    const res = await request.post(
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
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("PR #42 - API schema changes");
    expect(body.type).toBe("pull_request");
    expect(body.provider).toBe("github");
    expect(body.url).toBe("https://github.com/org/repo/pull/42");
    expect(body.externalId).toBe("42");
    expect(body.status).toBe("active");
    workProductId = body.id;
  });

  test("list work products for issue", async ({ request }) => {
    const res = await request.get(
      `/api/issues/${issueId}/work-products`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((wp: any) => wp.id === workProductId);
    expect(found).toBeTruthy();
    expect(found.title).toBe("PR #42 - API schema changes");
  });

  test("update work product", async ({ request }) => {
    const res = await request.patch(
      `/api/work-products/${workProductId}`,
      {
        data: {
          title: "PR #42 - API schema (merged)",
          status: "merged",
          reviewState: "approved",
        },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.title).toBe("PR #42 - API schema (merged)");
    expect(body.status).toBe("merged");
    expect(body.reviewState).toBe("approved");
  });

  test("delete work product", async ({ request }) => {
    await ensureWorkProduct(request);

    const res = await request.delete(
      `/api/work-products/${workProductId}`
    );
    expect(res.status()).toBe(204);
  });

  test("deleted work product returns 404", async ({ request }) => {
    const res = await request.patch(
      `/api/work-products/${workProductId}`,
      {
        data: { title: "should fail" },
      }
    );
    expect(res.status()).toBe(404);
  });

  test("create document without key returns 400", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents`,
      {
        data: { body: "no key" },
      }
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("create work product without required fields returns 400", async ({
    request,
  }) => {
    const res = await request.post(
      `/api/issues/${issueId}/work-products`,
      {
        data: { title: "Missing type and provider" },
      }
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("issue detail includes documents and work products arrays", async ({
    request,
  }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.documents).toBeTruthy();
    expect(Array.isArray(body.documents)).toBe(true);
    expect(body.workProducts).toBeTruthy();
    expect(Array.isArray(body.workProducts)).toBe(true);
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });

  async function ensureWorkProduct(request: any) {
    if (workProductId) return;

    if (!companyId) {
      const companyRes = await request.post("/api/companies", {
        data: { name: "Doc Co" },
      });
      expect(companyRes.status()).toBe(201);
      companyId = (await companyRes.json()).id;
    }

    if (!issueId) {
      const issueRes = await request.post(`/api/companies/${companyId}/issues`, {
        data: { title: "Doc test issue" },
      });
      expect(issueRes.status()).toBe(201);
      issueId = (await issueRes.json()).id;
    }

    const workProductRes = await request.post(`/api/issues/${issueId}/work-products`, {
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
    expect(workProductRes.status()).toBe(201);
    workProductId = (await workProductRes.json()).id;
  }
});
