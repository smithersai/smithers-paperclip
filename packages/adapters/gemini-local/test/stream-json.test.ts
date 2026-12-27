import { stripVTControlCharacters } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { printGeminiStreamEvent } from "../src/cli/format-event.js";
import { parseGeminiJsonl } from "../src/server/parse.js";
import { parseGeminiStdoutLine } from "../src/ui/parse-stdout.js";

const ts = "2025-01-01T00:00:00Z";
const lines = (events: unknown[]) => events.map((event) => JSON.stringify(event));
const transcript = (events: unknown[]) => lines(events).flatMap((line) => parseGeminiStdoutLine(line, ts));

function formatted(events: unknown[]) {
  const output: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((text) => output.push(stripVTControlCharacters(text)));
  try {
    for (const line of lines(events)) printGeminiStreamEvent(line, false);
    return output.join("\n");
  } finally {
    log.mockRestore();
  }
}

// Synthetic events following Gemini CLI's stream-json schema.
const delta = (content: string) => ({ type: "message", role: "assistant", content, delta: true });
const user = { type: "message", role: "user", content: "prompt" };
const tool = { type: "tool_use", tool_id: "t1", tool_name: "lookup", parameters: { key: "sample" } };
const response = { type: "tool_result", tool_id: "t1", status: "success", output: "found" };
const stats = { input_tokens: 10, output_tokens: 2, cached: 3, input: 7, total_tokens: 12 };
const result = { type: "result", status: "success", stats: { ...stats, models: { sample: stats } } };

describe("Gemini stream-json", () => {
  it("retains the session and joins deltas around malformed JSONL at every split", () => {
    const text = "answer 🦊 with  spaces";
    for (let split = 0; split <= text.length; split++) {
      const input = [
        "not json",
        ...lines([{ type: "system", session_id: " session-1 " }, delta(text.slice(0, split))]),
        "{broken",
        "[]",
        ...lines([delta(text.slice(split)), result]),
      ].join("\r\n");
      expect(parseGeminiJsonl(input)).toMatchObject({
        sessionId: "session-1",
        summary: text,
        usage: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 3 },
        errorMessage: null,
      });
    }
  });

  it("preserves split words and whitespace and keeps tool-separated replies distinct", () => {
    const events = [user, delta("hel"), delta("lo"), delta(" "), delta("world"), tool, response, delta("done"), result];
    const parsed = parseGeminiJsonl(lines(events).join("\r\n"));
    expect(parsed.summary).toBe("hello world\n\ndone");
    expect(parsed.usage).toEqual({ inputTokens: 10, outputTokens: 2, cachedInputTokens: 3 });
    expect(parsed.errorMessage).toBeNull();
    expect(parsed.resultEvent).toEqual(result);
  });

  it("keeps complete messages separate and counts final aggregate stats once", () => {
    const events = [
      { type: "message", role: "assistant", content: "first" },
      { type: "message", role: "assistant", content: "second" },
      { type: "step_finish", usage: { input_tokens: 4, output_tokens: 1 } },
      result,
    ];
    expect(parseGeminiJsonl(lines(events).join("\n"))).toMatchObject({
      summary: "first\n\nsecond",
      usage: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 3 },
    });
  });

  it("sends deltas and paired tool IDs to the transcript and prints readable events", () => {
    const events = [{ type: "init", model: "sample" }, user, delta("hello"), delta(" "), tool, response, result];
    expect(transcript(events)).toMatchObject([
      { kind: "init", model: "sample" },
      { kind: "user", text: "prompt" },
      { kind: "assistant", text: "hello", delta: true },
      { kind: "assistant", text: " ", delta: true },
      { kind: "tool_call", toolUseId: "t1", name: "lookup", input: tool.parameters },
      { kind: "tool_result", toolUseId: "t1", content: "found", isError: false },
      { kind: "result", inputTokens: 10, outputTokens: 2, cachedTokens: 3, isError: false },
    ]);
    const output = formatted(events);
    for (const text of ["Gemini init", "user: prompt", "hello", "tool_call: lookup", "found", "tokens: in=10 out=2 cached=3"]) {
      expect(output).toContain(text);
    }
    expect(output).not.toContain('"type":');
  });

  it("keeps warnings and recoverable tool failures distinct from a failed run", () => {
    const warning = { type: "error", severity: "warning", message: "retrying" };
    const failedTool = { type: "tool_result", tool_id: "t1", status: "error", error: { message: "no match" } };
    const failure = { type: "result", status: "error", error: { message: "run failed" } };
    expect(parseGeminiJsonl(lines([warning, failedTool, result]).join("\n")).errorMessage).toBeNull();
    expect(parseGeminiJsonl(lines([failure]).join("\n")).errorMessage).toBe("run failed");
    expect(transcript([warning, failedTool, failure])).toMatchObject([
      { kind: "system", text: "warning: retrying" },
      { kind: "tool_result", toolUseId: "t1", content: "no match", isError: true },
      { kind: "result", isError: true, errors: ["run failed"] },
    ]);
    const output = formatted([warning, failedTool, failure]);
    for (const text of ["warning: retrying", "tool_result (error)", "no match", "is_error=true", "run failed"]) {
      expect(output).toContain(text);
    }
  });

  it("passes through non-object and unknown JSON lines", () => {
    const unknown = { type: "future" };
    expect(formatted([null, unknown])).toBe(`null\n${JSON.stringify(unknown)}`);
    expect(transcript([null, unknown])).toEqual([
      { kind: "stdout", ts, text: "null" },
      { kind: "stdout", ts, text: JSON.stringify(unknown) },
    ]);
  });

  it("retains legacy nested assistant messages, question choices and usage formats", () => {
    const content = [
      { type: "text", text: "legacy answer" },
      { type: "question", prompt: "Choose", choices: [{ key: "1", label: "One" }] },
    ];
    const events = [
      { type: "assistant", message: { content } },
      { type: "result", usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2, cachedContentTokenCount: 1 } },
    ];
    expect(parseGeminiJsonl(lines(events).join("\n"))).toMatchObject({
      summary: "legacy answer",
      usage: { inputTokens: 4, outputTokens: 2, cachedInputTokens: 1 },
      question: { prompt: "Choose", choices: [{ key: "1", label: "One" }] },
    });
    expect(transcript(events)).toMatchObject([
      { kind: "assistant", text: "legacy answer" },
      { kind: "result", inputTokens: 4, outputTokens: 2, cachedTokens: 1 },
    ]);
    expect(formatted(events)).toContain("tokens: in=4 out=2 cached=1");
    const legacyError = { type: "result", subtype: "ERROR", error: "legacy failure" };
    expect(parseGeminiJsonl(JSON.stringify(legacyError)).errorMessage).toBe("legacy failure");
  });
});
