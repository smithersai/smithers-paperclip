import { expect, it } from "vitest";
import { parseCursorStdoutLine } from "./parse-stdout.js";

const ts = "2026-01-01T00:00:00.000Z";

it("gives legacy tool calls and results the same ID", () => {
  const line = JSON.stringify({
    type: "tool_use",
    part: { callID: "c1", tool: "bash", state: { status: "completed", input: { command: "ls" }, output: "ok" } },
  });
  expect(parseCursorStdoutLine(line, ts)).toMatchObject([
    { kind: "tool_call", toolUseId: "c1" },
    { kind: "tool_result", toolUseId: "c1" },
  ]);
});

it("renders the same compact shell transcript for standalone and embedded tool events", () => {
  const args = { command: "make check", cwd: "/work", timeout: 30 };
  const result = { success: { exitCode: 2, stdout: "  \n", stderr: " check failed\n" } };
  const started = {
    type: "tool_call",
    subtype: "started",
    callId: "build",
    toolCall: { shellToolCall: { args } },
  };
  const finished = {
    type: "tool_call",
    subtype: "finished",
    call_id: "build",
    tool_call: { shellToolCall: { status: "Failed", result } },
  };
  const content = [
    { type: "tool_call", name: "shellToolCall", tool_use_id: "build", arguments: args },
    { type: "tool_result", toolUseId: "build", status: "ERROR", output: result },
  ];
  const expected = [
    { kind: "tool_call", ts, name: "shellToolCall", toolUseId: "build", input: { command: "make check" } },
    { kind: "tool_result", ts, toolUseId: "build", content: "exit 2\n<stderr>\ncheck failed", isError: true },
  ];
  const standalone = [started, finished].flatMap((event) => parseCursorStdoutLine(JSON.stringify(event), ts));
  expect(standalone).toEqual(expected);
  expect(parseCursorStdoutLine(JSON.stringify({ type: "assistant", message: { content } }), ts)).toEqual(expected);
});

it("keeps partial output when any completion signal reports a tool failure", () => {
  for (const status of [undefined, "completed", "Error", "FAILED", "Cancelled"]) {
    // Independently toggle the event flag, payload flag and error detail.
    for (let flags = 0; flags < 8; flags++) {
      const line = JSON.stringify({
        type: "tool_call",
        subtype: "complete",
        call_id: "lookup",
        is_error: Boolean(flags & 1),
        tool_call: {
          search: {
            status,
            is_error: Boolean(flags & 2),
            error: flags & 4 ? "interrupted" : undefined,
            result: "first match",
          },
        },
      });
      const clean = flags === 0 && (status === undefined || status === "completed");
      expect(parseCursorStdoutLine(line, ts), line).toEqual([
        { kind: "tool_result", ts, toolUseId: "lookup", content: "first match", isError: !clean },
      ]);
    }
  }
});

it("trims and caps shell stdout and stderr independently at 2,000 characters", () => {
  function samples(char: string) {
    const full = char.repeat(2000);
    return [
      { raw: " \n", shown: "" },
      { raw: char.repeat(1999), shown: char.repeat(1999) },
      { raw: ` ${full}\n`, shown: full },
      { raw: `${full}!`, shown: `${full}\n... (truncated)` },
    ];
  }

  for (const stdout of samples("o")) {
    for (const stderr of samples("e")) {
      const success = { exitCode: 0, stdout: stdout.raw, stderr: stderr.raw };
      const line = JSON.stringify({
        type: "tool_call",
        subtype: "completed",
        id: "test",
        tool_call: { shell: { result: { success } } },
      });
      const content = [
        "exit 0",
        ...(stdout.shown ? ["<stdout>", stdout.shown] : []),
        ...(stderr.shown ? ["<stderr>", stderr.shown] : []),
      ].join("\n");
      const lengths = `trimmed stdout=${stdout.raw.trim().length}, stderr=${stderr.raw.trim().length}`;
      expect(parseCursorStdoutLine(line, ts), lengths).toEqual([
        { kind: "tool_result", ts, toolUseId: "test", content, isError: false },
      ]);
    }
  }
});
