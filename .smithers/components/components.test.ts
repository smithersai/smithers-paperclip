import { expect, test } from "bun:test";
import DesignReviewPrompt from "../prompts/frontend-design-review.mdx";
import RefinePrompt from "../prompts/feature-enum-refine.mdx";
import WriteFeaturesPrompt from "../prompts/sync-features-write.mdx";
import { CommandProbe } from "./CommandProbe";
import { FeatureEnum } from "./FeatureEnum";
import { implementOutputSchema, validateOutputSchema } from "./ValidationLoop";
import { WriteAPrd } from "./WriteAPrd";

const agent = {} as any;

// Expands prompt components without running smthrs tasks or agents.
function promptText(node: any): string {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map((child) => promptText(child)).join("");
  if (typeof node !== "object") return String(node);
  if (typeof node.type === "function") return promptText(node.type(node.props));
  return promptText(node.props?.children);
}

function findTask(node: any, id: string): any {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findTask(child, id);
      if (found) return found;
    }
    return undefined;
  }
  if (!node || typeof node !== "object") return undefined;
  return node.props?.id === id ? node : findTask(node.props?.children, id);
}

test("design review prompt contains the diff", () => {
  const text = promptText(DesignReviewPrompt({ diff: "+edited" }));
  expect(text).toContain("```diff\n+edited\n```");
  expect(text).not.toContain("{props.");
});

test("refine prompt contains the current inventory", () => {
  const text = promptText(RefinePrompt({ existingFeatures: { GROUP: ["SENTINEL"] } }));
  expect(text).toContain('"SENTINEL"');
  expect(text).not.toContain("{JSON.");
});

test("features template contains the commit and plain TypeScript", () => {
  const text = promptText(WriteFeaturesPrompt({
    lastCommitHash: "abc123",
    featureGroups: { GROUP: ["SENTINEL"] },
  }));
  expect(text).toContain("Last synced at commit: abc123");
  expect(text).toContain("export const FeatureGroups = {\n");
  expect(text).toContain("satisfies Record<string, readonly string[]>;");
  expect(text).not.toContain("{props.");
  expect(text).not.toContain("{'");
});

test("validation results must state whether they passed", () => {
  expect(validateOutputSchema.safeParse({
    summary: "failed",
    failingSummary: "3 tests failed",
  }).success).toBe(false);
  expect(implementOutputSchema.safeParse({ summary: "done" }).success).toBe(false);
  expect(validateOutputSchema.parse({ summary: "ok", allPassed: true }).allPassed).toBe(true);
});

test("CommandProbe reports present and absent commands", () => {
  const probe = (command: string) =>
    findTask(CommandProbe({ id: "probe", command }), "probe").props.children();
  expect(probe("git")).toEqual({ command: "git", available: true });
  expect(probe("definitely-not-installed")).toEqual({
    command: "definitely-not-installed",
    available: false,
  });
});

test("FeatureEnum passes context to every refinement of an inventory", () => {
  const tree = FeatureEnum({
    idPrefix: "features",
    agent,
    existingFeatures: { A: ["B"] },
    refineIterations: 2,
    additionalContext: "Focus on CLI",
  });
  const first = findTask(tree, "features:refine:1").props.children;
  const second = findTask(tree, "features:refine:2").props.children({
    previous: { featureGroups: { A: ["B"] } },
  });
  expect(promptText(first)).toContain("Focus on CLI");
  expect(promptText(second)).toContain("Focus on CLI");
});

test("WriteAPrd honors interview and exploration options", () => {
  const render = (options: { interviewFirst?: boolean; exploreCodebase?: boolean }) => {
    const tree = WriteAPrd({ idPrefix: "test", context: "SENTINEL", agent, ...options });
    return promptText(findTask(tree, "test:prd").props.children);
  };
  const interaction = /interview|ask the user|check with the\s+user/i;
  const exploration = /explore the|exploring the/i;

  const defaults = render({});
  expect(defaults).toMatch(interaction);
  expect(defaults).toMatch(exploration);

  const neither = render({ interviewFirst: false, exploreCodebase: false });
  expect(neither).toContain("SENTINEL");
  expect(neither).toContain("1. Sketch out the major modules");
  expect(neither).not.toMatch(interaction);
  expect(neither).not.toMatch(exploration);
  expect(render({ exploreCodebase: false })).not.toMatch(exploration);
});
