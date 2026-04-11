/**
 * DTO compatibility snapshot tests.
 *
 * Verifies that DTO serializers produce the camelCase shapes the
 * copied Paperclip UI expects, including field renames, JSON parsing,
 * timestamp normalization, defaults, and secret redaction.
 */

import { describe, expect, it } from "vitest";
import {
  companyToDto,
  agentToDto,
  projectToDto,
  goalToDto,
  issueToDto,
  commentToDto,
  runToDto,
  approvalToDto,
  runProjectionToDto,
  runSummaryToDto,
  approvalSummaryToDto,
  costSummaryToDto,
  activityFeedEntryToDto,
  dashboardSummaryToDto,
  settingsToDto,
  documentToDto,
  workProductToDto,
  routineToDto,
  routineTriggerToDto,
  budgetPolicyToDto,
  pluginToDto,
  secretToDto,
  feedbackVoteToDto,
  assetToDto,
  mapToDto,
} from "./dto.js";

// ---------------------------------------------------------------------------
// Helpers — simulate raw snake_case DB rows with epoch timestamps
// ---------------------------------------------------------------------------

const NOW_EPOCH = 1712793600; // 2024-04-11T00:00:00Z

function makeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "row-1",
    created_at: NOW_EPOCH,
    updated_at: NOW_EPOCH,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Company DTO
// ---------------------------------------------------------------------------

describe("companyToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      name: "Acme Corp",
      description: "Test company",
      status: "active",
      pause_reason: null,
      paused_at: null,
      issue_prefix: "ACM",
      issue_counter: 42,
      monthly_budget: 50000,
      current_month_spend: 12345,
      require_board_approval: 1,
      feedback_sharing: 0,
      consent_at: null,
      consent_by_user_id: null,
      terms_version: null,
      brand_color: "#3B82F6",
      logo_asset_id: "asset-logo-1",
    });

    expect(companyToDto(row)).toMatchInlineSnapshot(`
      {
        "brandColor": "#3B82F6",
        "budgetMonthlyCents": 50000,
        "consentAt": null,
        "consentByUserId": null,
        "createdAt": "2024-04-11T00:00:00.000Z",
        "currentMonthSpend": 12345,
        "description": "Test company",
        "feedbackDataSharingConsentAt": null,
        "feedbackDataSharingConsentByUserId": null,
        "feedbackDataSharingEnabled": false,
        "feedbackDataSharingTermsVersion": null,
        "feedbackSharing": 0,
        "id": "row-1",
        "issueCounter": 42,
        "issuePrefix": "ACM",
        "logoAssetId": "asset-logo-1",
        "logoUrl": "/api/assets/asset-logo-1/content",
        "monthlyBudget": 50000,
        "name": "Acme Corp",
        "pauseReason": null,
        "pausedAt": null,
        "requireBoardApproval": 1,
        "requireBoardApprovalForNewAgents": true,
        "spentMonthlyCents": 12345,
        "status": "active",
        "termsVersion": null,
        "updatedAt": "2024-04-11T00:00:00.000Z",
      }
    `);
  });

  it("generates null logoUrl when no logoAssetId", () => {
    const row = makeRow({
      issue_prefix: "TST",
      issue_counter: 0,
      logo_asset_id: null,
    });
    const dto = companyToDto(row);
    expect(dto.logoUrl).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Agent DTO
// ---------------------------------------------------------------------------

describe("agentToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      name: "Builder Bot",
      url_key: "builder-bot",
      role: "engineer",
      title: "Senior Engineer",
      icon: "wrench",
      status: "active",
      reports_to: null,
      capabilities: '["code","test"]',
      runtime_type: "claude_local",
      adapter_config: '{"model":"claude-3-opus"}',
      runtime_config: '{"timeout":300}',
      monthly_budget: 10000,
      current_month_spend: 2500,
      pause_reason: null,
      paused_at: null,
      permissions: '{"canCreateAgents":false}',
      last_heartbeat_at: NOW_EPOCH,
      metadata: '{"team":"backend"}',
      key_hash: "sha256:secret",
    });

    const dto = agentToDto(row);
    expect(dto).toMatchInlineSnapshot(`
      {
        "adapterConfig": {
          "model": "claude-3-opus",
        },
        "adapterType": "claude_local",
        "budgetMonthlyCents": 10000,
        "capabilities": [
          "code",
          "test",
        ],
        "companyId": "co-1",
        "createdAt": "2024-04-11T00:00:00.000Z",
        "currentMonthSpend": 2500,
        "icon": "wrench",
        "id": "row-1",
        "lastHeartbeatAt": "2024-04-11T00:00:00.000Z",
        "metadata": {
          "team": "backend",
        },
        "monthlyBudget": 10000,
        "name": "Builder Bot",
        "pauseReason": null,
        "pausedAt": null,
        "permissions": {
          "canCreateAgents": false,
        },
        "reportsTo": null,
        "role": "engineer",
        "runtimeConfig": {
          "timeout": 300,
        },
        "runtimeType": "claude_local",
        "spentMonthlyCents": 2500,
        "status": "active",
        "title": "Senior Engineer",
        "updatedAt": "2024-04-11T00:00:00.000Z",
        "urlKey": "builder-bot",
      }
    `);
  });

  it("redacts keyHash from agent DTOs", () => {
    const row = makeRow({
      company_id: "co-1",
      name: "X",
      url_key: "x",
      role: "engineer",
      status: "active",
      adapter_type: "process",
      key_hash: "sha256:must-not-appear",
    });
    const dto = agentToDto(row);
    expect(dto).not.toHaveProperty("keyHash");
  });
});

// ---------------------------------------------------------------------------
// Project DTO
// ---------------------------------------------------------------------------

describe("projectToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      url_key: "alpha",
      name: "Project Alpha",
      description: "Main project",
      status: "in_progress",
      lead_agent_id: "agent-1",
      target_date: "2024-06-01",
      color: "blue",
      env_bindings: '{"NODE_ENV":"production"}',
      pause_reason: null,
      paused_at: null,
      execution_workspace_policy: '{"mode":"isolated"}',
      codebase_summary: "React app",
      primary_workspace_id: "ws-1",
      archived_at: null,
    });

    expect(projectToDto(row)).toMatchInlineSnapshot(`
      {
        "archivedAt": null,
        "codebaseSummary": "React app",
        "color": "blue",
        "companyId": "co-1",
        "createdAt": "2024-04-11T00:00:00.000Z",
        "description": "Main project",
        "envBindings": {
          "NODE_ENV": "production",
        },
        "executionWorkspacePolicy": {
          "mode": "isolated",
        },
        "id": "row-1",
        "leadAgentId": "agent-1",
        "name": "Project Alpha",
        "pauseReason": null,
        "pausedAt": null,
        "primaryWorkspaceId": "ws-1",
        "status": "in_progress",
        "targetDate": "2024-06-01",
        "updatedAt": "2024-04-11T00:00:00.000Z",
        "urlKey": "alpha",
      }
    `);
  });
});

// ---------------------------------------------------------------------------
// Goal DTO
// ---------------------------------------------------------------------------

describe("goalToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      title: "Ship v2.0",
      description: "Launch version 2",
      level: "company",
      status: "active",
      parent_id: null,
      owner_agent_id: "agent-ceo",
    });

    expect(goalToDto(row)).toMatchInlineSnapshot(`
      {
        "companyId": "co-1",
        "createdAt": "2024-04-11T00:00:00.000Z",
        "description": "Launch version 2",
        "id": "row-1",
        "level": "company",
        "ownerAgentId": "agent-ceo",
        "parentId": null,
        "status": "active",
        "title": "Ship v2.0",
        "updatedAt": "2024-04-11T00:00:00.000Z",
      }
    `);
  });
});

// ---------------------------------------------------------------------------
// Issue DTO
// ---------------------------------------------------------------------------

describe("issueToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      project_id: "proj-1",
      project_workspace_id: null,
      goal_id: "goal-1",
      parent_id: null,
      ancestors: "[]",
      title: "Fix login bug",
      description: "Users cannot login",
      status: "in_progress",
      priority: "high",
      assignee_agent_id: "agent-1",
      assignee_user_id: null,
      checkout_run_id: null,
      execution_run_id: "run-1",
      execution_agent_key: "agent-key-secret",
      execution_locked_at: NOW_EPOCH,
      created_by_agent_id: null,
      created_by_user_id: "user-1",
      issue_number: 42,
      identifier: "ACM-42",
      origin_kind: "manual",
      origin_id: null,
      origin_run_id: null,
      request_depth: 0,
      billing_code: null,
      assignee_adapter_overrides: null,
      execution_policy: '{"mode":"normal"}',
      execution_state: null,
      execution_workspace_id: "ws-1",
      execution_workspace_preference: null,
      execution_workspace_settings: null,
      started_at: NOW_EPOCH,
      completed_at: null,
      cancelled_at: null,
      hidden_at: null,
    });

    const dto = issueToDto(row);
    expect(dto).toMatchInlineSnapshot(`
      {
        "ancestors": [],
        "assigneeAdapterOverrides": null,
        "assigneeAgentId": "agent-1",
        "assigneeUserId": null,
        "billingCode": null,
        "cancelledAt": null,
        "checkoutRunId": null,
        "companyId": "co-1",
        "completedAt": null,
        "createdAt": "2024-04-11T00:00:00.000Z",
        "createdByAgentId": null,
        "createdByUserId": "user-1",
        "description": "Users cannot login",
        "executionAgentNameKey": null,
        "executionLockedAt": 1712793600,
        "executionPolicy": {
          "mode": "normal",
        },
        "executionRunId": "run-1",
        "executionState": null,
        "executionWorkspaceId": "ws-1",
        "executionWorkspacePreference": null,
        "executionWorkspaceSettings": null,
        "goalId": "goal-1",
        "hiddenAt": null,
        "id": "row-1",
        "identifier": "ACM-42",
        "issueNumber": 42,
        "originId": null,
        "originKind": "manual",
        "originRunId": null,
        "parentId": null,
        "priority": "high",
        "projectId": "proj-1",
        "projectWorkspaceId": null,
        "requestDepth": 0,
        "startedAt": "2024-04-11T00:00:00.000Z",
        "status": "in_progress",
        "title": "Fix login bug",
        "updatedAt": "2024-04-11T00:00:00.000Z",
      }
    `);
  });

  it("redacts executionAgentKey", () => {
    const row = makeRow({
      company_id: "co-1",
      title: "test",
      status: "todo",
      priority: "low",
      issue_number: 1,
      identifier: "T-1",
      execution_agent_key: "secret-must-not-appear",
    });
    const dto = issueToDto(row);
    expect(dto).not.toHaveProperty("executionAgentKey");
  });
});

// ---------------------------------------------------------------------------
// Comment DTO
// ---------------------------------------------------------------------------

describe("commentToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      issue_id: "issue-1",
      author_agent_id: "agent-1",
      author_user_id: null,
      body: "Looks good!",
    });

    expect(commentToDto(row)).toMatchInlineSnapshot(`
      {
        "authorAgentId": "agent-1",
        "authorUserId": null,
        "body": "Looks good!",
        "companyId": "co-1",
        "createdAt": "2024-04-11T00:00:00.000Z",
        "id": "row-1",
        "issueId": "issue-1",
        "updatedAt": "2024-04-11T00:00:00.000Z",
      }
    `);
  });
});

// ---------------------------------------------------------------------------
// Run DTO
// ---------------------------------------------------------------------------

describe("runToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      agent_id: "agent-1",
      invocation_source: "assignment",
      trigger_detail: null,
      status: "succeeded",
      wakeup_request_id: null,
      exit_code: 0,
      signal: null,
      usage_json: '{"inputTokens":1000,"outputTokens":500}',
      result_json: '{"summary":"Fixed bug"}',
      session_id_before: null,
      session_id_after: null,
      log_store: null,
      log_ref: null,
      log_bytes: null,
      log_sha256: null,
      log_compressed: 0,
      stdout_excerpt: "Done.",
      stderr_excerpt: null,
      error: null,
      error_code: null,
      external_run_id: null,
      process_pid: 1234,
      process_started_at: NOW_EPOCH,
      retry_of_run_id: null,
      process_loss_retry_count: 0,
      context_snapshot: null,
      started_at: NOW_EPOCH,
      finished_at: NOW_EPOCH + 60,
    });

    const dto = runToDto(row);
    expect(dto.status).toBe("succeeded");
    expect(dto.usageJson).toEqual({ inputTokens: 1000, outputTokens: 500 });
    expect(dto.resultJson).toEqual({ summary: "Fixed bug" });
    expect(dto.createdAt).toBe("2024-04-11T00:00:00.000Z");
    expect(dto.startedAt).toBe("2024-04-11T00:00:00.000Z");
    expect(dto.finishedAt).toBe("2024-04-11T00:01:00.000Z");
  });
});

// ---------------------------------------------------------------------------
// Approval DTO
// ---------------------------------------------------------------------------

describe("approvalToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      type: "hire_agent",
      requested_by_agent_id: "agent-1",
      requested_by_user_id: null,
      status: "pending",
      payload: '{"agentName":"New Bot","secretApiKey":"sk-123"}',
      decision_note: null,
      decided_by_user_id: null,
      decided_at: null,
      linked_issue_id: null,
    });

    const dto = approvalToDto(row);
    expect(dto).toMatchInlineSnapshot(`
      {
        "companyId": "co-1",
        "createdAt": "2024-04-11T00:00:00.000Z",
        "decidedAt": null,
        "decidedByUserId": null,
        "decisionNote": null,
        "id": "row-1",
        "linkedIssueId": null,
        "payload": {
          "agentName": "New Bot",
          "secretApiKey": "[REDACTED]",
        },
        "requestedByAgentId": "agent-1",
        "requestedByUserId": null,
        "status": "pending",
        "type": "hire_agent",
        "updatedAt": "2024-04-11T00:00:00.000Z",
      }
    `);
  });

  it("redacts secret-like keys in approval payload", () => {
    const row = makeRow({
      company_id: "co-1",
      type: "budget_override_required",
      status: "pending",
      payload: '{"apiToken":"tok-abc","password":"hunter2","name":"test"}',
    });
    const dto = approvalToDto(row);
    const payload = dto.payload as Record<string, unknown>;
    expect(payload.apiToken).toBe("[REDACTED]");
    expect(payload.password).toBe("[REDACTED]");
    expect(payload.name).toBe("test");
  });
});

// ---------------------------------------------------------------------------
// Dashboard summary DTO
// ---------------------------------------------------------------------------

describe("dashboardSummaryToDto", () => {
  it("matches copied UI expectations (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      active_agents: 5,
      running_agents: 2,
      paused_agents: 1,
      error_agents: 0,
      open_issues: 15,
      in_progress_issues: 8,
      blocked_issues: 2,
      done_issues: 42,
      month_spend_cents: 25000,
      month_budget_cents: 100000,
      pending_approvals: 3,
      active_budget_incidents: 1,
    });

    expect(dashboardSummaryToDto(row)).toMatchInlineSnapshot(`
      {
        "activeAgents": 5,
        "activeBudgetIncidents": 1,
        "blockedIssues": 2,
        "companyId": "co-1",
        "createdAt": "2024-04-11T00:00:00.000Z",
        "doneIssues": 42,
        "errorAgents": 0,
        "id": "row-1",
        "inProgressIssues": 8,
        "monthBudgetCents": 100000,
        "monthSpendCents": 25000,
        "openIssues": 15,
        "pausedAgents": 1,
        "pendingApprovals": 3,
        "runningAgents": 2,
        "updatedAt": "2024-04-11T00:00:00.000Z",
      }
    `);
  });
});

// ---------------------------------------------------------------------------
// Settings DTO
// ---------------------------------------------------------------------------

describe("settingsToDto", () => {
  it("parses JSON value field", () => {
    const row = makeRow({
      key: "theme",
      value: '{"mode":"dark"}',
    });
    const dto = settingsToDto(row);
    expect(dto.value).toEqual({ mode: "dark" });
  });
});

// ---------------------------------------------------------------------------
// Document DTO
// ---------------------------------------------------------------------------

describe("documentToDto", () => {
  it("preserves document fields (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      issue_id: "issue-1",
      key: "plan",
      title: "Implementation Plan",
      format: "markdown",
      body: "# Plan\n\nStep 1...",
      latest_revision_id: "rev-3",
      latest_revision_number: 3,
      created_by_agent_id: "agent-1",
      created_by_user_id: null,
      updated_by_agent_id: "agent-1",
      updated_by_user_id: null,
    });

    const dto = documentToDto(row);
    expect(dto.key).toBe("plan");
    expect(dto.latestRevisionNumber).toBe(3);
    expect(dto.format).toBe("markdown");
  });
});

// ---------------------------------------------------------------------------
// Work product DTO
// ---------------------------------------------------------------------------

describe("workProductToDto", () => {
  it("parses metadata JSON (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      project_id: "proj-1",
      issue_id: "issue-1",
      type: "pull_request",
      provider: "github",
      external_id: "PR-42",
      title: "Fix auth",
      url: "https://github.com/org/repo/pull/42",
      status: "open",
      review_state: "needs_board_review",
      is_primary: 1,
      health_status: "healthy",
      summary: "Fixes the login flow",
      metadata: '{"branch":"fix/auth","sha":"abc123"}',
      created_by_run_id: "run-1",
    });

    const dto = workProductToDto(row);
    expect(dto.metadata).toEqual({ branch: "fix/auth", sha: "abc123" });
    expect(dto.reviewState).toBe("needs_board_review");
  });
});

// ---------------------------------------------------------------------------
// Routine DTO
// ---------------------------------------------------------------------------

describe("routineToDto", () => {
  it("parses variables JSON", () => {
    const row = makeRow({
      company_id: "co-1",
      title: "Daily standup",
      status: "active",
      concurrency_policy: "skip_if_active",
      catch_up_policy: "skip_missed",
      variables: '[{"name":"channel","type":"text","value":"#general"}]',
    });

    const dto = routineToDto(row);
    expect(dto.variables).toEqual([{ name: "channel", type: "text", value: "#general" }]);
  });
});

// ---------------------------------------------------------------------------
// Routine trigger DTO
// ---------------------------------------------------------------------------

describe("routineTriggerToDto", () => {
  it("redacts signingSecret", () => {
    const row = makeRow({
      routine_id: "routine-1",
      company_id: "co-1",
      kind: "webhook",
      enabled: 1,
      signing_secret: "whsec_very_secret",
    });

    const dto = routineTriggerToDto(row);
    expect(dto).not.toHaveProperty("signingSecret");
  });
});

// ---------------------------------------------------------------------------
// Secret DTO
// ---------------------------------------------------------------------------

describe("secretToDto", () => {
  it("never exposes encrypted value", () => {
    const row = makeRow({
      company_id: "co-1",
      name: "OPENAI_KEY",
      provider: "local_encrypted",
      external_ref: null,
      latest_version: 2,
      description: "OpenAI API key",
      encrypted_value: "AES256:enc-data-here",
    });

    const dto = secretToDto(row);
    expect(dto).not.toHaveProperty("encryptedValue");
    expect(dto.name).toBe("OPENAI_KEY");
    expect(dto.latestVersion).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Plugin DTO
// ---------------------------------------------------------------------------

describe("pluginToDto", () => {
  it("parses manifestJson and categories", () => {
    const row = makeRow({
      plugin_key: "hello-world",
      package_name: "@paperclip/hello-world",
      version: "1.0.0",
      api_version: 1,
      categories: '["utility","demo"]',
      manifest_json: '{"name":"Hello World","entryPoint":"index.js"}',
      status: "ready",
    });

    const dto = pluginToDto(row);
    expect(dto.manifestJson).toEqual({ name: "Hello World", entryPoint: "index.js" });
    expect(dto.categories).toEqual(["utility", "demo"]);
  });
});

// ---------------------------------------------------------------------------
// Projection DTOs
// ---------------------------------------------------------------------------

describe("projection DTOs", () => {
  it("runProjectionToDto preserves status", () => {
    const row = makeRow({
      company_id: "co-1",
      run_id: "run-1",
      agent_id: "agent-1",
      issue_id: "issue-1",
      project_id: "proj-1",
      status: "running",
      invocation_source: "assignment",
      summary: null,
      started_at: NOW_EPOCH,
      finished_at: null,
      duration_ms: null,
    });
    const dto = runProjectionToDto(row);
    expect(dto.status).toBe("running");
    expect(dto.startedAt).toBe("2024-04-11T00:00:00.000Z");
    expect(dto.finishedAt).toBeNull();
  });

  it("runSummaryToDto ensures numeric fields", () => {
    const row = makeRow({
      company_id: "co-1",
      run_id: "run-1",
      agent_id: "agent-1",
      status: "succeeded",
      cost_cents: "1.5",
      input_tokens: "1000",
      cached_input_tokens: "200",
      output_tokens: "500",
      started_at: NOW_EPOCH,
      finished_at: NOW_EPOCH + 30,
    });
    const dto = runSummaryToDto(row);
    expect(dto.costCents).toBe(1.5);
    expect(dto.inputTokens).toBe(1000);
    expect(dto.cachedInputTokens).toBe(200);
    expect(dto.outputTokens).toBe(500);
  });

  it("approvalSummaryToDto preserves fields", () => {
    const row = makeRow({
      company_id: "co-1",
      approval_id: "appr-1",
      linked_issue_id: "issue-1",
      requested_by_agent_id: "agent-1",
      requested_by_user_id: null,
      status: "pending",
      decision_note: null,
      decided_by_user_id: null,
      decided_at: null,
    });
    const dto = approvalSummaryToDto(row);
    expect(dto.approvalId).toBe("appr-1");
    expect(dto.status).toBe("pending");
  });

  it("costSummaryToDto ensures numeric fields", () => {
    const row = makeRow({
      company_id: "co-1",
      window_kind: "calendar_month_utc",
      window_start: NOW_EPOCH,
      window_end: NOW_EPOCH + 86400 * 30,
      spend_cents: "25000",
      budget_cents: "100000",
      utilization_percent: "25.0",
    });
    const dto = costSummaryToDto(row);
    expect(dto.spendCents).toBe(25000);
    expect(dto.budgetCents).toBe(100000);
    expect(dto.utilizationPercent).toBe(25);
  });

  it("activityFeedEntryToDto preserves fields", () => {
    const row = {
      id: "act-1",
      company_id: "co-1",
      actor_type: "agent",
      actor_id: "agent-1",
      action: "issue.created",
      entity_type: "issue",
      entity_id: "issue-1",
      title: "Created issue ACM-42",
      body: null,
      run_id: null,
      created_at: NOW_EPOCH,
    };
    const dto = activityFeedEntryToDto(row);
    expect(dto.actorType).toBe("agent");
    expect(dto.action).toBe("issue.created");
    expect(dto.entityType).toBe("issue");
  });
});

// ---------------------------------------------------------------------------
// mapToDto batch helper
// ---------------------------------------------------------------------------

describe("mapToDto", () => {
  it("applies serializer to each row", () => {
    const rows = [
      makeRow({ company_id: "co-1", title: "Goal A", level: "company", status: "active" }),
      makeRow({ id: "row-2", company_id: "co-1", title: "Goal B", level: "team", status: "planned" }),
    ];
    const dtos = mapToDto(rows, goalToDto);
    expect(dtos).toHaveLength(2);
    expect(dtos[0].title).toBe("Goal A");
    expect(dtos[1].title).toBe("Goal B");
    expect(dtos[1].id).toBe("row-2");
  });
});
