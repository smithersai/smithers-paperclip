import { describe, expect, it } from "vitest";
import { detectClaudeLoginRequired, isClaudeMaxTurnsResult } from "./parse.js";

const toolOutput = JSON.stringify({
  type: "user",
  message: {
    content: [{ type: "tool_result", content: "401 Unauthorized from https://example.com/api" }],
  },
});

describe("detectClaudeLoginRequired", () => {
  it("ignores conversation output when the run succeeds", () => {
    const parsed = { type: "result", subtype: "success", is_error: false, result: "Fixed the unauthorized response." };
    const stdout = [toolOutput, JSON.stringify(parsed)].join("\n");
    expect(detectClaudeLoginRequired({ parsed, stdout, stderr: "" })).toEqual({
      requiresLogin: false,
      loginUrl: null,
    });
  });

  it("ignores tool output when the run fails for another reason", () => {
    const parsed = { type: "result", subtype: "error_max_turns", is_error: true };
    const stdout = [toolOutput, JSON.stringify(parsed)].join("\n");
    expect(detectClaudeLoginRequired({ parsed, stdout, stderr: "" })).toEqual({
      requiresLogin: false,
      loginUrl: null,
    });
  });

  it("detects a genuine login failure reported as an error result", () => {
    const parsed = { type: "result", subtype: "success", is_error: true, result: "Not logged in" };
    expect(
      detectClaudeLoginRequired({ parsed, stdout: JSON.stringify(parsed), stderr: "" }).requiresLogin,
    ).toBe(true);
  });

  it("still extracts the URL from plain login output", () => {
    const stdout = "Please log in at https://claude.ai/login";
    expect(detectClaudeLoginRequired({ parsed: null, stdout, stderr: "" })).toEqual({
      requiresLogin: true,
      loginUrl: "https://claude.ai/login",
    });
  });
});

describe("isClaudeMaxTurnsResult", () => {
  it("ignores max-turns wording in a successful answer", () => {
    expect(isClaudeMaxTurnsResult({ subtype: "success", result: "Set maximum turns to 10" })).toBe(false);
  });

  it("detects max-turns failures", () => {
    expect(isClaudeMaxTurnsResult({ subtype: "error_max_turns" })).toBe(true);
    expect(isClaudeMaxTurnsResult({ subtype: "error", result: "Reached max turns" })).toBe(true);
  });
});
