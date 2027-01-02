import { describe, expect, it } from "vitest";
import { readGeminiUsage } from "../src/stream-json.js";
import { parseGeminiStdoutLine } from "../src/ui/parse-stdout.js";

const ts = "2025-01-01T00:00:00Z";

describe("Gemini token accounting", () => {
  it("resolves all 1,024 numeric/string alias combinations in both field orders", () => {
    expect.assertions(2 * 1024 * 2);
    // Model the wire formats as overlays, from lowest to highest priority.
    // Every field has its own count so crossing counters or swapping aliases is observable.
    const fields = [
      ["cached", "cachedInputTokens", 1],
      ["promptTokenCount", "inputTokens", 21],
      ["candidatesTokenCount", "outputTokens", 22],
      ["cachedContentTokenCount", "cachedInputTokens", 2],
      ["inputTokens", "inputTokens", 31],
      ["outputTokens", "outputTokens", 32],
      ["cachedInputTokens", "cachedInputTokens", 3],
      ["input_tokens", "inputTokens", 41],
      ["output_tokens", "outputTokens", 42],
      ["cached_input_tokens", "cachedInputTokens", 4],
    ] as const;

    for (let mask = 0; mask < 2 ** fields.length; mask++) {
      const stats: Record<string, number | string> = {};
      const expected = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
      for (const [bit, [alias, counter, value]] of fields.entries()) {
        if (mask & (1 << bit)) {
          stats[alias] = value;
          expected[counter] = value;
        } else {
          stats[alias] = String(value);
        }
      }

      const reversed = Object.fromEntries(Object.entries(stats).reverse());
      for (const report of [stats, reversed]) {
        const event = { type: "result", stats: report };
        const line = JSON.stringify(event);
        expect(readGeminiUsage(event), line).toStrictEqual({
          ...expected,
          aggregate: typeof stats.input_tokens === "number",
        });
        expect(parseGeminiStdoutLine(line, ts), line).toMatchObject([
          {
            kind: "result",
            inputTokens: expected.inputTokens,
            outputTokens: expected.outputTokens,
            cachedTokens: expected.cachedInputTokens,
          },
        ]);
      }
    }
  });

  it("recognizes zero as a final total and ignores non-finite counts", () => {
    const stats = {
      input_tokens: 0,
      inputTokens: 12,
      output_tokens: Infinity,
      outputTokens: 3,
      cached_input_tokens: NaN,
      cached: 0,
    };
    expect(readGeminiUsage({ type: "result", stats })).toStrictEqual({
      aggregate: true,
      inputTokens: 0,
      outputTokens: 3,
      cachedInputTokens: 0,
    });
    expect(readGeminiUsage({ type: "step_finish", stats })).toStrictEqual({
      aggregate: false,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
    });
  });

  it("falls back after numeric overflow without declaring an aggregate or replacing a zero cost", () => {
    // This JSON number overflows when parsed. Stringifying Infinity would produce null.
    const line =
      '{"type":"result","stats":{"input_tokens":1e400,"inputTokens":7,"cached":2},' +
      '"total_cost_usd":0,"cost_usd":1.25,"status":"error","error":{"code":"incomplete"}}';
    expect(readGeminiUsage(JSON.parse(line))).toStrictEqual({
      aggregate: false,
      inputTokens: 7,
      outputTokens: 0,
      cachedInputTokens: 2,
    });
    expect(parseGeminiStdoutLine(line, ts)).toMatchObject([
      {
        kind: "result",
        ts,
        inputTokens: 7,
        outputTokens: 0,
        cachedTokens: 2,
        costUsd: 0,
        isError: true,
        errors: ["incomplete"],
      },
    ]);
  });

  it("uses one usage source without filling missing counters from competing reports", () => {
    const result = {
      type: "result",
      stats: { input_tokens: 100, output_tokens: 80, cached: 40 },
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 30 },
    };
    const usage = { input_tokens: 9, output_tokens: 5, cached: 1 };
    const nested = { ...usage, usageMetadata: { candidatesTokenCount: 2 } };
    expect(readGeminiUsage({ ...result, usage: nested })).toStrictEqual({
      aggregate: false,
      inputTokens: 0,
      outputTokens: 2,
      cachedInputTokens: 0,
    });
    expect(readGeminiUsage({ ...result, usage: { ...usage, usageMetadata: {} } })).toStrictEqual({
      aggregate: false,
      inputTokens: 9,
      outputTokens: 5,
      cachedInputTokens: 1,
    });
    expect(readGeminiUsage({ ...result, usage: [] })).toStrictEqual({
      aggregate: false,
      inputTokens: 50,
      outputTokens: 30,
      cachedInputTokens: 0,
    });
  });
});
