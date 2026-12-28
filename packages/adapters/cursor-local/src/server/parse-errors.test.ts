import { describe, expect, it } from "vitest";
import { isCursorUnknownSessionError, parseCursorJsonl } from "./parse.js";

describe("isCursorUnknownSessionError", () => {
  it.each([
    { type: "assistant", message: { content: [{ type: "text", text: "session abc not found" }] } },
    { type: "tool_call", subtype: "completed", tool_call: { shell: { result: "session abc not found" } } },
    { type: "result", subtype: "success", result: "unknown session abc" },
  ])("ignores quoted session errors in $type events", (event) => {
    expect(isCursorUnknownSessionError(JSON.stringify(event), "")).toBe(false);
  });

  it("ignores truncated JSON events", () => {
    expect(isCursorUnknownSessionError('session abc not found"}}}', "")).toBe(false);
  });

  it.each([
    ["stderr", "", "Error: unknown session abc"],
    ["plain stdout", "chat abc not found", ""],
    ["an error event", JSON.stringify({ type: "error", message: "session abc not found" }), ""],
    ["a failed result", JSON.stringify({ type: "result", is_error: true, result: "could not resume" }), ""],
  ])("detects a resume failure from %s", (_source, stdout, stderr) => {
    expect(isCursorUnknownSessionError(stdout, stderr)).toBe(true);
  });
});

describe("parseCursorJsonl result errors", () => {
  it("treats a failed subtype as an error", () => {
    const parsed = parseCursorJsonl(JSON.stringify({ type: "result", subtype: "failed", result: "quota exceeded" }));
    expect(parsed.errorMessage).toBe("quota exceeded");
    expect(parsed.resultIsError).toBe(true);
  });

  it("does not report an empty object when a failure has no text", () => {
    const parsed = parseCursorJsonl(JSON.stringify({ type: "result", is_error: true }));
    expect(parsed.errorMessage).toBeNull();
    expect(parsed.resultIsError).toBe(true);
  });
});
