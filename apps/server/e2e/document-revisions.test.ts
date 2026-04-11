import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Document Revisions", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let issueId: string;
  let documentId: string;
  let revisionOneId: string;
  let revisionTwoId: string;
  let revisionThreeId: string;

  const versionOne = "# Plan v1\n\nStart with the smallest useful design.";
  const versionTwo = "# Plan v2\n\nAdd API boundaries and rollout notes.";
  const versionThree = "# Plan v3\n\nAdd risk tracking and release criteria.";
  const versionFour = "# Plan v4\n\nInclude owner sign-off.";
  const versionFive = "# Plan v5\n\nOptimistic locking compatibility update.";

  it("setup: create company and issue", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Document Revisions Co" },
    });
    expect(companyRes.status).toBe(201);
    companyId = (await companyRes.json()).id;

    const issueRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Write a durable plan" },
    });
    expect(issueRes.status).toBe(201);
    issueId = (await issueRes.json()).id;
  });

  it("create document revision zero", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: { key: "plan", body: versionOne },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("plan");
    expect(body.body).toBe(versionOne);
    documentId = body.id;
  });

  it("get document by key returns version one", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(documentId);
    expect(body.body).toBe(versionOne);
  });

  it("new document has no saved revisions yet", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    expect(res.ok).toBeTruthy();
    expect(await res.json()).toEqual([]);
  });

  it("update document to version two", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: {
        key: "plan",
        body: versionTwo,
        changeSummary: "Added boundaries",
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(documentId);
    expect(body.body).toBe(versionTwo);
  });

  it("first revision snapshots version one", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    expect(res.ok).toBeTruthy();
    const revisions = await res.json();
    expect(revisions).toHaveLength(1);
    expect(revisions[0].body).toBe(versionOne);
    expect(revisions[0].changeSummary).toBe("Added boundaries");
    revisionOneId = revisions[0].id;
  });

  it("update document to version three", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: {
        key: "plan",
        body: versionThree,
        changeSummary: "Added risk tracking",
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe(versionThree);
  });

  it("two revisions exist after second update", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    const revisions = await res.json();
    expect(revisions).toHaveLength(2);
    expect(revisions.map((revision: any) => revision.body)).toContain(versionOne);
    expect(revisions.map((revision: any) => revision.body)).toContain(versionTwo);
    revisionTwoId = revisions.find((revision: any) => revision.body === versionTwo).id;
  });

  it("document body is version three before third update", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan`);
    const body = await res.json();
    expect(body.body).toBe(versionThree);
  });

  it("update document to version four", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: {
        key: "plan",
        body: versionFour,
        changeSummary: "Added owner sign-off",
      },
    });
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe(versionFour);
  });

  it("three revisions exist after three updates", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    const revisions = await res.json();
    expect(revisions).toHaveLength(3);
    expect(revisions.map((revision: any) => revision.body)).toEqual(
      expect.arrayContaining([versionThree, versionTwo, versionOne])
    );
    revisionThreeId = revisions.find((revision: any) => revision.body === versionThree).id;
  });

  it("revision summaries are retained", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    const revisions = await res.json();
    expect(revisions.find((revision: any) => revision.id === revisionThreeId).changeSummary).toBe(
      "Added owner sign-off"
    );
    expect(revisions.find((revision: any) => revision.id === revisionTwoId).changeSummary).toBe(
      "Added risk tracking"
    );
  });

  it("list documents for issue includes plan", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].id).toBe(documentId);
    expect(body[0].key).toBe("plan");
  });

  it("issue detail includes document array", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.documents)).toBe(true);
    expect(body.documents.find((doc: any) => doc.id === documentId).body).toBe(versionFour);
  });

  it("restore to revision one", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/restore/${revisionOneId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe(versionOne);
  });

  it("document body matches revision one after restore", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan`);
    const body = await res.json();
    expect(body.body).toBe(versionOne);
  });

  it("restore creates a revision for the pre-restore body", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    const revisions = await res.json();
    expect(revisions).toHaveLength(4);
    const restoreRevision = revisions.find((revision: any) => revision.changeSummary?.includes("Restored to revision"));
    expect(restoreRevision.body).toBe(versionFour);
  });

  it("restoring missing revision returns 404", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/restore/00000000-0000-0000-0000-000000000000`
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("listing revisions for missing document returns 404", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/missing/revisions`);
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("optimistic locking field is handled when supplied", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: {
        key: "plan",
        body: versionFive,
        changeSummary: "Supplied base revision",
        baseRevisionId: revisionOneId,
      },
    });
    expect([200, 409]).toContain(res.status);
    if (res.status === 409) {
      const body = await res.json();
      expect(body.error.code).toBeTruthy();
    } else {
      const body = await res.json();
      expect(body.body).toBe(versionFive);
    }
  });

  it("document remains readable after optimistic-locking attempt", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan`);
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect([versionOne, versionFive]).toContain(body.body);
  });

  it("creating a second document key works independently", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: { key: "notes", body: "# Notes\n\nIndependent document." },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("notes");
    expect(body.id).not.toBe(documentId);
  });

  it("issue document list includes both keys", async () => {
    const res = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId}/documents`);
    const body = await res.json();
    expect(body.map((doc: any) => doc.key).sort()).toEqual(["notes", "plan"]);
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });
});
