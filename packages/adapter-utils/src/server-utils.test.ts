import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  normalizePaperclipWakePayload,
  parseJson,
  renderPaperclipWakePrompt,
  runChildProcess,
  stringifyPaperclipWakePayload,
} from "./server-utils.js";

it("preserves reviewer actions and nonblank comments through serialization and prompt rendering", () => {
  const wake = {
    executionStage: {
      wakeRole: " Reviewer ",
      currentParticipant: { type: " AGENT ", agentId: " agent-1 " },
      allowedActions: [" approve ", "", 42, "request_changes"],
    },
    comments: [
      { id: "ignored", body: "   " },
      { id: " comment-1 ", body: "Please review" },
    ],
  };
  const normalized = normalizePaperclipWakePayload(wake);
  expect(normalized).toMatchObject({
    executionStage: {
      wakeRole: "reviewer",
      currentParticipant: { type: "agent", agentId: "agent-1", userId: null },
      allowedActions: ["approve", "request_changes"],
    },
    comments: [{ id: "comment-1", body: "Please review" }],
    includedCount: 1,
  });
  expect(JSON.parse(stringifyPaperclipWakePayload(wake)!)).toEqual(normalized);
  for (const resumedSession of [true, false]) {
    const prompt = renderPaperclipWakePrompt(wake, { resumedSession });
    expect(prompt).toContain("execution participant: agent agent-1");
    expect(prompt).toContain("allowed actions: approve, request_changes");
    expect(prompt).toContain("Please review");
    expect(prompt).not.toContain("ignored");
  }
});

describe("parseJson", () => {
  it("returns only records for adapter event lines", () => {
    expect(parseJson('{"data":[1,2]}')).toEqual({ data: [1, 2] });
    for (const line of ["[]", "[1]", "false", "42", '"message"', "null", "{"]) {
      expect(parseJson(line), line).toBeNull();
    }
  });
});

describe("runChildProcess", () => {
  it("waits for onSpawn before sending stdin to the child", async () => {
    const spawnDelayMs = 150;
    const startedAt = Date.now();
    let onSpawnCompletedAt = 0;

    const result = await runChildProcess(
      randomUUID(),
      process.execPath,
      [
        "-e",
        "let data='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>data+=chunk);process.stdin.on('end',()=>process.stdout.write(data));",
      ],
      {
        cwd: process.cwd(),
        env: {},
        stdin: "hello from stdin",
        timeoutSec: 5,
        graceSec: 1,
        onLog: async () => {},
        onSpawn: async () => {
          await new Promise((resolve) => setTimeout(resolve, spawnDelayMs));
          onSpawnCompletedAt = Date.now();
        },
      },
    );
    const finishedAt = Date.now();

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("hello from stdin");
    expect(onSpawnCompletedAt).toBeGreaterThanOrEqual(startedAt + spawnDelayMs);
    expect(finishedAt - startedAt).toBeGreaterThanOrEqual(spawnDelayMs);
  });
});
