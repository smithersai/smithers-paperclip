import { expect, it } from "vitest";
import { parseCursorStdoutLine } from "./parse-stdout.js";

it("gives legacy tool calls and results the same ID", () => {
  const line = JSON.stringify({
    type: "tool_use",
    part: { callID: "c1", tool: "bash", state: { status: "completed", input: { command: "ls" }, output: "ok" } },
  });
  expect(parseCursorStdoutLine(line, "2026-01-01T00:00:00.000Z")).toMatchObject([
    { kind: "tool_call", toolUseId: "c1" },
    { kind: "tool_result", toolUseId: "c1" },
  ]);
});
