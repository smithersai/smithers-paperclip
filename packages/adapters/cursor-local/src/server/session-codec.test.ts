import { describe, expect, it } from "vitest";
import { sessionCodec } from "./index.js";

describe("Cursor session codec", () => {
  it("canonicalizes all combinations of legacy session and workspace keys", () => {
    const expected = {
      sessionId: "session",
      cwd: "/project",
      workspaceId: "workspace",
      repoUrl: "https://example.test/project",
      repoRef: "main",
    };
    for (const id of ["sessionId", "session_id", "sessionID"]) {
      for (const dir of ["cwd", "workdir", "folder"]) {
        const record = {
          [id]: " session ",
          [dir]: " /project ",
          workspace_id: " workspace ",
          repo_url: " https://example.test/project ",
          repo_ref: " main ",
        };
        expect(sessionCodec.getDisplayId?.(record)).toBe(expected.sessionId);
        expect(sessionCodec.deserialize(record)).toEqual(expected);
        expect(sessionCodec.serialize(record)).toEqual(expected);
        expect(sessionCodec.deserialize(sessionCodec.serialize(record))).toEqual(expected);
      }
    }
  });

  it("skips blank aliases and rejects a missing id", () => {
    expect(sessionCodec.deserialize({ sessionId: " ", session_id: "legacy" })).toEqual({ sessionId: "legacy" });
    expect(sessionCodec.serialize({ sessionId: " ", sessionID: null })).toBeNull();
    expect(sessionCodec.deserialize([])).toBeNull();
  });
});
