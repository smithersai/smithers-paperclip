import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { printCodexStreamEvent } from "./format-event.js";

describe("printCodexStreamEvent", () => {
  let lines: string[] = [];

  beforeEach(() => {
    lines = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.join(" "));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prints a JSON null line as raw text", () => {
    printCodexStreamEvent("null", false);

    expect(lines).toEqual(["null"]);
  });

  it("prints failed tool_use completions as error results", () => {
    printCodexStreamEvent(
      JSON.stringify({
        type: "item.completed",
        item: {
          type: "tool_use",
          name: "write_file",
          status: "error",
          error: { message: "permission denied" },
        },
      }),
      false,
    );

    const output = lines.join("\n");
    expect(output).toContain("tool_result: write_file (error)");
    expect(output).toContain("permission denied");
    expect(output).not.toContain("tool_call");
  });
});
