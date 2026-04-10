import { test, expect } from "@playwright/test";

/**
 * Full end-to-end flow exercising the entire Paperclip-Smithers product.
 *
 * This is the MOST IMPORTANT test file. It walks through the complete
 * lifecycle of a company: from bootstrapping to agents, issues, projects,
 * goals, documents, work products, routines, budgets, approvals,
 * dashboard, and activity.
 */
test.describe.serial("Full End-to-End Flow", () => {
  // Shared state
  let companyId: string;
  let issuePrefix: string;
  let goalId: string;
  let projectId: string;
  let ceoId: string;
  let engineerId: string;
  let issueId1: string; // "Design API schema"
  let issueId2: string; // created by routine run (manual)
  let commentId: string;
  let docId: string;
  let workProductId: string;
  let routineId: string;
  let routineRunId: string;
  let budgetPolicyId: string;
  let approvalId: string;
  let labelId: string;

  // ──────────────────────────────────────────────────────────────────
  // Step 1: Health check
  // ──────────────────────────────────────────────────────────────────

  test("1. health check returns ok", async ({ request }) => {
    const res = await request.get("/api/health");
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.deploymentMode).toBe("local_trusted");
    expect(body.timestamp).toBeGreaterThan(0);
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 2: Create company "Acme AI Corp"
  // ──────────────────────────────────────────────────────────────────

  test('2. create company "Acme AI Corp"', async ({ request }) => {
    const res = await request.post("/api/companies", {
      data: {
        name: "Acme AI Corp",
        description: "Full-flow E2E test company",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Acme AI Corp");
    expect(body.status).toBe("active");
    expect(body.issuePrefix).toMatch(/^[A-Z]{3}$/);
    companyId = body.id;
    issuePrefix = body.issuePrefix;
  });

  test("2b. health now shows ready", async ({ request }) => {
    const res = await request.get("/api/health");
    const body = await res.json();
    expect(body.bootstrapStatus).toBe("ready");
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 3: Create company-level goal "Ship MVP by Q3"
  // ──────────────────────────────────────────────────────────────────

  test('3. create goal "Ship MVP by Q3"', async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/goals`, {
      data: {
        title: "Ship MVP by Q3",
        description: "Deliver core platform before end of Q3",
        level: "company",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("Ship MVP by Q3");
    expect(body.level).toBe("company");
    expect(body.status).toBe("planned");
    goalId = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 4: Create project "Platform" linked to goal
  // ──────────────────────────────────────────────────────────────────

  test('4. create project "Platform"', async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/projects`, {
      data: {
        name: "Platform",
        description: "Core platform backend and API",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Platform");
    expect(body.urlKey).toMatch(/^platform/);
    projectId = body.id;
  });

  test("4b. add workspace to project", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/projects/${projectId}/workspaces`,
      {
        data: {
          sourceType: "local_path",
          localCwd: "/home/dev/platform",
          isPrimary: true,
        },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.sourceType).toBe("local_path");
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 5: Create CEO agent (claude_local)
  // ──────────────────────────────────────────────────────────────────

  test("5. create CEO agent (claude_local)", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Alice CEO",
        role: "executive",
        title: "Chief Executive Officer",
        runtimeType: "claude_local",
        capabilities: ["planning", "review"],
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Alice CEO");
    expect(body.runtimeType).toBe("claude_local");
    expect(body.status).toBe("active");
    expect(body.capabilities).toEqual(["planning", "review"]);
    ceoId = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 6: Create engineer agent reporting to CEO (codex_local)
  // ──────────────────────────────────────────────────────────────────

  test("6. create engineer agent reporting to CEO (codex_local)", async ({
    request,
  }) => {
    const res = await request.post(`/api/companies/${companyId}/agents`, {
      data: {
        name: "Bob Engineer",
        role: "engineer",
        title: "Senior Platform Engineer",
        runtimeType: "codex_local",
        reportsTo: ceoId,
        capabilities: ["coding", "debugging"],
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Bob Engineer");
    expect(body.reportsTo).toBe(ceoId);
    expect(body.runtimeType).toBe("codex_local");
    engineerId = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 7: Create issue "Design API schema" in project, assigned to engineer
  // ──────────────────────────────────────────────────────────────────

  test('7. create issue "Design API schema" in project', async ({
    request,
  }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Design API schema",
        description: "Define the REST API endpoints and data models",
        projectId: projectId,
        goalId: goalId,
        agentAssigneeId: engineerId,
        priority: "high",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("Design API schema");
    expect(body.identifier).toBe(`${issuePrefix}-1`);
    expect(body.projectId).toBe(projectId);
    expect(body.goalId).toBe(goalId);
    expect(body.agentAssigneeId).toBe(engineerId);
    expect(body.priority).toBe("high");
    expect(body.status).toBe("backlog");
    issueId1 = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 8: Add comment on issue
  // ──────────────────────────────────────────────────────────────────

  test("8. add comment on issue", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/comments`,
      {
        data: {
          body: "Let's start with the user and agent schemas. @bob-engineer please take a look.",
        },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.body).toContain("Let's start with the user");
    expect(body.issueId).toBe(issueId1);
    commentId = body.id;
  });

  test("8b. verify comment in issue detail", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId1}`
    );
    const body = await res.json();
    expect(body.comments.length).toBeGreaterThanOrEqual(1);
    const found = body.comments.find((c: any) => c.id === commentId);
    expect(found).toBeTruthy();
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 9: Checkout issue (agent takes ownership)
  // ──────────────────────────────────────────────────────────────────

  test("9a. transition issue to todo first", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      { data: { status: "todo" } }
    );
    expect(res.ok()).toBeTruthy();
  });

  test("9b. checkout issue", async ({ request }) => {
    await ensureCheckoutIssue(request);

    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/checkout`,
      {
        data: { agentKey: engineerId },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("in_progress");
    expect(body.checkoutRunId).toBeTruthy();
    expect(body.startedAt).toBeTruthy();
  });

  test("9c. checkout again is rejected with 409", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/checkout`,
      {
        data: { agentKey: ceoId },
      }
    );
    expect(res.status()).toBe(409);
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 10: Create document "plan" on the issue
  // ──────────────────────────────────────────────────────────────────

  test('10. create document "plan" on the issue', async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/documents`,
      {
        data: {
          key: "plan",
          body: "# API Design Plan\n\n- Users CRUD\n- Agents CRUD\n- Issues CRUD",
        },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("plan");
    expect(body.body).toContain("# API Design Plan");
    docId = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 11: Create work product (PR link)
  // ──────────────────────────────────────────────────────────────────

  test("11. create work product (PR link)", async ({ request }) => {
    const res = await request.post(
      `/api/issues/${issueId1}/work-products`,
      {
        data: {
          title: "PR #1 - API schema implementation",
          type: "pull_request",
          provider: "github",
          url: "https://github.com/acme/platform/pull/1",
          externalId: "1",
          isPrimary: true,
        },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("PR #1 - API schema implementation");
    expect(body.type).toBe("pull_request");
    workProductId = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 12: Release issue, mark as done
  // ──────────────────────────────────────────────────────────────────

  test("12a. release issue", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/issues/${issueId1}/release`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.checkoutRunId).toBeNull();
  });

  test("12b. transition to in_review", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      { data: { status: "in_review" } }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("in_review");
  });

  test("12c. mark issue as done", async ({ request }) => {
    const res = await request.patch(
      `/api/companies/${companyId}/issues/${issueId1}`,
      { data: { status: "done" } }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("done");
    expect(body.completedAt).toBeTruthy();
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 13: Create routine "Daily standup" with schedule
  // ──────────────────────────────────────────────────────────────────

  test('13. create routine "Daily standup" with schedule trigger', async ({
    request,
  }) => {
    const routineRes = await request.post(
      `/api/companies/${companyId}/routines`,
      {
        data: {
          title: "Daily Standup",
          description: "Generate standup issue every morning",
          assigneeId: ceoId,
          priority: "low",
        },
      }
    );
    expect(routineRes.status()).toBe(201);
    routineId = (await routineRes.json()).id;

    // Add schedule trigger
    const triggerRes = await request.post(
      `/api/companies/${companyId}/routines/${routineId}/triggers`,
      {
        data: {
          type: "schedule",
          cronExpression: "0 9 * * 1-5",
          timezone: "UTC",
        },
      }
    );
    expect(triggerRes.status()).toBe(201);
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 14: Manual run of routine
  // ──────────────────────────────────────────────────────────────────

  test("14a. manual run of routine", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/routines/${routineId}/run`,
      {
        data: { payload: { date: "2026-04-10" } },
      }
    );
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.status).toBe("pending");
    expect(body.source).toBe("manual");
    routineRunId = body.id;
  });

  test("14b. create a standup issue (simulating routine output)", async ({
    request,
  }) => {
    const res = await request.post(`/api/companies/${companyId}/issues`, {
      data: {
        title: "Standup 2026-04-10",
        description: "Daily standup issue created by routine",
        priority: "low",
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.identifier).toMatch(new RegExp(`^${issuePrefix}-\\d+$`));
    issueId2 = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 15: Create budget policy (hard stop at $50)
  // ──────────────────────────────────────────────────────────────────

  test("15. create budget policy (hard stop at 5000 cents = $50)", async ({
    request,
  }) => {
    const res = await request.post(`/api/companies/${companyId}/budgets`, {
      data: {
        scope: "company",
        amount: 5000,
        metric: "billed_cents",
        window: "calendar_month_utc",
        warningPct: 80,
        hardStop: true,
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.scope).toBe("company");
    expect(body.amount).toBe(5000);
    expect(body.hardStop).toBe(1);
    budgetPolicyId = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 16: Create approval (hire new designer)
  // ──────────────────────────────────────────────────────────────────

  test("16. create approval (hire new designer)", async ({ request }) => {
    const res = await request.post(`/api/companies/${companyId}/approvals`, {
      data: {
        type: "hire_agent",
        title: "Hire Designer Agent",
        description: "We need a designer for the UI/UX work",
        payload: {
          agentName: "Carol Designer",
          role: "designer",
          budget: 200,
        },
      },
    });
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.status).toBe("pending");
    expect(body.type).toBe("hire_agent");
    approvalId = body.id;
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 17: Approve the hire
  // ──────────────────────────────────────────────────────────────────

  test("17. approve the hire", async ({ request }) => {
    const res = await request.post(
      `/api/companies/${companyId}/approvals/${approvalId}/approve`,
      {
        data: { note: "Approved. Welcome aboard!" },
      }
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(body.decisionNote).toBe("Approved. Welcome aboard!");
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 18: Create a label and assign it
  // ──────────────────────────────────────────────────────────────────

  test("18a. create label and assign to issue", async ({ request }) => {
    const labelRes = await request.post(
      `/api/companies/${companyId}/labels`,
      {
        data: { name: "priority", color: "#FF0000" },
      }
    );
    expect(labelRes.status()).toBe(201);
    labelId = (await labelRes.json()).id;

    const assignRes = await request.post(
      `/api/companies/${companyId}/issues/${issueId2}/labels`,
      {
        data: { labelId },
      }
    );
    expect(assignRes.status()).toBe(201);
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 19: Dashboard shows correct data
  // ──────────────────────────────────────────────────────────────────

  test("19. dashboard shows all data", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/dashboard`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();

    // 2 agents (CEO + engineer)
    expect(body.agents.total).toBe(2);
    expect(body.agents.active).toBe(2);

    // 3 issues total: 1 done + routine-created issue + manual standup issue
    expect(body.issues.total).toBe(3);
    expect(body.issues.done).toBe(1);

    // 1 project
    expect(body.projectCount).toBe(1);

    // 0 pending approvals (we approved the only one)
    expect(body.pendingApprovals).toBe(0);

    // Recent activity should have items
    expect(body.recentActivity.length).toBeGreaterThan(0);
  });

  // ──────────────────────────────────────────────────────────────────
  // Step 20: Activity log shows all events
  // ──────────────────────────────────────────────────────────────────

  test("20a. activity log has multiple events", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/activity`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const events = Array.isArray(body) ? body : body.data ?? body.events ?? [];
    // At minimum: 2 issue creations, 2 issue updates, 1 comment, 1 approval creation
    expect(events.length).toBeGreaterThanOrEqual(5);
  });

  test("20b. activity is ordered most recent first", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/activity`);
    const body = await res.json();
    for (let i = 0; i < body.length - 1; i++) {
      const cur = new Date(body[i].createdAt).getTime();
      const next = new Date(body[i + 1].createdAt).getTime();
      expect(cur).toBeGreaterThanOrEqual(next);
    }
  });

  test("20c. activity includes issue events", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/activity?entityType=issue`
    );
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(2);
    body.forEach((e: any) => expect(e.entityType).toBe("issue"));
  });

  test("20d. activity includes approval events", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/activity?entityType=approval`
    );
    const body = await res.json();
    expect(body.length).toBeGreaterThanOrEqual(1);
    body.forEach((e: any) => expect(e.entityType).toBe("approval"));
  });

  // ──────────────────────────────────────────────────────────────────
  // Verify data consistency
  // ──────────────────────────────────────────────────────────────────

  test("verify: company stats are consistent", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/stats`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.agentCount).toBe(2);
    expect(body.activeAgents).toBe(2);
    expect(body.issueCount).toBe(3);
    expect(body.projectCount).toBe(1);
    expect(body.goalCount).toBe(1);
    expect(body.pendingApprovals).toBe(0);
  });

  test("verify: agents list is correct", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/agents`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.length).toBe(2);
    const names = body.map((a: any) => a.name);
    expect(names).toContain("Alice CEO");
    expect(names).toContain("Bob Engineer");
  });

  test("verify: project has workspace", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/projects/${projectId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.workspaces.length).toBe(1);
  });

  test("verify: issue 1 is done with comment, doc, and work product", async ({
    request,
  }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId1}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("done");
    expect(body.completedAt).toBeTruthy();
    expect(body.comments.length).toBeGreaterThanOrEqual(1);
    expect(body.documents.length).toBeGreaterThanOrEqual(1);
    expect(body.workProducts.length).toBeGreaterThanOrEqual(1);
  });

  test("verify: issue 2 has label assigned", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/issues/${issueId2}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.labels.length).toBe(1);
    expect(body.labels[0].name).toBe("priority");
  });

  test("verify: routine has trigger and run", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/routines/${routineId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.triggers.length).toBe(1);
    expect(body.recentRuns.length).toBe(1);
    expect(body.lastTriggeredAt).toBeTruthy();
  });

  test("verify: budget policy exists", async ({ request }) => {
    const res = await request.get(`/api/companies/${companyId}/budgets`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    const found = body.find((p: any) => p.id === budgetPolicyId);
    expect(found).toBeTruthy();
    expect(found.amount).toBe(5000);
  });

  test("verify: approval is approved", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/approvals/${approvalId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe("approved");
  });

  test("verify: goal exists", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/goals/${goalId}`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.title).toBe("Ship MVP by Q3");
  });

  test("verify: sidebar badges are accurate", async ({ request }) => {
    const res = await request.get(
      `/api/companies/${companyId}/sidebar-badges`
    );
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(typeof body.inbox).toBe("number");
    expect(body.approvals).toBe(0);
  });

  test("verify: cost summary is zero (no cost events recorded)", async ({
    request,
  }) => {
    const res = await request.get(`/api/companies/${companyId}/costs`);
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.totalCostCents).toBe(0);
    expect(body.eventCount).toBe(0);
  });

  // ──────────────────────────────────────────────────────────────────
  // Cleanup
  // ──────────────────────────────────────────────────────────────────

  test("cleanup: delete company cascades all data", async ({ request }) => {
    const res = await request.delete(`/api/companies/${companyId}`);
    expect(res.status()).toBe(204);

    // Verify company is gone
    const check = await request.get(`/api/companies/${companyId}`);
    expect(check.status()).toBe(404);
  });

  async function ensureCheckoutIssue(request: any) {
    if (!companyId) {
      const companyRes = await request.post("/api/companies", {
        data: {
          name: "Acme AI Corp",
          description: "Full-flow E2E test company",
        },
      });
      expect(companyRes.status()).toBe(201);
      const company = await companyRes.json();
      companyId = company.id;
      issuePrefix = company.issuePrefix;
    }

    if (!engineerId) {
      const agentRes = await request.post(`/api/companies/${companyId}/agents`, {
        data: {
          name: "Bob Engineer",
          role: "engineer",
          title: "Senior Platform Engineer",
          runtimeType: "codex_local",
          capabilities: ["coding", "debugging"],
        },
      });
      expect(agentRes.status()).toBe(201);
      engineerId = (await agentRes.json()).id;
    }

    if (!issueId1) {
      const issueRes = await request.post(`/api/companies/${companyId}/issues`, {
        data: {
          title: "Design API schema",
          description: "Define the REST API endpoints and data models",
          agentAssigneeId: engineerId,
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
      const todoRes = await request.patch(
        `/api/companies/${companyId}/issues/${issueId1}`,
        { data: { status: "todo" } }
      );
      expect(todoRes.ok()).toBeTruthy();
    }
  }
});
