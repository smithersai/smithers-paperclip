import { describe, expect, it } from "vitest";
import { parseClaudeCliUsageText } from "./quota.js";

// Integer thresholds between consecutive display values. A tie goes to the
// higher value, and the two outer bins include all out-of-range measurements.
function nearestPercent(tenths: number): number {
  for (let percent = 0; percent < 100; percent++) {
    if (tenths < 10 * percent + 5) return percent;
  }
  return 100;
}

describe("parseClaudeCliUsageText", () => {
  it("rounds consumption after converting each remaining percentage to usage", () => {
    // Every tenth of a percent from 0.0 through 101.0 in all four sections.
    for (let tenths = 0; tenths <= 1010; tenths++) {
      const value = (tenths / 10).toFixed(1);
      const panel = [
        "Current session",
        `${value}% used`,
        "Current week (all models)",
        `${value}% remaining`,
        "Current week (Sonnet)",
        `${value}% left`,
        "Current week (Opus)",
        `${value}% available`,
      ].join("\n");
      const windows = parseClaudeCliUsageText(panel);
      const fromRemaining = nearestPercent(1000 - tenths);
      expect(windows.map((window) => window.usedPercent), panel).toStrictEqual([
        nearestPercent(tenths),
        fromRemaining,
        fromRemaining,
        fromRemaining,
      ]);
    }
  });

  it("reads only the latest usage panel and stops at dismissal", () => {
    const output = [
      "Settings: Usage",
      "Current session",
      "90% used",
      "Settings: Usage",
      "\u001b[1mCurrent session\u001b[0m",
      "0% used",
      "Warning threshold: 80%",
      "ResetsJan2at3pm(UTC)",
      "Current week (Sonnet)",
      "Current week (Opus)",
      "12% LEFT",
      "Extra usage",
      "Extra usage not enabled",
      "Status dialog dismissed",
      "Current session",
      "99% used",
      "Failed to load usage data",
    ].join("\r\n");
    const empty = { resetsAt: null, valueLabel: null, detail: null, usedPercent: null };
    expect(parseClaudeCliUsageText(output)).toStrictEqual([
      { ...empty, label: "Current session", usedPercent: 0, detail: "Resets Jan 2 at 3pm (UTC)" },
      { ...empty, label: "Current week (Sonnet only)" },
      { ...empty, label: "Current week (Opus only)", usedPercent: 88 },
      { ...empty, label: "Extra usage", detail: "Extra usage not enabled • /extra-usage to enable" },
    ]);
  });

  it("rejects a partial redraw instead of returning stale session usage", () => {
    const output = [
      "Settings: Usage",
      "Current session",
      "90% used",
      "Settings: Usage",
      "Loading usage",
      "Current week (all models)",
      "5% used",
    ].join("\n");
    expect(() => parseClaudeCliUsageText(output)).toThrow("Could not parse Claude CLI usage output.");
  });

  it("reports a load failure in the active panel even if usage numbers are visible", () => {
    const output = "Settings: Usage\nCurrent session\n55% used\nFailed to load usage data";
    expect(() => parseClaudeCliUsageText(output)).toThrow("Claude CLI could not load usage data");
  });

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
