import { stripVTControlCharacters } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { printOpenCodeStreamEvent } from "../src/cli/format-event.js";
import { parseOpenCodeJsonl } from "../src/server/parse.js";
import { parseOpenCodeStdoutLine } from "../src/ui/parse-stdout.js";

function cliText(line: string): string {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    printOpenCodeStreamEvent(line, false);
    return stripVTControlCharacters(log.mock.calls.flat().join("\n"));
  } finally {
    log.mockRestore();
  }
}

const failedTool = JSON.stringify({
  type: "tool_use",
  part: { tool: "read", callID: "abc", state: { status: "error", error: "missing file" } },
});

describe("OpenCode stream diagnostics", () => {
  it("keeps a recovered tool failure in the transcript without failing the run", () => {
    const stdout = [
      failedTool,
      JSON.stringify({ type: "text", part: { text: "Found a different file." } }),
      JSON.stringify({ type: "step_finish", part: { reason: "stop", tokens: { input: 12 } } }),
    ].join("\n");
    expect(parseOpenCodeJsonl(stdout)).toMatchObject({
      errorMessage: null,
      summary: "Found a different file.",
      usage: { inputTokens: 12 },
    });
    expect(parseOpenCodeStdoutLine(failedTool, "now")[1]).toMatchObject({
      kind: "tool_result",
      toolUseId: "abc",
      isError: true,
      content: expect.stringContaining("missing file"),
    });
    expect(cliText(failedTool)).toContain("missing file");
  });

  it("reports terminal errors independently of failed tool calls", () => {
    const line = JSON.stringify({ type: "error", error: { message: "run failed" } });
    expect(parseOpenCodeJsonl([failedTool, line, failedTool].join("\n")).errorMessage).toBe("run failed");
  });

  it.each([
    [{ message: "  ", data: { message: "  model unavailable  " }, name: "ProviderError" }, "model unavailable"],
    [{ code: "ERR_RUN" }, "ERR_RUN"],
    [{ detail: { failures: 2 } }, '{"detail":{"failures":2}}'],
    [" ", "OpenCode error"],
  ] as const)("shows the same terminal diagnostic for %j", (error, expected) => {
    const line = JSON.stringify({ type: "error", error });
    expect(parseOpenCodeJsonl(line).errorMessage).toBe(expected);
    expect(parseOpenCodeStdoutLine(line, "now")).toEqual([{ kind: "stderr", ts: "now", text: expected }]);
    expect(cliText(line)).toBe(`error: ${expected}`);
  });

  it("keeps nested metadata readable on completed tools", () => {
    const state = { status: "completed", output: "done", metadata: { diagnostics: { a: 1 } } };
    const line = JSON.stringify({ type: "tool_use", part: { tool: "edit", state } });
    expect(parseOpenCodeStdoutLine(line, "now")[1]).toMatchObject({
      isError: false,
      content: 'status: completed\ndiagnostics: {"a":1}\n\ndone',
    });
    expect(cliText(line)).toContain('status=completed diagnostics={"a":1}\ndone');
  });

  it("renders structured tool errors, nested metadata and scalar fields in both displays", () => {
    const state = {
      status: "error",
      error: { data: { message: "invalid edit" } },
      metadata: { diagnostics: { a: 1 }, lines: [3, 4], count: 0, final: false, skip: null },
    };
    const line = JSON.stringify({ type: "tool_use", part: { tool: "edit", state } });
    expect(parseOpenCodeStdoutLine(line, "now")[1]).toMatchObject({
      isError: true,
      content: 'status: error\ndiagnostics: {"a":1}\nlines: [3,4]\ncount: 0\nfinal: false\n\ninvalid edit',
    });
    expect(cliText(line)).toContain('status=error diagnostics={"a":1} lines=[3,4] count=0 final=false\ninvalid edit');
  });
});
