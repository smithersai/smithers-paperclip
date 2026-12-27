import { describe, expect, it } from "vitest";
import { redactHomePathUserSegments } from "../src/log-redaction.js";
import { resolveSessionCompactionPolicy } from "../src/session-compaction.js";

describe("session compaction", () => {
  it.each(["", "  "])("keeps adapter defaults for blank input %j", (maxSessionRuns) => {
    const config = { heartbeat: { sessionCompaction: { maxSessionRuns } } };
    expect(resolveSessionCompactionPolicy("cursor", config)).toMatchObject({
      policy: { maxSessionRuns: 200 },
      source: "adapter_default",
    });
  });

  it("preserves an explicit zero override", () => {
    const config = { heartbeat: { sessionCompaction: { maxSessionRuns: "0" } } };
    expect(resolveSessionCompactionPolicy("cursor", config)).toMatchObject({
      policy: { maxSessionRuns: 0 },
      source: "agent_override",
    });
  });
});

describe("home path formatting", () => {
  it.each(["C:\\Users\\alice", "C:\\Users\\alice\\repo", "/Users/alice", "/home/alice"])(
    "keeps raw and JSON-encoded paths consistent for %s",
    (cwd) => {
      const expected = cwd.replace("alice", "a****");
      expect(redactHomePathUserSegments(cwd)).toBe(expected);
      const formatted = redactHomePathUserSegments(JSON.stringify({ cwd }));
      expect(JSON.parse(formatted)).toEqual({ cwd: expected });
    },
  );
});
