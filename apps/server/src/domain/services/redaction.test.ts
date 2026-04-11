import { describe, expect, it } from "vitest";
import { redactSecretText, redactSensitiveFields, stripSensitiveFields } from "./redaction.js";

describe("redaction utilities", () => {
  it("redacts nested secret-like fields (snapshot)", () => {
    const payload = {
      runId: "run-1",
      approval: {
        token: "abc",
        secretValue: "super-secret",
      },
      logs: [
        { level: "info", message: "ok" },
        { level: "error", apiKey: "key-123" },
      ],
      nested: {
        executionAgentKey: "agent-key",
      },
    };

    expect(redactSensitiveFields(payload)).toMatchInlineSnapshot(`
      {
        "approval": {
          "secretValue": "[REDACTED]",
          "token": "[REDACTED]",
        },
        "logs": [
          {
            "level": "info",
            "message": "ok",
          },
          {
            "apiKey": "[REDACTED]",
            "level": "error",
          },
        ],
        "nested": {
          "executionAgentKey": "[REDACTED]",
        },
        "runId": "run-1",
      }
    `);
  });

  it("strips known sensitive fields from dto-like objects", () => {
    const stripped = stripSensitiveFields(
      {
        id: "1",
        signingSecret: "abc",
        encryptedValue: "enc",
        status: "ok",
      },
      ["signingSecret", "encryptedValue"],
    );
    expect(stripped).toEqual({ id: "1", status: "ok" });
  });

  it("redacts plain secret text", () => {
    expect(redactSecretText("  plaintext  ")).toBe("[REDACTED]");
    expect(redactSecretText("")).toBe("");
    expect(redactSecretText(null)).toBeNull();
  });
});
