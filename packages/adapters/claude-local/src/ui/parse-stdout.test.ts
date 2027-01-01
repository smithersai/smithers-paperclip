import { describe, expect, it } from "vitest";
import { parseClaudeStdoutLine } from "./parse-stdout.js";

const ts = "2026-04-02T03:04:05.000Z";

// A block contributes its entry in the indicated role, or nothing in that role.
interface BlockCase {
  block: unknown;
  assistant?: Record<string, unknown>;
  user?: Record<string, unknown>;
}

const alphabet: BlockCase[] = [
  {
    block: { type: "text", text: "first" },
    assistant: { kind: "assistant", ts, text: "first" },
    user: { kind: "user", ts, text: "first" },
  },
  {
    block: { type: "text", text: " second\n" },
    assistant: { kind: "assistant", ts, text: " second\n" },
    user: { kind: "user", ts, text: " second\n" },
  },
  {
    block: { type: "thinking", thinking: "plan" },
    assistant: { kind: "thinking", ts, text: "plan" },
  },
  {
    block: { type: "tool_use", id: "t1", name: "Read", input: { path: "a" } },
    assistant: { kind: "tool_call", ts, name: "Read", toolUseId: "t1", input: { path: "a" } },
  },
  {
    block: { type: "tool_result", tool_use_id: "t1", content: "ok" },
    user: { kind: "tool_result", ts, toolUseId: "t1", content: "ok", isError: false },
  },
  { block: { type: "text", text: "" } },
  { block: { type: "text", text: 42 } },
  { block: { type: "unknown", text: "ignore" } },
  { block: null },
];

function* sequences(maxLength: number): Generator<BlockCase[]> {
  yield [];
  if (maxLength === 0) return;
  for (const prefix of sequences(maxLength - 1)) {
    for (const item of alphabet) yield [...prefix, item];
  }
}

describe("parseClaudeStdoutLine", () => {
  it.each(["assistant", "user"] as const)("preserves all supported %s blocks in order", (role) => {
    // All sequences through length three, including repeated blocks.
    expect.assertions(1 + 9 + 9 ** 2 + 9 ** 3);
    for (const items of sequences(3)) {
      const content = items.map((item) => item.block);
      const line = JSON.stringify({ type: role, message: { content } });
      const entries = items.flatMap((item) => item[role] ?? []);
      expect(parseClaudeStdoutLine(line, ts), line).toStrictEqual(
        entries.length ? entries : [{ kind: "stdout", ts, text: line }],
      );
    }
  });

  it("recognizes session initialization and preserves other system output verbatim", () => {
    const init = JSON.stringify({ type: "system", subtype: "init", model: "m1", session_id: "s1" });
    expect(parseClaudeStdoutLine(init, ts)).toStrictEqual([
      { kind: "init", ts, model: "m1", sessionId: "s1" },
    ]);
    const status = '  { "type": "system", "subtype": "status", "model": "m2" }  ';
    expect(parseClaudeStdoutLine(status, ts)).toStrictEqual([{ kind: "stdout", ts, text: status }]);
  });

  it.each(['  {"type":"result",', ' [ {"type":"result"} ] ', "  plain output  "])(
    "retains the raw line when it cannot decode an event from %s",
    (line) => {
      expect(parseClaudeStdoutLine(line, ts)).toStrictEqual([{ kind: "stdout", ts, text: line }]);
    },
  );

  it("preserves tool IDs when results arrive in reverse call order", () => {
    const calls = [
      { type: "tool_use", id: "a", tool_use_id: "old", name: "Read", input: null },
      { type: "tool_use", tool_use_id: "b", name: "List", input: { limit: 2 } },
    ];
    const results = [
      {
        type: "tool_result",
        tool_use_id: "b",
        is_error: true,
        content: [{ text: "line 1" }, null, { text: 7 }, { text: "" }, { text: "line 3" }],
      },
      { type: "tool_result", tool_use_id: "a", is_error: "false", content: "done" },
    ];
    const lines = [
      JSON.stringify({ type: "assistant", message: { content: calls } }),
      JSON.stringify({ type: "user", message: { content: results } }),
    ];
    expect(lines.flatMap((line) => parseClaudeStdoutLine(line, ts))).toStrictEqual([
      { kind: "tool_call", ts, toolUseId: "a", name: "Read", input: {} },
      { kind: "tool_call", ts, toolUseId: "b", name: "List", input: { limit: 2 } },
      { kind: "tool_result", ts, toolUseId: "b", content: "line 1\n\nline 3", isError: true },
      { kind: "tool_result", ts, toolUseId: "a", content: "done", isError: false },
    ]);
  });

  it("keeps distinct token counts, cost and ordered error details on a terminal result", () => {
    const line = JSON.stringify({
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      result: "partial answer",
      usage: { input_tokens: 13, output_tokens: 7, cache_read_input_tokens: 11 },
      total_cost_usd: 0.0125,
      errors: [
        "first",
        { message: "second", error: "shadowed" },
        { message: "", error: "third", code: "shadowed" },
        { code: "E4" },
        null,
        [],
        5,
        "",
        { detail: "last" },
      ],
    });
    expect(parseClaudeStdoutLine(line, ts)).toStrictEqual([
      {
        kind: "result",
        ts,
        subtype: "error_during_execution",
        isError: true,
        text: "partial answer",
        inputTokens: 13,
        outputTokens: 7,
        cachedTokens: 11,
        costUsd: 0.0125,
        errors: ["first", "second", "third", "E4", '{"detail":"last"}'],
      },
    ]);
  });

  it("defaults malformed fields and numbers that overflow during JSON parsing", () => {
    const line =
      '{"type":"result","is_error":"true","result":{},"errors":"bad",' +
      '"usage":{"input_tokens":"15","output_tokens":1e400,"cache_read_input_tokens":true},' +
      '"total_cost_usd":-1e400}';
    expect(parseClaudeStdoutLine(line, ts)).toStrictEqual([
      {
        kind: "result",
        ts,
        subtype: "",
        isError: false,
        text: "",
        errors: [],
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        costUsd: 0,
      },
    ]);
  });
});
