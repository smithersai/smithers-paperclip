import { describe, expect, it } from "vitest";
import { parseCursorJsonl } from "./parse.js";

describe("parseCursorJsonl", () => {
  it("preserves legacy text and step totals across stream prefixes and line endings", () => {
    const events = [
      { type: "text", session_id: " chat-1 ", part: { text: "  legacy response  " } },
      { type: "step_finish", part: { tokens: { input: 12, output: 4, cache: { read: 3 } }, cost: 0.025 } },
      { type: "text", part: { text: "next line" } },
      { type: "step_finish", part: { tokens: { input: 2, output: 1 }, cost: 0.125 } },
    ];
    for (const prefix of ["", "stdout: ", "STDOUT=", "stderr "]) {
      for (const separator of ["\n", "\r\n"]) {
        const lines = events.map((event) => prefix + JSON.stringify(event));
        expect(parseCursorJsonl(lines.join(separator))).toEqual({
          sessionId: "chat-1",
          summary: "legacy response\n\nnext line",
          usage: { inputTokens: 14, cachedInputTokens: 3, outputTokens: 5 },
          costUsd: 0.15,
          errorMessage: null,
          resultIsError: false,
        });
      }
    }
  });

  it("continues parsing valid events after a malformed JSONL line", () => {
    const parsed = parseCursorJsonl([
      "not valid JSON",
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "  parsed after malformed input  " }] },
      }),
    ].join("\n"));

    expect(parsed.summary).toBe("parsed after malformed input");
    expect(parsed.errorMessage).toBeNull();
  });
});
