import { describe, expect, it } from "vitest";
import {
  serializeAgentDto,
  serializeApprovalDto,
  serializeCommentDto,
  serializeCompanyDto,
  serializeDashboardSummaryDto,
  serializeGoalDto,
  serializeIssueDto,
  serializeProjectDto,
  serializeRunDto,
  serializeSettingsDto,
} from "./compatibility-dto.js";

function pick(source: Record<string, unknown>, keys: string[]) {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    out[key] = source[key];
  }
  return out;
}

describe("compatibility dto serializers", () => {
  it("serializes core entity DTOs for copied UI contracts", () => {
    const ts = 1_710_000_000;

    const companyDto = serializeCompanyDto({
      id: "co_1",
      name: "Acme",
      description: null,
      status: "active",
      pause_reason: null,
      paused_at: null,
      issue_prefix: "ACM",
      issue_counter: 42,
      monthly_budget: 250000,
      current_month_spend: 12345,
      require_board_approval: 1,
      feedback_sharing: 0,
      consent_at: null,
      consent_by_user_id: null,
      terms_version: null,
      brand_color: "#112233",
      logo_asset_id: "asset-logo",
      created_at: ts,
      updated_at: ts + 60,
      key_hash: "should-not-leak",
    });

    const agentDto = serializeAgentDto({
      id: "ag_1",
      company_id: "co_1",
      name: "Builder",
      url_key: "builder",
      role: "engineer",
      status: "active",
      runtime_type: "claude_local",
      runtime_config: '{"model":"sonnet"}',
      adapter_config: '{"temp":0.2}',
      permissions: '{"canCreateAgents":true}',
      monthly_budget: 10000,
      current_month_spend: 75,
      created_at: ts,
      updated_at: ts + 1,
      api_key: "should-not-leak",
    });

    const projectDto = serializeProjectDto({
      id: "prj_1",
      company_id: "co_1",
      url_key: "alpha",
      name: "Alpha",
      status: "in_progress",
      env_bindings: '{"NODE_ENV":"test"}',
      created_at: ts,
      updated_at: ts + 2,
    });

    const goalDto = serializeGoalDto({
      id: "goal_1",
      company_id: "co_1",
      title: "Ship",
      level: "company",
      status: "active",
      created_at: ts,
      updated_at: ts + 3,
    });

    const issueDto = serializeIssueDto({
      id: "iss_1",
      company_id: "co_1",
      title: "Fix onboarding",
      status: "in_progress",
      priority: "high",
      agent_assignee_id: "ag_1",
      human_assignee_id: null,
      assignee_runtime_overrides: '{"adapterConfig":{"mode":"strict"}}',
      execution_agent_key: "redact-me",
      execution_lock_at: ts + 4,
      issue_number: 12,
      identifier: "ACM-12",
      request_depth: 1,
      created_at: ts,
      updated_at: ts + 4,
    });

    const commentDto = serializeCommentDto({
      id: "com_1",
      company_id: "co_1",
      issue_id: "iss_1",
      author_agent_id: "ag_1",
      author_user_id: null,
      body: "Working on it",
      created_at: ts,
      updated_at: ts + 5,
    });

    const runDto = serializeRunDto({
      id: "run_1",
      company_id: "co_1",
      agent_id: "ag_1",
      issue_id: "iss_1",
      status: "running",
      usage_json: '{"inputTokens":100,"apiKey":"hidden"}',
      result_json: '{"ok":true,"signingSecret":"hidden"}',
      key_hash: "hidden",
      token_hash: "hidden",
      created_at: ts,
      updated_at: ts + 6,
    });

    const approvalDto = serializeApprovalDto({
      id: "apr_1",
      company_id: "co_1",
      type: "execution_policy",
      status: "pending",
      payload: '{"title":"Need board review"}',
      decision_note: null,
      created_at: ts,
      updated_at: ts + 7,
      signing_secret: "hidden",
    });

    expect({
      company: pick(companyDto, [
        "id",
        "name",
        "issuePrefix",
        "budgetMonthlyCents",
        "spentMonthlyCents",
        "requireBoardApprovalForNewAgents",
        "feedbackDataSharingEnabled",
        "logoUrl",
      ]),
      agent: pick(agentDto, [
        "id",
        "companyId",
        "adapterType",
        "adapterConfig",
        "runtimeConfig",
        "budgetMonthlyCents",
        "spentMonthlyCents",
      ]),
      project: pick(projectDto, ["id", "companyId", "urlKey", "status", "envBindings"]),
      goal: pick(goalDto, ["id", "companyId", "level", "status"]),
      issue: pick(issueDto, [
        "id",
        "companyId",
        "assigneeAgentId",
        "assigneeUserId",
        "assigneeAdapterOverrides",
        "executionAgentNameKey",
        "executionLockedAt",
        "identifier",
      ]),
      comment: pick(commentDto, ["id", "companyId", "issueId", "authorAgentId", "body"]),
      run: pick(runDto, ["id", "companyId", "agentId", "status", "usageJson", "resultJson"]),
      approval: pick(approvalDto, ["id", "companyId", "type", "status", "payload"]),
    }).toMatchInlineSnapshot(`
      {
        "agent": {
          "adapterConfig": {
            "temp": 0.2,
          },
          "adapterType": "claude_local",
          "budgetMonthlyCents": 10000,
          "companyId": "co_1",
          "id": "ag_1",
          "runtimeConfig": {
            "model": "sonnet",
          },
          "spentMonthlyCents": 75,
        },
        "approval": {
          "companyId": "co_1",
          "id": "apr_1",
          "payload": {
            "title": "Need board review",
          },
          "status": "pending",
          "type": "execution_policy",
        },
        "comment": {
          "authorAgentId": "ag_1",
          "body": "Working on it",
          "companyId": "co_1",
          "id": "com_1",
          "issueId": "iss_1",
        },
        "company": {
          "budgetMonthlyCents": 250000,
          "feedbackDataSharingEnabled": false,
          "id": "co_1",
          "issuePrefix": "ACM",
          "logoUrl": "/api/assets/asset-logo/content",
          "name": "Acme",
          "requireBoardApprovalForNewAgents": true,
          "spentMonthlyCents": 12345,
        },
        "goal": {
          "companyId": "co_1",
          "id": "goal_1",
          "level": "company",
          "status": "active",
        },
        "issue": {
          "assigneeAdapterOverrides": {
            "adapterConfig": {
              "mode": "strict",
            },
          },
          "assigneeAgentId": "ag_1",
          "assigneeUserId": null,
          "companyId": "co_1",
          "executionAgentNameKey": null,
          "executionLockedAt": 1710000004,
          "id": "iss_1",
          "identifier": "ACM-12",
        },
        "project": {
          "companyId": "co_1",
          "envBindings": {
            "NODE_ENV": "test",
          },
          "id": "prj_1",
          "status": "in_progress",
          "urlKey": "alpha",
        },
        "run": {
          "agentId": "ag_1",
          "companyId": "co_1",
          "id": "run_1",
          "resultJson": {
            "ok": true,
          },
          "status": "running",
          "usageJson": {
            "inputTokens": 100,
          },
        },
      }
    `);
  });

  it("serializes dashboard summaries and settings payloads", () => {
    const dashboard = serializeDashboardSummaryDto({
      companyId: "co_1",
      activeAgents: 2,
      runningAgents: 1,
      pausedAgents: 1,
      errorAgents: 0,
      openIssues: 9,
      inProgressIssues: 4,
      blockedIssues: 2,
      doneIssues: 5,
      monthSpendCents: 4200,
      monthBudgetCents: 10000,
      pendingApprovals: 3,
      activeBudgetIncidents: 1,
      pausedProjects: 2,
    });

    const settings = serializeSettingsDto({
      keyboard_shortcuts: true,
      censorUsernameInLogs: false,
      feedback_data_sharing_preference: "allowed",
      backup_retention: {
        dailyDays: 14,
        weeklyWeeks: 2,
        monthlyMonths: 3,
      },
      nested: {
        signingSecret: "hidden",
        safe: true,
      },
    });

    expect({ dashboard, settings }).toMatchInlineSnapshot(`
      {
        "dashboard": {
          "agents": {
            "active": 2,
            "error": 0,
            "paused": 1,
            "running": 1,
            "total": 4,
          },
          "budgets": {
            "activeIncidentCount": 1,
            "activeIncidents": 1,
            "pausedAgents": 1,
            "pausedProjects": 2,
            "pendingApprovals": 3,
            "utilizationPercent": 42,
          },
          "companyId": "co_1",
          "costs": {
            "monthBudgetCents": 10000,
            "monthSpendCents": 4200,
            "monthUtilizationPercent": 42,
          },
          "pendingApprovals": 3,
          "tasks": {
            "blocked": 2,
            "done": 5,
            "inProgress": 4,
            "open": 9,
          },
        },
        "settings": {
          "backupRetention": {
            "dailyDays": 14,
            "monthlyMonths": 3,
            "weeklyWeeks": 2,
          },
          "backup_retention": {
            "dailyDays": 14,
            "monthlyMonths": 3,
            "weeklyWeeks": 2,
          },
          "censorUsernameInLogs": false,
          "censor_username_in_logs": false,
          "feedbackDataSharingPreference": "allowed",
          "feedback_data_sharing_preference": "allowed",
          "keyboardShortcuts": true,
          "keyboard_shortcuts": true,
          "nested": {
            "safe": true,
          },
        },
      }
    `);
  });

  it("redacts secret-bearing fields from nested projection payloads (snapshot)", () => {
    const dto = serializeRunDto({
      id: "run_2",
      company_id: "co_1",
      agent_id: "ag_1",
      status: "succeeded",
      payload: JSON.stringify({
        safe: "ok",
        apiKey: "hidden",
        nested: {
          tokenHash: "hidden",
          notes: "kept",
        },
      }),
      metadata: JSON.stringify({
        signingSecret: "hidden",
        mode: "dry-run",
      }),
      created_at: 1_710_000_010,
      updated_at: 1_710_000_011,
    });

    expect(dto).toMatchInlineSnapshot(`
      {
        "agentId": "ag_1",
        "companyId": "co_1",
        "createdAt": "2024-03-09T16:00:10.000Z",
        "id": "run_2",
        "metadata": {
          "mode": "dry-run",
        },
        "payload": {
          "nested": {
            "notes": "kept",
          },
          "safe": "ok",
        },
        "status": "succeeded",
        "updatedAt": "2024-03-09T16:00:11.000Z",
      }
    `);
  });
});
