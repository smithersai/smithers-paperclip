import type { Issue } from "@paperclipai/shared";
import { describe, expect, it } from "vitest";
import {
  applyIssueFilters,
  countActiveIssueFilters,
  defaultIssueFilterState,
  issueFilterArraysEqual,
  issueQuickFilterPresets,
  toggleIssueFilterValue,
  type IssueFilterState,
} from "./issue-filters";
import { buildIssueTree, countDescendants } from "./issue-tree";

function issue(id: string, fields: Partial<Issue> = {}): Issue {
  return {
    id,
    status: "todo",
    priority: "high",
    projectId: null,
    assigneeUserId: null,
    assigneeAgentId: null,
    originKind: "manual",
    ...fields,
  } as Issue;
}

describe("issue filters", () => {
  // The user and agent named sam are distinct. Some issues have no labels or project.
  const issues = [
    issue("mine", { assigneeUserId: "sam", projectId: "core", labelIds: ["red", "blue"] }),
    issue("run", {
      status: "done",
      assigneeAgentId: "sam",
      projectId: "ops",
      labelIds: ["blue"],
      originKind: "routine_execution",
    }),
    issue("free", { priority: "low" }),
    issue("other", { status: "done", priority: "low", assigneeUserId: "lee", projectId: "core", labelIds: ["red"] }),
    issue("bot", { assigneeAgentId: "bot", projectId: "ops", labelIds: ["blue"] }),
    issue("queued", { priority: "low", projectId: "core", labelIds: ["red"], originKind: "routine_execution" }),
    issue("signed", {
      status: "done",
      priority: "low",
      assigneeUserId: "sam",
      projectId: "ops",
      labelIds: [],
      originKind: "routine_execution",
    }),
    issue("agent", { status: "done", assigneeAgentId: "sam", labelIds: ["red", "blue"] }),
  ];

  type Group = Exclude<keyof IssueFilterState, "showRoutineExecutions">;
  const order = issues.map(({ id }) => id);
  const manual = ["mine", "free", "other", "bot", "agent"];
  const visibilityCases = [
    { enabled: false, showRoutineExecutions: false, visible: order, badge: 0 },
    { enabled: false, showRoutineExecutions: true, visible: order, badge: 0 },
    { enabled: true, showRoutineExecutions: false, visible: manual, badge: 0 },
    { enabled: true, showRoutineExecutions: true, visible: order, badge: 1 },
  ];

  it.each(["sam", null])("matches the set model for every checkbox combination with viewer %s", (viewer) => {
    // Independent inverted index. Union checked options within a group, then intersect groups.
    const options: [Group, string, string[]][] = [
      ["statuses", "todo", ["mine", "free", "bot", "queued"]],
      ["statuses", "done", ["run", "other", "signed", "agent"]],
      ["priorities", "high", ["mine", "run", "bot", "agent"]],
      ["priorities", "low", ["free", "other", "queued", "signed"]],
      ["assignees", "__unassigned", ["free", "queued"]],
      ["assignees", "__me", viewer ? ["mine", "signed"] : []],
      ["assignees", "sam", ["run", "agent"]],
      ["assignees", "bot", ["bot"]],
      ["labels", "red", ["mine", "other", "queued", "agent"]],
      ["labels", "blue", ["mine", "run", "bot", "agent"]],
      ["projects", "core", ["mine", "other", "queued"]],
      ["projects", "ops", ["run", "bot", "signed"]],
    ];

    for (let mask = 0; mask < 2 ** options.length; mask++) {
      const filters = structuredClone(defaultIssueFilterState);
      const matches = new Map<Group, Set<string>>();
      options.forEach(([group, value, ids], bit) => {
        if (!(mask & (1 << bit))) return;
        filters[group].push(value);
        const union = matches.get(group) ?? new Set<string>();
        for (const id of ids) union.add(id);
        matches.set(group, union);
      });
      const groups = [...matches.values()];
      for (const { enabled, showRoutineExecutions, visible, badge } of visibilityCases) {
        const state = { ...filters, showRoutineExecutions };
        const expected = visible.filter((id) => groups.every((group) => group.has(id)));
        const actual = applyIssueFilters(issues, state, viewer, enabled);
        expect(
          { ids: actual.map(({ id }) => id), count: countActiveIssueFilters(state, enabled) },
          JSON.stringify({ state, enabled }),
        ).toEqual({ ids: expected, count: groups.length + badge });
      }
    }
  });

  it("promotes a matching subtree when a routine parent is hidden and reconnects it when shown", () => {
    const items = [
      issue("child", { parentId: "run" }),
      issue("root"),
      issue("run", { parentId: "root", originKind: "routine_execution" }),
      issue("leaf", { parentId: "child" }),
    ];
    const hidden = buildIssueTree(applyIssueFilters(items, defaultIssueFilterState, null, true));
    expect(hidden.roots.map(({ id }) => id)).toEqual(["child", "root"]);
    expect(countDescendants("root", hidden.childMap)).toBe(0);
    expect(countDescendants("child", hidden.childMap)).toBe(1);

    const state = { ...defaultIssueFilterState, showRoutineExecutions: true };
    const shown = buildIssueTree(applyIssueFilters(items, state, null, true));
    expect(shown.roots.map(({ id }) => id)).toEqual(["root"]);
    expect(countDescendants("root", shown.childMap)).toBe(3);
  });

  it("recognizes Active in any click order and rejects a different set of the same size", () => {
    const active = issueQuickFilterPresets.find(({ label }) => label === "Active")!;
    const clicks = ["blocked", "in_review", "todo", "in_progress"];
    const selected = clicks.reduce(toggleIssueFilterValue, defaultIssueFilterState.statuses);
    expect(issueFilterArraysEqual(selected, active.statuses)).toBe(true);
    expect(selected).toEqual(clicks);
    const next = toggleIssueFilterValue(selected, "todo");
    expect(issueFilterArraysEqual(next, active.statuses)).toBe(false);
    expect(next).toEqual(["blocked", "in_review", "in_progress"]);
    const swapped = toggleIssueFilterValue(next, "done");
    expect(issueFilterArraysEqual(swapped, active.statuses)).toBe(false);
    expect(selected).toEqual(clicks);
    expect(defaultIssueFilterState.statuses).toEqual([]);
  });
});
