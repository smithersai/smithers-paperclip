import { describe, expect, it } from "vitest";
import {
  buildAgentMentionHref,
  buildProjectMentionHref,
  buildSkillMentionHref,
  extractAgentMentionIds,
  extractProjectMentionIds,
  extractSkillMentionIds,
  parseAgentMentionHref,
  parseProjectMentionHref,
  parseSkillMentionHref,
} from "./project-mentions.js";

describe("project-mentions", () => {
  it("round-trips project mentions with color metadata", () => {
    const href = buildProjectMentionHref("project-123", "#336699");
    expect(parseProjectMentionHref(href)).toEqual({
      projectId: "project-123",
      color: "#336699",
    });
    expect(extractProjectMentionIds(`[@Paperclip App](${href})`)).toEqual(["project-123"]);
  });

  it("round-trips agent mentions with icon metadata", () => {
    const href = buildAgentMentionHref("agent-123", "code");
    expect(parseAgentMentionHref(href)).toEqual({
      agentId: "agent-123",
      icon: "code",
    });
    expect(extractAgentMentionIds(`[@CodexCoder](${href})`)).toEqual(["agent-123"]);
  });

  it("round-trips skill mentions with slug metadata", () => {
    const href = buildSkillMentionHref("skill-123", "release-changelog");
    expect(parseSkillMentionHref(href)).toEqual({
      skillId: "skill-123",
      slug: "release-changelog",
    });
    expect(extractSkillMentionIds(`[/release-changelog](${href})`)).toEqual(["skill-123"]);
  });
});

describe.each([
  ["project", extractProjectMentionIds],
  ["agent", extractAgentMentionIds],
  ["skill", extractSkillMentionIds],
] as const)("%s mention extraction", (scheme, extract) => {
  it("recognizes nested and escaped brackets and keeps first-seen order", () => {
    const text = [
      `[@App [beta [one]]](${scheme}://first)`,
      String.raw`[@App \[beta\]](${scheme}://second)`,
      `[Duplicate](${scheme}://first)`,
      `[Last](${scheme}://last)`,
    ].join(" ");
    expect(extract(text)).toEqual(["first", "second", "last"]);
  });

  it("ignores escaped openers and unmatched closing brackets", () => {
    const text = String.raw`\[plain](${scheme}://plain) ](${scheme}://none) [ok](${scheme}://real)`;
    expect(extract(text)).toEqual(["real"]);
  });

  it("keeps an inner link when an outer label is incomplete", () => {
    expect(extract(`[unfinished [ok](${scheme}://real)`)).toEqual(["real"]);
  });
});
