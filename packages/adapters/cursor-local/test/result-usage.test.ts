import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { printCursorStreamEvent } from "../src/cli/index.js";
import { parseCursorStdoutLine } from "../src/ui/index.js";

// Build every subset from lowest to highest priority. Adding a field sets
// the expected value by construction, without parsing the resulting event.
function aliasCases(aliases: Record<string, number>) {
  const cases: { fields: Record<string, number>; value: number }[] = [{ fields: {}, value: 0 }];
  for (const [key, value] of Object.entries(aliases)) {
    cases.push(...cases.map(({ fields }) => ({ fields: { ...fields, [key]: value }, value })));
  }
  return cases;
}

function checkUsage(
  line: string,
  expected: { inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number },
) {
  const ts = "2026-01-01T00:00:00.000Z";
  expect(parseCursorStdoutLine(line, ts), line).toMatchObject([{ kind: "result", ts, ...expected }]);

  const log = vi.mocked(console.log);
  log.mockClear();
  printCursorStreamEvent(line, false);
  const tokenLines = log.mock.calls
    .map(([text]) => stripVTControlCharacters(text))
    .filter((text) => text.startsWith("tokens:"));
  const { inputTokens, outputTokens, cachedTokens, costUsd } = expected;
  expect(tokenLines, line).toEqual([
    `tokens: in=${inputTokens} out=${outputTokens} cached=${cachedTokens} cost=$${costUsd.toFixed(6)}`,
  ]);
}

describe("Cursor result accounting in the transcript and CLI", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("resolves each metric independently across all 2^10 alias subsets", () => {
    const inputs = aliasCases({ inputTokens: 102, input_tokens: 101 });
    const outputs = aliasCases({ outputTokens: 21, output_tokens: 22 });
    const cached = aliasCases({ cache_read_input_tokens: 31, cachedInputTokens: 33, cached_input_tokens: 32 });
    const costs = aliasCases({ cost: 0.25, cost_usd: 0.5, total_cost_usd: 0.125 });
    const lines = new Set<string>();

    for (const input of inputs) {
      for (const output of outputs) {
        for (const cache of cached) {
          for (const cost of costs) {
            const usage = { ...input.fields, ...output.fields, ...cache.fields };
            const line = JSON.stringify({ type: "result", usage, ...cost.fields });
            lines.add(line);
            checkUsage(line, {
              inputTokens: input.value,
              outputTokens: output.value,
              cachedTokens: cache.value,
              costUsd: cost.value,
            });
          }
        }
      }
    }
    expect(lines.size).toBe(2 ** 10);
  });

  it("honors explicit zeroes while falling through non-numeric aliases", () => {
    const event = {
      type: "result",
      usage: {
        input_tokens: 0,
        inputTokens: 99,
        output_tokens: "77",
        outputTokens: 7,
        cached_input_tokens: null,
        cachedInputTokens: 0,
        cache_read_input_tokens: 8,
      },
      total_cost_usd: false,
      cost_usd: 0,
      cost: 4,
    };
    checkUsage(`STDOUT= ${JSON.stringify(event)}\r\n`, {
      inputTokens: 0,
      outputTokens: 7,
      cachedTokens: 0,
      costUsd: 0,
    });
  });

  it("skips overflowed numbers and invalid alternatives down to the last alias", () => {
    // JSON.stringify would turn the overflowing number into null.
    const line =
      '{"type":"result","usage":{"input_tokens":1e309,"inputTokens":9,"outputTokens":true,' +
      '"cached_input_tokens":"6","cachedInputTokens":false,"cache_read_input_tokens":3},' +
      '"total_cost_usd":1e309,"cost_usd":"1","cost":0.75}';
    checkUsage(line, {
      inputTokens: 9,
      outputTokens: 0,
      cachedTokens: 3,
      costUsd: 0.75,
    });
  });

  it("reports nested legacy step usage without rounding the transcript cost", () => {
    const part = { tokens: { input: 23, output: 5, cache: { read: 17 } }, cost: 0.0000009 };
    checkUsage(JSON.stringify({ type: "step_finish", part }), {
      inputTokens: 23,
      outputTokens: 5,
      cachedTokens: 17,
      costUsd: 0.0000009,
    });
  });
});
