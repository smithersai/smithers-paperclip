import { describe, expect, it } from "vitest";
import { parseOpenCodeJsonl, isOpenCodeUnknownSessionError } from "./parse.js";

describe("parseOpenCodeJsonl", () => {
  it("parses assistant text, usage, cost, and errors", () => {
    const stdout = [
      JSON.stringify({
        type: "text",
        sessionID: "session_123",
        part: { text: "Hello from OpenCode" },
      }),
      JSON.stringify({
        type: "step_finish",
        sessionID: "session_123",
        part: {
          reason: "done",
          cost: 0.0025,
          tokens: {
            input: 120,
            output: 40,
            reasoning: 10,
            cache: { read: 20, write: 0 },
          },
        },
      }),
      JSON.stringify({
        type: "error",
        sessionID: "session_123",
        error: { message: "model unavailable" },
      }),
    ].join("\n");

    const parsed = parseOpenCodeJsonl(stdout);
    expect(parsed.sessionId).toBe("session_123");
    expect(parsed.summary).toBe("Hello from OpenCode");
    expect(parsed.usage).toEqual({
      inputTokens: 120,
      cachedInputTokens: 20,
      outputTokens: 50,
    });
    expect(parsed.costUsd).toBeCloseTo(0.0025, 6);
    expect(parsed.errorMessage).toContain("model unavailable");
  });

  it("keeps the latest non-empty session ID and joins trimmed text across a CRLF stream", () => {
    const stdout = [
      JSON.stringify({ type: "text", sessionID: " session_first ", part: { text: " first " } }),
      "not valid JSON",
      JSON.stringify({ type: "text", sessionID: " session_latest ", part: { text: " second " } }),
      JSON.stringify({ type: "text", sessionID: "   ", part: { text: "   " } }),
      JSON.stringify({ type: "text", part: { text: " third " } }),
    ].join("\r\n");

    const parsed = parseOpenCodeJsonl(stdout);
    expect(parsed.sessionId).toBe("session_latest");
    expect(parsed.summary).toBe("first\n\nsecond\n\nthird");
  });

  it("does not treat recovered tool failures as run errors", () => {
    const stdout = [
      JSON.stringify({
        type: "tool_use",
        part: { state: { status: "error", error: "tool failed" } },
      }),
      JSON.stringify({ type: "text", part: { text: "Recovered successfully" } }),
    ].join("\n");

    const parsed = parseOpenCodeJsonl(stdout);
    expect(parsed.summary).toBe("Recovered successfully");
    expect(parsed.errorMessage).toBeNull();
  });

  it("detects unknown session errors", () => {
    expect(isOpenCodeUnknownSessionError("Session not found: s_123", "")).toBe(true);
    expect(isOpenCodeUnknownSessionError("", "unknown session id")).toBe(true);
    expect(isOpenCodeUnknownSessionError("all good", "")).toBe(false);
  });
});

describe("parseOpenCodeJsonl cumulative accounting", () => {
  it("counts only finished steps when unrelated events and malformed lines are interleaved", () => {
    const part = { tokens: { input: 8, output: 3, reasoning: 2, cache: { read: 1 } }, cost: 0.004 };
    const lines = [
      JSON.stringify({ type: "text", part: { text: "first" } }),
      JSON.stringify({ type: "step_finish", part }),
      JSON.stringify({ type: "text", part: { text: "second" } }),
      JSON.stringify({ type: "step_finish", part }),
    ];
    const noise = ["{", "null", "[]", JSON.stringify({ type: "step_start", part })];
    for (const line of noise) {
      for (let index = 0; index <= lines.length; index++) {
        const input = [...lines.slice(0, index), line, ...lines.slice(index)];
        const parsed = parseOpenCodeJsonl(input.join("\r\n"));
        expect(parsed.summary).toBe("first\n\nsecond");
        expect(parsed.usage).toEqual({ inputTokens: 16, cachedInputTokens: 2, outputTokens: 10 });
        expect(parsed.costUsd).toBeCloseTo(0.008, 6);
      }
    }
  });

  it("accumulates usage and cost across multiple finished steps", () => {
    const stdout = [
      JSON.stringify({
        type: "step_finish",
        part: {
          tokens: { input: 10, output: 4, reasoning: 2, cache: { read: 3 } },
          cost: 0.001,
        },
      }),
      "not valid JSON",
      JSON.stringify({
        type: "step_finish",
        part: {
          tokens: { input: 20, output: 5, reasoning: 1, cache: { read: 7 } },
          cost: 0.002,
        },
      }),
    ].join("\n");

    const parsed = parseOpenCodeJsonl(stdout);
    expect(parsed.usage).toEqual({
      inputTokens: 30,
      cachedInputTokens: 10,
      outputTokens: 12,
    });
    expect(parsed.costUsd).toBeCloseTo(0.003, 6);
  });
});

describe("parseOpenCodeJsonl error handling", () => {
  it("uses the nested error message when the top-level message is blank", () => {
    const stdout = JSON.stringify({
      type: "error",
      error: {
        message: "   ",
        data: { message: "  model unavailable  " },
        name: "ProviderError",
      },
    });

    expect(parseOpenCodeJsonl(stdout).errorMessage).toBe("model unavailable");
  });
});

describe("OpenCode retry diagnostics", () => {
  it("ignores model output and recovered tool errors when deciding whether to rerun a prompt", () => {
    const transcript = [
      { type: "text", part: { text: "Session not found: example" } },
      { type: "tool_use", part: { state: { status: "error", error: "unknown session id" } } },
      { type: "error", error: { message: "model unavailable" } },
    ].map((event) => JSON.stringify(event)).join("\n");
    expect(isOpenCodeUnknownSessionError(transcript, "")).toBe(false);
    expect(isOpenCodeUnknownSessionError(transcript, "unknown session id")).toBe(true);
    const terminal = JSON.stringify({ type: "error", error: { data: { message: "Session not found: example" } } });
    expect(isOpenCodeUnknownSessionError(transcript + "\n" + terminal, "")).toBe(true);
  });

  it("does not rerun for unrelated missing resources", () => {
    const terminal = JSON.stringify({ type: "error", error: { name: "NotFoundError", message: "model not found" } });
    expect(isOpenCodeUnknownSessionError(terminal, "")).toBe(false);
    expect(isOpenCodeUnknownSessionError("", "session middleware not found")).toBe(false);
    expect(isOpenCodeUnknownSessionError("", "no session limits configured")).toBe(false);
    expect(isOpenCodeUnknownSessionError("", "Session ses_123 not found")).toBe(true);
  });
});
