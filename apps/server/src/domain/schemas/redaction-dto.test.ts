/**
 * Secret redaction snapshot tests for DTOs.
 *
 * Ensures that no DTO serializer leaks sensitive database columns
 * (hashes, encrypted values, signing secrets, agent keys) to the UI.
 */

import { describe, expect, it } from "vitest";
import {
  companyToDto,
  agentToDto,
  issueToDto,
  approvalToDto,
  runToDto,
  secretToDto,
  routineTriggerToDto,
  feedbackVoteToDto,
} from "./dto.js";

const NOW_EPOCH = 1712793600;

function makeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "row-1",
    created_at: NOW_EPOCH,
    updated_at: NOW_EPOCH,
    ...overrides,
  };
}

// All known sensitive fields that must never appear in any DTO output
const SENSITIVE_FIELDS = [
  "passwordHash",
  "keyHash",
  "tokenHash",
  "encryptedValue",
  "signingSecret",
  "executionAgentKey",
  "apiKeyClaimSecret",
] as const;

function assertNoSensitiveFields(dto: Record<string, unknown>, context: string) {
  for (const field of SENSITIVE_FIELDS) {
    expect(
      dto,
      `${context}: DTO must not contain ${field}`,
    ).not.toHaveProperty(field);
  }
}

// ---------------------------------------------------------------------------
// Company DTO redaction
// ---------------------------------------------------------------------------

describe("company DTO redaction", () => {
  it("strips all sensitive fields (snapshot)", () => {
    const row = makeRow({
      name: "Co",
      issue_prefix: "CO",
      issue_counter: 0,
      password_hash: "sha256:password",
      key_hash: "sha256:key",
      token_hash: "sha256:token",
      encrypted_value: "AES:data",
      signing_secret: "whsec_abc",
      execution_agent_key: "agent-key",
      api_key_claim_secret: "claim-secret",
    });

    const dto = companyToDto(row);
    assertNoSensitiveFields(dto, "company");
  });
});

// ---------------------------------------------------------------------------
// Agent DTO redaction
// ---------------------------------------------------------------------------

describe("agent DTO redaction", () => {
  it("strips keyHash and other secrets (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      name: "Bot",
      url_key: "bot",
      role: "engineer",
      status: "active",
      adapter_type: "process",
      key_hash: "sha256:agent-key-hash",
      password_hash: "sha256:pw",
      token_hash: "sha256:tok",
      encrypted_value: "AES:secret",
      signing_secret: "sec",
      execution_agent_key: "agent-exec-key",
      api_key_claim_secret: "claim",
    });

    const dto = agentToDto(row);
    assertNoSensitiveFields(dto, "agent");
    expect(dto.name).toBe("Bot");
  });
});

// ---------------------------------------------------------------------------
// Issue DTO redaction
// ---------------------------------------------------------------------------

describe("issue DTO redaction", () => {
  it("strips executionAgentKey (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      title: "Test issue",
      status: "todo",
      priority: "medium",
      issue_number: 1,
      identifier: "CO-1",
      execution_agent_key: "must-not-leak",
      api_key_claim_secret: "must-not-leak-either",
      request_depth: 0,
    });

    const dto = issueToDto(row);
    assertNoSensitiveFields(dto, "issue");
    expect(dto.title).toBe("Test issue");
  });
});

// ---------------------------------------------------------------------------
// Approval DTO redaction
// ---------------------------------------------------------------------------

describe("approval DTO redaction", () => {
  it("redacts secret-like keys within payload (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      type: "hire_agent",
      status: "pending",
      payload: JSON.stringify({
        agentName: "New Bot",
        secretApiKey: "sk-live-abc123",
        apiToken: "tok-def456",
        password: "hunter2",
        normalField: "visible",
      }),
    });

    const dto = approvalToDto(row);
    const payload = dto.payload as Record<string, unknown>;

    expect(payload).toMatchInlineSnapshot(`
      {
        "agentName": "New Bot",
        "apiToken": "[REDACTED]",
        "normalField": "visible",
        "password": "[REDACTED]",
        "secretApiKey": "[REDACTED]",
      }
    `);
  });

  it("strips sensitive DTO fields too", () => {
    const row = makeRow({
      company_id: "co-1",
      type: "budget_override_required",
      status: "approved",
      payload: "{}",
      token_hash: "sha256:tok",
    });

    const dto = approvalToDto(row);
    assertNoSensitiveFields(dto, "approval");
  });
});

// ---------------------------------------------------------------------------
// Run DTO redaction
// ---------------------------------------------------------------------------

describe("run DTO redaction", () => {
  it("strips sensitive fields from run rows", () => {
    const row = makeRow({
      company_id: "co-1",
      agent_id: "agent-1",
      status: "succeeded",
      invocation_source: "timer",
      key_hash: "sha256:run-key",
      token_hash: "sha256:tok",
      encrypted_value: "AES:data",
      log_compressed: 0,
      process_loss_retry_count: 0,
    });

    const dto = runToDto(row);
    assertNoSensitiveFields(dto, "run");
    expect(dto.status).toBe("succeeded");
  });
});

// ---------------------------------------------------------------------------
// Secret DTO redaction
// ---------------------------------------------------------------------------

describe("secret DTO redaction", () => {
  it("never includes encryptedValue (snapshot)", () => {
    const row = makeRow({
      company_id: "co-1",
      name: "DATABASE_URL",
      provider: "local_encrypted",
      latest_version: 3,
      description: "Database connection string",
      encrypted_value: "AES256-GCM:iv:ct:tag-should-never-appear",
    });

    const dto = secretToDto(row);
    expect(dto).not.toHaveProperty("encryptedValue");
    expect(dto.name).toBe("DATABASE_URL");
    expect(dto.latestVersion).toBe(3);

    expect(dto).toMatchInlineSnapshot(`
      {
        "companyId": "co-1",
        "createdAt": "2024-04-11T00:00:00.000Z",
        "description": "Database connection string",
        "id": "row-1",
        "latestVersion": 3,
        "name": "DATABASE_URL",
        "provider": "local_encrypted",
        "updatedAt": "2024-04-11T00:00:00.000Z",
      }
    `);
  });
});

// ---------------------------------------------------------------------------
// Routine trigger DTO redaction
// ---------------------------------------------------------------------------

describe("routine trigger DTO redaction", () => {
  it("strips signingSecret (snapshot)", () => {
    const row = makeRow({
      routine_id: "r-1",
      company_id: "co-1",
      kind: "webhook",
      enabled: 1,
      signing_secret: "whsec_this_must_not_leak",
      secret_id: "sec-1",
    });

    const dto = routineTriggerToDto(row);
    expect(dto).not.toHaveProperty("signingSecret");
    expect(dto.secretId).toBe("sec-1");
  });
});

// ---------------------------------------------------------------------------
// Feedback DTO redaction
// ---------------------------------------------------------------------------

describe("feedback vote DTO redaction", () => {
  it("does not leak sensitive fields on feedback", () => {
    const row = makeRow({
      company_id: "co-1",
      issue_id: "issue-1",
      target_type: "issue_comment",
      target_id: "comment-1",
      author_user_id: "user-1",
      vote: "up",
      shared_with_labs: 1,
      redaction_summary: '{"fieldsRedacted":2}',
      token_hash: "sha256:should-not-appear",
    });

    const dto = feedbackVoteToDto(row);
    assertNoSensitiveFields(dto, "feedback");
    expect(dto.redactionSummary).toEqual({ fieldsRedacted: 2 });
  });
});
