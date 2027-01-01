import { describe, expect, it } from "vitest";
import { detectBlockingCycle, detectReportingCycle } from "./invariants.js";

// Warshall's algorithm computes all pairs at once, independently of the
// detectors' queue and manager-chain walks. Include zero-length paths so a
// proposed self-link always closes a cycle.
function checkProposals(
  ids: string[],
  hasEdge: (from: string, to: string) => boolean,
  detectsCycle: (source: string, target: string) => boolean,
) {
  const paths = ids.map((from) => ids.map((to) => from === to || hasEdge(from, to)));
  for (const [via, destinations] of paths.entries()) {
    for (const row of paths) {
      if (!row[via]) continue;
      for (const [to, reachable] of destinations.entries()) {
        if (reachable) row[to] = true;
      }
    }
  }

  // A proposed source -> target closes a cycle exactly when target can reach
  // source. A path can stop there, so replacing source's old manager does
  // not affect this check.
  let checked = 0;
  for (const [i, source] of ids.entries()) {
    for (const [j, target] of ids.entries()) {
      const expected = paths[j]![i];
      const actual = detectsCycle(source, target);
      if (actual !== expected) {
        const edges = ids.flatMap((from) =>
          ids.filter((to) => hasEdge(from, to)).map((to) => [from, to]),
        );
        expect.fail(
          `For ${JSON.stringify(edges)}, adding ${source} -> ${target}: expected ${expected}, got ${actual}`,
        );
      }
      checked++;
    }
  }
  return checked;
}

describe("cycle detection against reflexive transitive closure", () => {
  it("checks every directed graph on four issues, including existing loops", () => {
    const issues = ["A", "B", "C", "D"];
    const pairs = issues.flatMap((sourceIssueId) =>
      issues.map((targetIssueId) => ({ sourceIssueId, targetIssueId })),
    );
    let checked = 0;
    for (let mask = 0; mask < 2 ** pairs.length; mask++) {
      const edges = pairs.filter((_, bit) => (mask & (1 << bit)) !== 0);
      checked += checkProposals(
        issues,
        (from, to) => edges.some((edge) => edge.sourceIssueId === from && edge.targetIssueId === to),
        (source, target) => detectBlockingCycle(source, target, edges),
      );
    }
    expect(checked).toBe(1_048_576); // 2^16 graphs × 16 proposals
  });

  it("checks every manager assignment on five agents, including roots and existing cycles", () => {
    const agents = ["A", "B", "C", "D", "E"];
    const choices = [null, ...agents];
    let checked = 0;
    for (let code = 0; code < choices.length ** agents.length; code++) {
      // Each base-six digit selects one agent's current manager.
      let digits = code;
      const managers = new Map<string, string | null>();
      for (const agent of agents) {
        managers.set(agent, choices[digits % choices.length] ?? null);
        digits = Math.floor(digits / choices.length);
      }
      checked += checkProposals(
        agents,
        (from, to) => managers.get(from) === to,
        (agent, manager) => detectReportingCycle(agent, manager, (id) => managers.get(id) ?? null),
      );
    }
    expect(checked).toBe(194_400); // 6^5 assignments × 25 proposals
  });
});
