import { describe, expect, it } from "vitest";
import { parseCursorJsonl } from "./parse.js";

describe("parseCursorJsonl", () => {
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
