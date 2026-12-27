import { describe, expect, it } from "vitest";
import { parseClaudeCliUsageText } from "./quota.js";

describe("parseClaudeCliUsageText", () => {
  it("does not infer usage from a reset detail alone", () => {
    const [window] = parseClaudeCliUsageText("Current session\nResets in 2 hours (20%)");
    expect(window?.usedPercent).toBeNull();
    expect(window?.detail).toBe("Resets in 2 hours (20%)");
  });

  it("uses the usage percentage when a reset detail also contains a percentage", () => {
    const windows = parseClaudeCliUsageText(
      [
        "Current session",
        "Resets in 2 hours (20%)",
        "40% used",
        "Current week (all models)",
        "Resets in 3 days",
        "10% used",
      ].join("\n"),
    );

    expect(windows).toEqual([
      {
        label: "Current session",
        usedPercent: 40,
        resetsAt: null,
        valueLabel: null,
        detail: "Resets in 2 hours (20%)",
      },
      {
        label: "Current week (all models)",
        usedPercent: 10,
        resetsAt: null,
        valueLabel: null,
        detail: "Resets in 3 days",
      },
    ]);
  });
});
