import { describe, expect, it } from "vitest";
import { isCodexUnknownSessionError, parseCodexJsonl } from "./parse.js";

describe("parseCodexJsonl", () => {
  it("captures session id, assistant summary, usage, and error message", () => {
    const stdout = [
      JSON.stringify({ type: "thread.started", thread_id: "thread_123" }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "Recovered response" },
      }),
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 4 },
      }),
      JSON.stringify({ type: "turn.failed", error: { message: "resume failed" } }),
    ].join("\n");

    expect(parseCodexJsonl(stdout)).toEqual({
      sessionId: "thread_123",
      summary: "Recovered response",
      usage: {
        inputTokens: 10,
        cachedInputTokens: 2,
        outputTokens: 4,
      },
      errorMessage: "resume failed",
    });
  });

  it("ignores blank replacement IDs without discarding a valid thread", () => {
    const blank = JSON.stringify({ type: "thread.started", thread_id: "   " });
    const started = JSON.stringify({ type: "thread.started", thread_id: "thread_1" });
    expect(parseCodexJsonl(blank).sessionId).toBeNull();
    expect(parseCodexJsonl([started, blank].join("\n")).sessionId).toBe("thread_1");
  });

  it("joins completed assistant messages in event order and skips other item types", () => {
    const stdout = [
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "First response" },
      }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "reasoning", text: "Internal reasoning" },
      }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "Second response" },
      }),
    ].join("\n");

    expect(parseCodexJsonl(stdout).summary).toBe("First response\n\nSecond response");
  });
});

describe("isCodexUnknownSessionError", () => {
  it("detects the current missing-rollout thread error", () => {
    expect(
      isCodexUnknownSessionError(
        "",
        "Error: thread/resume: thread/resume failed: no rollout found for thread id d448e715-7607-4bcc-91fc-7a3c0c5a9632",
      ),
    ).toBe(true);
  });

  it("still detects existing stale-session wordings", () => {
    expect(isCodexUnknownSessionError("unknown thread id", "")).toBe(true);
    expect(isCodexUnknownSessionError("", "state db missing rollout path for thread abc")).toBe(true);
  });

  it("does not classify unrelated Codex failures as stale sessions", () => {
    expect(isCodexUnknownSessionError("", "model overloaded")).toBe(false);
  });

  it("ignores stale-session wording inside command output and assistant text", () => {
    const stdout = [
      JSON.stringify({
        type: "item.completed",
        item: { type: "command_execution", aggregated_output: "session abc not found" },
      }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "thread abc not found" } }),
      JSON.stringify({ type: "turn.failed", error: { message: "model overloaded" } }),
    ].join("\n");

    expect(isCodexUnknownSessionError(stdout, "")).toBe(false);
  });

  it("detects stale sessions reported through JSONL error events", () => {
    const error = JSON.stringify({ type: "error", message: "no rollout found for thread id abc" });
    const failed = JSON.stringify({ type: "turn.failed", error: { message: "session abc not found" } });

    expect(isCodexUnknownSessionError(error, "")).toBe(true);
    expect(isCodexUnknownSessionError(failed, "")).toBe(true);
  });
});

it("preserves omitted token counts when a later turn reports zero output tokens", () => {
  const stdout = [
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 4 },
    }),
    JSON.stringify({
      type: "turn.completed",
      usage: { output_tokens: 0 },
    }),
  ].join("\n");

  expect(parseCodexJsonl(stdout).usage).toEqual({
    inputTokens: 10,
    cachedInputTokens: 2,
    outputTokens: 0,
  });
});
