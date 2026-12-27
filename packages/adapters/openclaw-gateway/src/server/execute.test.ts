import { describe, expect, it } from "vitest";
import { resolveSessionKey } from "./execute.js";

describe("resolveSessionKey", () => {
  it("prefixes run-scoped session keys with the configured agent", () => {
    expect(
      resolveSessionKey({
        strategy: "run",
        configuredSessionKey: null,
        agentId: "meridian",
        runId: "run-123",
        issueId: null,
      }),
    ).toBe("agent:meridian:paperclip:run:run-123");
  });

  it("prefixes issue-scoped session keys with the configured agent", () => {
    expect(
      resolveSessionKey({
        strategy: "issue",
        configuredSessionKey: null,
        agentId: "meridian",
        runId: "run-123",
        issueId: "issue-456",
      }),
    ).toBe("agent:meridian:paperclip:issue:issue-456");
  });

  it("prefixes fixed session keys with the configured agent", () => {
    expect(
      resolveSessionKey({
        strategy: "fixed",
        configuredSessionKey: "paperclip",
        agentId: "meridian",
        runId: "run-123",
        issueId: null,
      }),
    ).toBe("agent:meridian:paperclip");
  });

  it("does not double-prefix an already-routed session key", () => {
    expect(
      resolveSessionKey({
        strategy: "fixed",
        configuredSessionKey: "agent:meridian:paperclip",
        agentId: "meridian",
        runId: "run-123",
        issueId: null,
      }),
    ).toBe("agent:meridian:paperclip");
  });
});

describe("resolveSessionKey fallback", () => {
  it("uses the configured session key when issue strategy has no issue ID", () => {
    expect(
      resolveSessionKey({
        strategy: "issue",
        configuredSessionKey: "triage",
        agentId: "meridian",
        runId: "run-123",
        issueId: null,
      }),
    ).toBe("agent:meridian:triage");
  });
});

describe("session scope across repeated runs", () => {
  it("reuses issue sessions and isolates run sessions across agents", () => {
    const allKeys = new Set<string>();
    for (const agentId of [null, "meridian", "atlas"]) {
      const key = (strategy: "issue" | "run", runId: string, issueId: string) =>
        resolveSessionKey({ strategy, configuredSessionKey: "triage", agentId, runId, issueId });
      const issues = new Set<string>();
      const runs = new Set<string>();
      for (let run = 0; run < 32; run++) {
        const runId = "run-" + run;
        const issueId = "issue-" + (run % 4);
        issues.add(key("issue", runId, issueId));
        runs.add(key("run", runId, issueId));
        expect(key("issue", runId, issueId)).toBe(key("issue", "retry", issueId));
        expect(key("run", runId, issueId)).toBe(key("run", runId, "other"));
      }
      expect(issues.size).toBe(4);
      expect(runs.size).toBe(32);
      for (const session of [...issues, ...runs]) allKeys.add(session);
    }
    expect(allKeys.size).toBe(108);
  });
});
