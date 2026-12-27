import { describe, expect, it } from "vitest";
import { inferOpenAiCompatibleBiller } from "./billing.js";

describe("inferOpenAiCompatibleBiller", () => {
  it("returns openrouter when OPENROUTER_API_KEY is present", () => {
    expect(
      inferOpenAiCompatibleBiller({ OPENROUTER_API_KEY: "sk-or-123" }, "openai"),
    ).toBe("openrouter");
  });

  it("returns openrouter when OPENAI_BASE_URL points at OpenRouter", () => {
    expect(
      inferOpenAiCompatibleBiller(
        { OPENAI_BASE_URL: "https://openrouter.ai/api/v1" },
        "openai",
      ),
    ).toBe("openrouter");
  });

  it("returns fallback when no OpenRouter markers are present", () => {
    expect(
      inferOpenAiCompatibleBiller(
        { OPENAI_BASE_URL: "https://api.openai.com/v1" },
        "openai",
      ),
    ).toBe("openai");
  });

  it("falls through whitespace-only values to OPENAI_API_BASE", () => {
    expect(
      inferOpenAiCompatibleBiller({
        OPENROUTER_API_KEY: " ",
        OPENAI_BASE_URL: " ",
        OPENAI_API_BASE: "https://openrouter.ai/api/v1",
      }),
    ).toBe("openrouter");
  });

  it("prefers OPENAI_BASE_URL and preserves an explicit null fallback", () => {
    expect(
      inferOpenAiCompatibleBiller(
        {
          OPENAI_BASE_URL: "https://api.openai.com/v1",
          OPENAI_API_BASE_URL: "https://openrouter.ai/api/v1",
        },
        null,
      ),
    ).toBeNull();
  });
});
