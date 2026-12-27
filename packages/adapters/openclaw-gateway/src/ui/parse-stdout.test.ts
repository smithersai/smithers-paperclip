import { describe, expect, it } from "vitest";
import { parseOpenClawGatewayStdoutLine } from "./parse-stdout.js";

describe("parseOpenClawGatewayStdoutLine", () => {
  it("ignores recognized gateway event lines with malformed JSON data", () => {
    expect(
      parseOpenClawGatewayStdoutLine(
        "[openclaw-gateway:event] run=run-123 stream=assistant data={invalid",
        "2026-12-26T00:00:00.000Z",
      ),
    ).toEqual([]);
  });

  it("preserves stderr-prefixed event lines as stderr transcript entries", () => {
    expect(
      parseOpenClawGatewayStdoutLine(
        "stderr: [openclaw-gateway:event] run=run-123 stream=assistant data={\"delta\":\"hello\"}",
        "2026-12-26T00:00:00.000Z",
      ),
    ).toEqual([
      {
        kind: "stderr",
        ts: "2026-12-26T00:00:00.000Z",
        text: "[openclaw-gateway:event] run=run-123 stream=assistant data={\"delta\":\"hello\"}",
      },
    ]);
  });
});
