import type { Agent } from "@paperclipai/shared";
import { describe, expect, it } from "vitest";
import { formatActivityVerb, formatIssueActivityAction } from "./activity-format";

describe("activity formatting", () => {
  const agentMap = new Map<string, Agent>([
    ["agent-reviewer", { id: "agent-reviewer", name: "Reviewer Bot" } as Agent],
    ["agent-approver", { id: "agent-approver", name: "Approver Bot" } as Agent],
  ]);

  it("formats blocker activity using linked issue identifiers", () => {
    const details = {
      addedBlockedByIssues: [
        { id: "issue-2", identifier: "PAP-22", title: "Blocked task" },
      ],
      removedBlockedByIssues: [],
    };

    expect(formatActivityVerb("issue.blockers_updated", details)).toBe("added blocker PAP-22 to");
    expect(formatIssueActivityAction("issue.blockers_updated", details)).toBe("added blocker PAP-22");
  });

  it("formats reviewer activity using agent names", () => {
    const details = {
      addedParticipants: [
        { type: "agent", agentId: "agent-reviewer", userId: null },
      ],
      removedParticipants: [],
    };

    expect(formatActivityVerb("issue.reviewers_updated", details, { agentMap })).toBe("added reviewer Reviewer Bot to");
    expect(formatIssueActivityAction("issue.reviewers_updated", details, { agentMap })).toBe("added reviewer Reviewer Bot");
  });

  it("formats approver removals using user-aware labels", () => {
    const details = {
      addedParticipants: [],
      removedParticipants: [
        { type: "user", agentId: null, userId: "local-board" },
      ],
    };

    expect(formatActivityVerb("issue.approvers_updated", details)).toBe("removed approver Board from");
    expect(formatIssueActivityAction("issue.approvers_updated", details)).toBe("removed approver Board");
  });

  it("falls back to updated wording when reviewers are both added and removed", () => {
    const details = {
      addedParticipants: [
        { type: "agent", agentId: "agent-reviewer", userId: null },
      ],
      removedParticipants: [
        { type: "agent", agentId: "agent-approver", userId: null },
      ],
    };

    expect(formatActivityVerb("issue.reviewers_updated", details, { agentMap })).toBe("updated reviewers on");
    expect(formatIssueActivityAction("issue.reviewers_updated", details, { agentMap })).toBe("updated reviewers");
  });

  it("humanizes underscore-separated status values in issue update verbs", () => {
    expect(
      formatActivityVerb("issue.updated", {
        status: "in_progress",
        _previous: { status: "not_yet_started" },
      }),
    ).toBe("changed status from not yet started to in progress on");
    expect(formatActivityVerb("issue.updated", { status: "in_review" })).toBe("changed status to in review on");
  });

  it("humanizes underscore-separated priority values in issue update verbs", () => {
    expect(
      formatActivityVerb("issue.updated", {
        priority: "very_high",
        _previous: { priority: "not_set" },
      }),
    ).toBe("changed priority from not set to very high on");
    expect(formatActivityVerb("issue.updated", { priority: "very_high" })).toBe("changed priority to very high on");
  });

  it("combines every changed issue field into one issue activity action", () => {
    const details = {
      description: "New description",
      title: "New title",
      assigneeAgentId: "agent-reviewer",
      priority: "very_high",
      status: "in_progress",
      _previous: { status: "in_review", priority: "not_set" },
    };

    expect(formatIssueActivityAction("issue.updated", details)).toBe(
      "changed the status from in review to in progress, " +
        "changed the priority from not set to very high, " +
        "assigned the issue, updated the title, updated the description",
    );
  });

  it("reports cleared assignees as unassigned within a combined issue activity action", () => {
    const details = {
      status: "in_review",
      assigneeAgentId: null,
      assigneeUserId: null,
    };

    expect(formatIssueActivityAction("issue.updated", details)).toBe(
      "changed the status to in review, unassigned the issue",
    );
  });
});
