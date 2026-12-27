import { afterEach, describe, expect, it } from "vitest";
import { parsePiStdoutLine, resetParserState } from "./parse-stdout.js";

const ts = "2026-12-27T00:00:00.000Z";
const parse = (event: unknown) => parsePiStdoutLine(JSON.stringify(event), ts);

describe("Pi transcript tool results", () => {
  afterEach(resetParserState);

  it("matches interleaved results by ID across execution and turn events", () => {
    parse({ type: "tool_execution_start", toolCallId: "a", toolName: "read" });
    parse({ type: "tool_execution_start", toolCallId: "b", toolName: "search" });

    const result = { content: [{ type: "text", text: "found" }] };
    expect(parse({ type: "tool_execution_end", toolCallId: "b", result })).toEqual([
      { kind: "tool_result", ts, toolUseId: "b", toolName: "search", content: "found", isError: false },
    ]);
    const turn = { type: "turn_end", toolResults: [{ toolCallId: "a", content: "missing", isError: true }] };
    expect(parse(turn)).toEqual([
      { kind: "tool_result", ts, toolUseId: "a", toolName: "read", content: "missing", isError: true },
    ]);

    for (const toolCallId of ["a", "b"]) {
      expect(parse({ type: "tool_execution_end", toolCallId, result })[0]).toMatchObject({ toolName: "tool" });
    }
  });

  it("prefers explicit names and clears unfinished calls on reset", () => {
    const start = { type: "tool_execution_start", toolCallId: "a", toolName: "read" };
    const end = { type: "tool_execution_end", toolCallId: "a", result: "done" };
    parse(start);
    expect(parse({ ...end, toolName: "preview" })[0]).toMatchObject({ toolName: "preview" });
    parse(start);
    resetParserState();
    expect(parse(end)[0]).toMatchObject({ toolName: "tool" });
  });
});
