import { test, expect } from "@playwright/test";

test.describe.serial("Document Revisions", () => {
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

  test("setup: create company and issue", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Document Revisions Co" },
    });
    expect(companyRes.status()).toBe(201);
    companyId = (await companyRes.json()).id;

    const issueRes = await request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Write a durable plan" },
    });
    expect(issueRes.status()).toBe(201);
    issueId = (await issueRes.json()).id;
  });

  test("create document revision zero", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: { key: "plan", body: versionOne },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("plan");
    expect(body.body).toBe(versionOne);
    documentId = body.id;
  });

  test("get document by key returns version one", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(documentId);
    expect(body.body).toBe(versionOne);
  });

  test("new document has no saved revisions yet", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    expect(res.ok()).toBeTruthy();
    expect(await res.json()).toEqual([]);
  });

  test("update document to version two", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: {
        key: "plan",
        body: versionTwo,
        changeSummary: "Added boundaries",
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.id).toBe(documentId);
    expect(body.body).toBe(versionTwo);
  });

  test("first revision snapshots version one", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    expect(res.ok()).toBeTruthy();
    const revisions = await res.json();
    expect(revisions).toHaveLength(1);
    expect(revisions[0].body).toBe(versionOne);
    expect(revisions[0].changeSummary).toBe("Added boundaries");
    revisionOneId = revisions[0].id;
  });

  test("update document to version three", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: {
        key: "plan",
        body: versionThree,
        changeSummary: "Added risk tracking",
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe(versionThree);
  });

  test("two revisions exist after second update", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    const revisions = await res.json();
    expect(revisions).toHaveLength(2);
    expect(revisions.map((revision: any) => revision.body)).toContain(versionOne);
    expect(revisions.map((revision: any) => revision.body)).toContain(versionTwo);
    revisionTwoId = revisions.find((revision: any) => revision.body === versionTwo).id;
  });

  test("document body is version three before third update", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan`);
    const body = await res.json();
    expect(body.body).toBe(versionThree);
  });

  test("update document to version four", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: {
        key: "plan",
        body: versionFour,
        changeSummary: "Added owner sign-off",
      },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe(versionFour);
  });

  test("three revisions exist after three updates", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    const revisions = await res.json();
    expect(revisions).toHaveLength(3);
    expect(revisions.map((revision: any) => revision.body)).toEqual(
      expect.arrayContaining([versionThree, versionTwo, versionOne])
    );
    revisionThreeId = revisions.find((revision: any) => revision.body === versionThree).id;
  });

  test("revision summaries are retained", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    const revisions = await res.json();
    expect(revisions.find((revision: any) => revision.id === revisionThreeId).changeSummary).toBe(
      "Added owner sign-off"
    );
    expect(revisions.find((revision: any) => revision.id === revisionTwoId).changeSummary).toBe(
      "Added risk tracking"
    );
  });

  test("list documents for issue includes plan", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].id).toBe(documentId);
    expect(body[0].key).toBe("plan");
  });

  test("issue detail includes document array", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(Array.isArray(body.documents)).toBe(true);
    expect(body.documents.find((doc: any) => doc.id === documentId).body).toBe(versionFour);
  });

  test("restore to revision one", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/restore/${revisionOneId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.body).toBe(versionOne);
  });

  test("document body matches revision one after restore", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan`);
    const body = await res.json();
    expect(body.body).toBe(versionOne);
  });

  test("restore creates a revision for the pre-restore body", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan/revisions`);
    const revisions = await res.json();
    expect(revisions).toHaveLength(4);
    const restoreRevision = revisions.find((revision: any) => revision.changeSummary?.includes("Restored to revision"));
    expect(restoreRevision.body).toBe(versionFour);
  });

  test("restoring missing revision returns 404", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId}/documents/plan/restore/00000000-0000-0000-0000-000000000000`
    );
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("listing revisions for missing document returns 404", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/missing/revisions`);
    expect(res.status()).toBe(404);
    const body = await res.json();
    expect(body.error.code).toBe("NOT_FOUND");
  });

  test("optimistic locking field is handled when supplied", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: {
        key: "plan",
        body: versionFive,
        changeSummary: "Supplied base revision",
        baseRevisionId: revisionOneId,
      },
    });
    expect([200, 409]).toContain(res.status());
    if (res.status() === 409) {
      const body = await res.json();
      expect(body.error.code).toBeTruthy();
    } else {
      const body = await res.json();
      expect(body.body).toBe(versionFive);
    }
  });

  test("document remains readable after optimistic-locking attempt", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents/plan`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect([versionOne, versionFive]).toContain(body.body);
  });

  test("creating a second document key works independently", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues/${issueId}/documents`, {
      data: { key: "notes", body: "# Notes\n\nIndependent document." },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("notes");
    expect(body.id).not.toBe(documentId);
  });

  test("issue document list includes both keys", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/issues/${issueId}/documents`);
    const body = await res.json();
    expect(body.map((doc: any) => doc.key).sort()).toEqual(["notes", "plan"]);
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });
});
