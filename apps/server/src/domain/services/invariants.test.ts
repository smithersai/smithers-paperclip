import { describe, expect, it } from "vitest";
import {
  assertAgentMayPause,
  assertAgentMayResume,
  assertCompanyOwnership,
  assertInProgressHasAssignee,
  assertSingleAssignee,
  budgetIncidentDedupeKey,
  detectBlockingCycle,
  detectReportingCycle,
  isAgentShortnameAvailable,
  resolveGoalFallback,
} from "./invariants.js";

describe("domain invariants", () => {
  it("enforces company boundary ownership", () => {
    expect(() => assertCompanyOwnership("co-a", "co-b", "Project")).toThrow(
      "Project does not belong to company co-a",
    );
    expect(() => assertCompanyOwnership("co-a", "co-a", "Project")).not.toThrow();
  });

  it("prevents reporting cycles", () => {
    const graph: Record<string, string | null> = {
      ceo: null,
      cto: "ceo",
      eng: "cto",
    };
    expect(detectReportingCycle("ceo", "eng", (id) => graph[id] ?? null)).toBe(true);
    expect(detectReportingCycle("eng", "ceo", (id) => graph[id] ?? null)).toBe(false);
  });

  it("enforces agent shortname uniqueness for active org members", () => {
    const existing = [
      { urlKey: "ceo", status: "active" },
      { urlKey: "qa", status: "terminated" },
    ];
    expect(isAgentShortnameAvailable("ceo", existing)).toBe(false);
    expect(isAgentShortnameAvailable("qa", existing)).toBe(true);
    expect(isAgentShortnameAvailable("cto", existing)).toBe(true);
  });

  it("blocks invalid terminated/pending agent transitions", () => {
    expect(() => assertAgentMayPause("terminated")).toThrow("Cannot pause a terminated agent");
    expect(() => assertAgentMayResume("terminated")).toThrow("Terminated agents cannot be resumed");
    expect(() => assertAgentMayResume("pending_approval")).toThrow(
      "Pending approval agents can only be activated via approval flow",
    );
    expect(() => assertAgentMayResume("paused")).not.toThrow();
  });

  it("enforces single assignee issues", () => {
    expect(() => assertSingleAssignee("agent-1", "user-1")).toThrow("Issue can only have one assignee");
    expect(() => assertSingleAssignee("agent-1", null)).not.toThrow();
  });

  it("requires assignee for in-progress issues", () => {
    expect(() => assertInProgressHasAssignee("in_progress", null, null)).toThrow(
      "in_progress status requires an assignee",
    );
    expect(() => assertInProgressHasAssignee("in_progress", "agent-1", null)).not.toThrow();
  });

  it("prevents blocking relation cycles", () => {
    const edges = [
      { sourceIssueId: "A", targetIssueId: "B" },
      { sourceIssueId: "B", targetIssueId: "C" },
    ];
    expect(detectBlockingCycle("C", "A", edges)).toBe(true);
    expect(detectBlockingCycle("D", "A", edges)).toBe(false);
  });

  it("resolves goal fallback order", () => {
    expect(resolveGoalFallback("goal-explicit", "goal-project", "goal-company")).toBe("goal-explicit");
    expect(resolveGoalFallback(null, "goal-project", "goal-company")).toBe("goal-project");
    expect(resolveGoalFallback(null, null, "goal-company")).toBe("goal-company");
    expect(resolveGoalFallback(null, null, null)).toBeNull();
  });

  it("generates stable budget incident dedupe keys", () => {
    const keyA = budgetIncidentDedupeKey("co-1", "policy-1", 1_710_000_000);
    const keyB = budgetIncidentDedupeKey("co-1", "policy-1", 1_710_000_000);
    const keyC = budgetIncidentDedupeKey("co-1", "policy-2", 1_710_000_000);
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);
  });
});
