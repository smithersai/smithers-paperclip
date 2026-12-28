import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestApp, type TestContext } from "./helpers.js";

describe("Issue Lifecycle", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await setupTestApp();
  });

  afterAll(() => {
    ctx.cleanup();
  });

  let companyId: string;
  let agentId: string;
  let issuePrefix: string;
  let issueId1: string;
  let issueId2: string;
  let subIssueId: string;
  let commentId: string;

  it("setup: create company + agent", async () => {
    const companyRes = await ctx.request.post("/api/companies", {
      data: { name: "Issue Test Co" },
    });
    expect(companyRes.status).toBe(201);
    const companyBody = await companyRes.json();
    companyId = companyBody.id;
    issuePrefix = companyBody.issuePrefix;

    const agentRes = await ctx.request.post(
      `/api/companies/${companyId}/agents`,
      {
        data: { name: "Worker Agent", runtimeType: "claude_local" },
      }
    );
    expect(agentRes.status).toBe(201);
    agentId = (await agentRes.json()).id;
  });

  it("create an issue with title, description, priority", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Design the API schema",
        description: "We need a solid REST API",
        priority: "high",
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("Design the API schema");
    expect(body.description).toBe("We need a solid REST API");
    expect(body.priority).toBe("high");
    expect(body.status).toBe("backlog");
    issueId1 = body.id;
  });

  it("issue has auto-generated identifier (PREFIX-1)", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId1}`
    );
    const body = await res.json();
    expect(body.identifier).toBe(`${issuePrefix}-1`);
    expect(body.issueNumber).toBe(1);
  });

  it("create second issue - identifier increments", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { title: "Implement auth" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.identifier).toBe(`${issuePrefix}-2`);
    expect(body.issueNumber).toBe(2);
    issueId2 = body.id;
  });

  it("update issue status to todo", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      {
        data: { status: "todo" },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("todo");
  });

  it("add a comment to the issue", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId1}/comments`,
      {
        data: { body: "This is looking great!" },
      }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.body).toBe("This is looking great!");
    expect(body.issueId).toBe(issueId1);
    commentId = body.id;
  });

  it("comment appears in list", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId1}/comments`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((c: any) => c.id === commentId);
    expect(found).toBeTruthy();
    expect(found.body).toBe("This is looking great!");
  });

  it("add a sub-issue (parentId)", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Design API schema subtask",
        parentId: issueId1,
      },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.parentId).toBe(issueId1);
    subIssueId = body.id;
  });

  it("verify parent-child relationship", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${subIssueId}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.parentId).toBe(issueId1);
    // ancestors should include the parent
    expect(body.ancestors).toContain(issueId1);
  });

  it("list sub-issues by parent", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues?parent=${issueId1}`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    const found = body.find((i: any) => i.id === subIssueId);
    expect(found).toBeTruthy();
  });

  it("checkout issue (assign to agent)", async () => {
    await ensureCheckoutReadyIssue();

    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId1}/checkout`,
      {
        data: { agentKey: agentId },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("in_progress");
    expect(body.checkoutRunId).toBeTruthy();
  });

  it("verify issue status is in_progress after checkout", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId1}`
    );
    const body = await res.json();
    expect(body.status).toBe("in_progress");
    expect(body.startedAt).toBeTruthy();
  });

  it("checkout same issue again returns 409 conflict", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId1}/checkout`,
      {
        data: { agentKey: agentId },
      }
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("ALREADY_CHECKED_OUT");
  });

  it("release issue", async () => {
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId1}/release`
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    // release clears the checkout but leaves the status as in_progress
    expect(body.checkoutRunId).toBeNull();
    expect(body.executionRunId).toBeNull();
  });

  it("update issue status back to todo", async () => {
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      {
        data: { status: "todo" },
      }
    );
    expect(res.ok).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("todo");
  });

  it("rejects checkout when the expected statuses exclude backlog", async () => {
    // Issue2 is still in backlog
    const res = await ctx.request.post(
      `/api/companies/${companyId}/issues/${issueId2}/checkout`,
      {
        data: { agentKey: agentId, expectedStatuses: ["todo"] },
      }
    );
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("INVALID_STATE");
  });

  it("delete issue", async () => {
    const res = await ctx.request.delete(
      `/api/companies/${companyId}/issues/${issueId2}`
    );
    expect(res.status).toBe(204);
  });

  it("deleted issue returns 404", async () => {
    const res = await ctx.request.get(
      `/api/companies/${companyId}/issues/${issueId2}`
    );
    expect(res.status).toBe(404);
  });

  it("create issue without title returns 400", async () => {
    const res = await ctx.request.post(`/api/companies/${companyId}/issues`, {
      data: { description: "no title" },
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe("VALIDATION");
  });

  it("rejects an invalid status transition as unprocessable", async () => {
    // issueId1 is currently in "todo", trying to go directly to "done" is invalid
    const res = await ctx.request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      {
        data: { status: "done" },
      }
    );
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("UNPROCESSABLE");
    expect(body.error.message).toContain("Cannot transition from 'todo' to 'done'");
  });

  it("cleanup: delete company", async () => {
    const res = await ctx.request.delete(`/api/companies/${companyId}`);
    expect(res.ok).toBeTruthy();
  });

  async function ensureCheckoutReadyIssue() {
    if (!companyId) {
      const companyRes = await ctx.request.post("/api/companies", {
        data: { name: "Issue Test Co" },
      });
      expect(companyRes.status).toBe(201);
      const companyBody = await companyRes.json();
      companyId = companyBody.id;
      issuePrefix = companyBody.issuePrefix;
    }

    if (!agentId) {
      const agentRes = await ctx.request.post(`/api/companies/${companyId}/agents`, {
        data: { name: "Worker Agent", runtimeType: "claude_local" },
      });
      expect(agentRes.status).toBe(201);
      agentId = (await agentRes.json()).id;
    }

    if (!issueId1) {
      const issueRes = await ctx.request.post(`/api/companies/${companyId}/issues`, {
        data: {
          title: "Design the API schema",
          description: "We need a solid REST API",
          priority: "high",
        },
      });
      expect(issueRes.status).toBe(201);
      issueId1 = (await issueRes.json()).id;
    }

    const issueRes = await ctx.request.get(`/api/companies/${companyId}/issues/${issueId1}`);
    expect(issueRes.ok).toBeTruthy();
    const issue = await issueRes.json();
    if (issue.status === "backlog") {
      const updateRes = await ctx.request.patch(
        `/api/companies/${companyId}/issues/${issueId1}`,
        { data: { status: "todo" } }
      );
      expect(updateRes.ok).toBeTruthy();
    }
  }
});
