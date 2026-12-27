import { describe, expect, it } from "vitest";
import { sessionCodec } from "./index.js";

describe("Gemini session codec", () => {
  it("preserves normalized session metadata through serialization and deserialization", () => {
    const params = {
      sessionId: " session-123 ",
      cwd: " /workspace/project ",
      workspaceId: " workspace-1 ",
      repoUrl: " https://example.test/repo ",
      repoRef: " main ",
    };

    const serialized = sessionCodec.serialize(params);

    expect(serialized).toEqual({
      sessionId: "session-123",
      cwd: "/workspace/project",
      workspaceId: "workspace-1",
      repoUrl: "https://example.test/repo",
      repoRef: "main",
    });
    expect(sessionCodec.deserialize(serialized)).toEqual(serialized);
  });

  it("normalizes supported legacy field aliases and rejects records without a session id", () => {
    expect(
      sessionCodec.deserialize({
        session_id: " legacy-session ",
        workdir: " /workspace/legacy ",
        workspace_id: " workspace-legacy ",
        repo_url: " https://example.test/legacy ",
        repo_ref: " release ",
      }),
    ).toEqual({
      sessionId: "legacy-session",
      cwd: "/workspace/legacy",
      workspaceId: "workspace-legacy",
      repoUrl: "https://example.test/legacy",
      repoRef: "release",
    });
    expect(sessionCodec.serialize({ cwd: "/workspace" })).toBeNull();
  });
});
