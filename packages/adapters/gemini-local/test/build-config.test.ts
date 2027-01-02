import { describe, expect, it } from "vitest";
import { buildGeminiLocalConfig } from "../src/ui/build-config.js";

// Supply just the relevant form fields and allow malformed bindings at the input boundary.
function build(values: Record<string, unknown>) {
  return buildGeminiLocalConfig({ envVars: "", ...values } as Parameters<typeof buildGeminiLocalConfig>[0]);
}

const plain = (value: string) => ({ type: "plain", value });

function bindings(key: string) {
  const pinned = { type: "secret_ref", secretId: `fixture-${key}`, version: 2 };
  return [
    { raw: {}, expected: {} },
    { raw: { [key]: "" }, expected: { [key]: plain("") } },
    { raw: { [key]: plain("typed") }, expected: { [key]: plain("typed") } },
    { raw: { [key]: pinned }, expected: { [key]: { ...pinned } } },
    { raw: { [key]: { type: "plain", value: 7 } }, expected: {} },
  ];
}

describe("Gemini local configuration", () => {
  it("merges two legacy lines and two structured bindings independently for all 625 combinations", () => {
    expect.assertions(625);
    const lines = [
      { text: "# ignored", expected: {} },
      { text: "A=one", expected: { A: plain("one") } },
      { text: "A=two", expected: { A: plain("two") } },
      { text: "B=three", expected: { B: plain("three") } },
      { text: "B=", expected: { B: plain("") } },
    ];
    // Overlay the already decoded fixtures in priority order. Invalid bindings
    // contribute nothing, so they cannot erase a valid legacy assignment.
    for (const first of lines) {
      for (const last of lines) {
        for (const a of bindings("A")) {
          for (const b of bindings("B")) {
            const input = {
              envVars: [first.text, last.text].join("\r\n"),
              envBindings: { ...a.raw, ...b.raw },
            };
            const expected = { ...first.expected, ...last.expected, ...a.expected, ...b.expected };
            const config = build(input);
            if (Object.keys(expected).length) {
              expect(config.env, JSON.stringify(input)).toStrictEqual(expected);
            } else {
              expect(Object.hasOwn(config, "env"), JSON.stringify(input)).toBe(false);
            }
          }
        }
      }
    }
  });

  it("keeps valid names, embedded equals and explicit reference versions", () => {
    expect(
      build({
        envVars: "  # comment\n =missing\n9BAD=value\nNO-VAR=x\nmissingEquals\n _A2 =a=b=c  \nRef=old",
        envBindings: {
          "bad key": "ignored",
          Ref: { type: "secret_ref", secretId: "sample", version: "latest", value: "unused" },
          Other: { type: "secret_ref", secretId: "other", version: "2" },
          Raw: "  keep spaces  ",
        },
      }).env,
    ).toStrictEqual({
      _A2: plain("a=b=c"),
      Ref: { type: "secret_ref", secretId: "sample", version: "latest" },
      Other: { type: "secret_ref", secretId: "other" },
      Raw: plain("  keep spaces  "),
    });
  });

  it("defaults the model and sandbox and maps explicit launch options", () => {
    expect(build({ model: "", envBindings: [] })).toStrictEqual({
      model: "auto",
      timeoutSec: 0,
      graceSec: 15,
      sandbox: true,
    });
    expect(
      build({
        cwd: "/workspace",
        instructionsFilePath: "guide.md",
        promptTemplate: "regular",
        bootstrapPrompt: "first run",
        model: "custom",
        command: "gemini-test",
        extraArgs: " , --flag, , --name=two words, --flag, ",
        dangerouslyBypassSandbox: true,
      }),
    ).toStrictEqual({
      cwd: "/workspace",
      instructionsFilePath: "guide.md",
      promptTemplate: "regular",
      bootstrapPromptTemplate: "first run",
      model: "custom",
      command: "gemini-test",
      extraArgs: ["--flag", "--name=two words", "--flag"],
      sandbox: false,
      timeoutSec: 0,
      graceSec: 15,
    });
  });
});
