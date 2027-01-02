import type { IssueExecutionPolicy } from "@paperclipai/shared";
import { describe, expect, it } from "vitest";
import { buildExecutionPolicy, stageParticipantValues } from "./issue-execution-policy";

const options = [
  { value: "agent:shared", person: { type: "agent", agentId: "shared", userId: null } },
  { value: "user:shared", person: { type: "user", agentId: null, userId: "shared" } },
  { value: "agent:other", person: { type: "agent", agentId: "other", userId: null } },
] as const;

// Empty, three singletons and six ordered pairs without repeats.
const selections = [
  [],
  ...options.map((option) => [option]),
  ...options.flatMap((a) => options.filter((b) => a !== b).map((b) => [a, b])),
];

const edits = selections.flatMap((review) =>
  selections.map((approval) => ({
    reviewerValues: review.map(({ value }) => value),
    approverValues: approval.map(({ value }) => value),
    stages: [
      { type: "review" as const, members: review },
      { type: "approval" as const, members: approval },
    ].filter(({ members }) => members.length > 0),
  })),
);

// The ID of a surviving selection belongs to the (stage, typed value) pair.
// Both stages can contain the same person, and an agent and a user can share an ID.
function model<Id>(edit: (typeof edits)[number], idFor: (key: string) => Id) {
  if (edit.stages.length === 0) return null;
  return {
    mode: "normal" as const,
    commentRequired: true as const,
    stages: edit.stages.map(({ type, members }) => ({
      id: idFor(type),
      type,
      approvalsNeeded: 1 as const,
      participants: members.map(({ person, value }) => ({ ...person, id: idFor(`${type}/${value}`) })),
    })),
  };
}

describe("execution policy edits", () => {
  it("preserves exactly the surviving identities across all 100 × 100 picker transitions", () => {
    for (const before of edits) {
      const previous = new Map<string, string>();
      const existingPolicy = model(before, (key) => {
        const id = `saved-${previous.size}`;
        previous.set(key, id);
        return id;
      });
      const snapshot = structuredClone(existingPolicy);
      const previousIds = new Set(previous.values());

      for (const after of edits) {
        const { reviewerValues, approverValues } = after;
        const context = JSON.stringify({
          from: [before.reviewerValues, before.approverValues],
          to: [reviewerValues, approverValues],
        });
        const retained: string[] = [];
        const expected = model(after, (key) => {
          const id = previous.get(key);
          if (!id) return expect.stringMatching(/\S/);
          retained.push(id);
          return id;
        });
        const next = buildExecutionPolicy({ existingPolicy, reviewerValues, approverValues });
        expect(existingPolicy, context).toEqual(snapshot);
        expect(next, context).toEqual(expected);
        expect(stageParticipantValues(next, "review"), context).toEqual(reviewerValues);
        expect(stageParticipantValues(next, "approval"), context).toEqual(approverValues);

        // A new selection must neither duplicate a live ID nor recycle a removed one.
        const ids = (next?.stages ?? []).flatMap((stage) => [stage.id, ...stage.participants.map(({ id }) => id)]);
        expect(new Set(ids).size, context).toBe(ids.length);
        expect(
          ids.filter((id) => previousIds.has(id)),
          context,
        ).toEqual(retained);
      }
    }
  });

  it("normalizes a legacy draft and keeps its IDs stable when the picker saves it again", () => {
    const existingPolicy: IssueExecutionPolicy = {
      mode: "normal",
      commentRequired: true,
      stages: [
        {
          id: "saved-review",
          type: "review",
          approvalsNeeded: 1,
          participants: [
            { id: "first", type: "agent", agentId: "a", userId: null },
            { id: "second", type: "agent", agentId: "b", userId: null },
          ],
        },
      ],
    };
    const next = buildExecutionPolicy({
      existingPolicy,
      reviewerValues: ["", "b", "agent:", "agent:c", "user:"],
      approverValues: ["user:", "", "agent:"],
    });
    const reviewerValues = stageParticipantValues(next, "review");
    const approverValues = stageParticipantValues(next, "approval");
    expect(reviewerValues).toEqual(["agent:b", "agent:c"]);
    expect(approverValues).toEqual([]);
    expect(next?.stages).toHaveLength(1);
    expect(next?.stages[0].id).toBe("saved-review");
    const participants = next!.stages[0].participants;
    expect(participants[0].id).toBe("second");
    expect(participants[1].id).toEqual(expect.stringMatching(/\S/));
    expect(["first", "second"]).not.toContain(participants[1].id);
    expect(buildExecutionPolicy({ existingPolicy: next, reviewerValues, approverValues })).toEqual(next);
  });
});
