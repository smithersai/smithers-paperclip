import { describe, expect, it } from "vitest";
import { isBedrockModelId } from "./models.js";

describe("isBedrockModelId", () => {
  it.each([
    ["us.anthropic.claude-opus-4-6-v1", true],
    ["us-gov.anthropic.claude-sonnet-4-5-20250929-v1:0", true],
    ["anthropic.claude-sonnet-4-5-20250929-v1:0", true],
    ["arn:aws:bedrock:us-east-1:123456789012:inference-profile/example", true],
    ["arn:aws-us-gov:bedrock:us-gov-west-1:123456789012:inference-profile/example", true],
    ["claude-opus-4-6", false],
  ])("classifies %s as %s", (model, expected) => {
    expect(isBedrockModelId(model)).toBe(expected);
  });
});
