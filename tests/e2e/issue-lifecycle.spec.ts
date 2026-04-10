import { test, expect } from "@playwright/test";

test.describe.serial("Issue Lifecycle", () => {
  let companyId: string;
  let agentId: string;
  let issuePrefix: string;
  let issueId1: string;
  let issueId2: string;
  let subIssueId: string;
  let commentId: string;

  test("setup: create company + agent", async ({ request }) => {
    const companyRes = await request.post("/api/companies", {
      data: { name: "Issue Test Co" },
    });
    expect(companyRes.status()).toBe(201);
    const companyBody = await companyRes.json();
    companyId = companyBody.id;
    issuePrefix = companyBody.issuePrefix;

    const agentRes = await request.post(
      `/api/companies/${companyId}/agents`,
      {
        data: { name: "Worker Agent", runtimeType: "claude_local" },
      }
    );
    expect(agentRes.status()).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  test("create an issue with title, description, priority", async ({
    request,
  }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Design the API schema",
        description: "We need a solid REST API",
        priority: "high",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("Design the API schema");
    expect(body.description).toBe("We need a solid REST API");
    expect(body.priority).toBe("high");
    expect(body.status).toBe("backlog");
    issueId1 = body.id;
  });

  test("issue has auto-generated identifier (PREFIX-1)", async ({
    request,
  }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId1}`
    );
    const body = await res.json();
    expect(body.identifier).toBe(`${issuePrefix}-1`);
    expect(body.issueNumber).toBe(1);
  });

  test("create second issue - identifier increments", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Implement auth" },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.identifier).toBe(`${issuePrefix}-2`);
    expect(body.issueNumber).toBe(2);
    issueId2 = body.id;
  });

  test("update issue status to todo", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      {
        data: { status: "todo" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("todo");
  });

  test("add a comment to the issue", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/comments`,
      {
        data: { body: "This is looking great!" },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.body).toBe("This is looking great!");
    expect(body.issueId).toBe(issueId1);
    commentId = body.id;
  });

  test("comment appears in list", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId1}/comments`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((c: any) => c.id === commentId);
    expect(found).toBeTruthy();
    expect(found.body).toBe("This is looking great!");
  });

  test("add a sub-issue (parentId)", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Design API schema subtask",
        parentId: issueId1,
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.parentId).toBe(issueId1);
    subIssueId = body.id;
  });

  test("verify parent-child relationship", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${subIssueId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.parentId).toBe(issueId1);
    // ancestors should include the parent
    expect(body.ancestors).toContain(issueId1);
  });

  test("list sub-issues by parent", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues?parent=${issueId1}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((i: any) => i.id === subIssueId);
    expect(found).toBeTruthy();
  });

  test("checkout issue (assign to agent)", async ({ request }) => {
    await ensureCheckoutReadyIssue(request);

    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/checkout`,
      {
        data: { agentKey: agentId },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("in_progress");
    expect(body.checkoutRunId).toBeTruthy();
  });

  test("verify issue status is in_progress after checkout", async ({
    request,
  }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId1}`
    );
    const body = await res.json();
    expect(body.status).toBe("in_progress");
    expect(body.startedAt).toBeTruthy();
  });

  test("checkout same issue again returns 409 conflict", async ({
    request,
  }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/checkout`,
      {
        data: { agentKey: agentId },
      }
    );
    expect(res.status()).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("ALREADY_CHECKED_OUT");
  });

  test("release issue", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/release`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    // release clears the checkout but leaves the status as in_progress
    expect(body.checkoutRunId).toBeNull();
    expect(body.executionRunId).toBeNull();
  });

  test("update issue status back to todo", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      {
        data: { status: "todo" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("todo");
  });

  test("cannot checkout issue in backlog status", async ({ request }) => {
    // Issue2 is still in backlog
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId2}/checkout`,
      {
        data: { agentKey: agentId },
      }
    );
    expect(res.status()).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  test("delete issue", async ({ request }) => {
    const res = await request.delete(
      `/api/companies/${companyId}/issues/${issueId2}`
    );
    expect(res.status()).toBe(204);
  });

  test("deleted issue returns 404", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId2}`
    );
    expect(res.status()).toBe(404);
  });

  test("create issue without title returns 400", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: { description: "no title" },
    });
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  test("invalid status transition returns 400", async ({ request }) => {
    // issueId1 is currently in "todo", trying to go directly to "done" is invalid
    const res = await request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      {
        data: { status: "done" },
      }
    );
    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_TRANSITION");
  });

  test("cleanup: delete company", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.ok()).toBeTruthy();
  });

  async function ensureCheckoutReadyIssue(request: any) {
    if (!companyId) {
      const companyRes = await request.post("/api/companies", {
        data: { name: "Issue Test Co" },
      });
      expect(companyRes.status()).toBe(201);
      const companyBody = await companyRes.json();
      companyId = companyBody.id;
      issuePrefix = companyBody.issuePrefix;
    }

    if (!agentId) {
      const agentRes = await request.post(`/api/companies/${companyId}/agents`, {
        data: { name: "Worker Agent", runtimeType: "claude_local" },
      });
      expect(agentRes.status()).toBe(201);
      agentId = (await agentRes.json()).id;
    }

    if (!issueId1) {
      const issueRes = await request.post(`/api/companies/${companyId}/issues`, {
        data: {
          title: "Design the API schema",
          description: "We need a solid REST API",
          priority: "high",
        },
      });
      expect(issueRes.status()).toBe(201);
      issueId1 = (await issueRes.json()).id;
    }

    const issueRes = await request.get(`/api/companies/${companyId}/issues/${issueId1}`);
    expect(issueRes.ok()).toBeTruthy();
    const issue = await issueRes.json();
    if (issue.status === "backlog") {
      const updateRes = await request.patch(
        `/api/companies/${companyId}/issues/${issueId1}`,
        { data: { status: "todo" } }
      );
      expect(updateRes.ok()).toBeTruthy();
    }
  }
});
