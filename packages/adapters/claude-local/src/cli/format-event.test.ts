import { afterEach, describe, expect, it, vi } from "vitest";
import { printClaudeStreamEvent } from "./format-event.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("printClaudeStreamEvent", () => {
  it.each(["null", "123", "[]"])("prints non-object JSON %s as plain text", (line) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    printClaudeStreamEvent(line, false);
    expect(log.mock.calls).toEqual([[line]]);
  });
});
