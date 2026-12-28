import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AdapterExecutionContext } from "@paperclipai/adapter-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockRunChildProcess } = vi.hoisted(() => ({ mockRunChildProcess: vi.fn() }));

vi.mock("@paperclipai/adapter-utils/server-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@paperclipai/adapter-utils/server-utils")>()),
  ensureCommandResolvable: vi.fn(async () => {}),
  readPaperclipRuntimeSkillEntries: vi.fn(async () => []),
  resolveCommandForLogs: vi.fn(async (command: string) => command),
  runChildProcess: mockRunChildProcess,
}));

import { execute } from "./execute.js";

function failedProcess(output: { stdout?: string; stderr?: string }) {
  return { exitCode: 1, signal: null, timedOut: false, stdout: "", stderr: "", ...output };
}

describe("execute session recovery", () => {
  let root: string;
  let cwd: string;

  beforeEach(async () => {
    mockRunChildProcess.mockReset();
    root = await fs.mkdtemp(path.join(os.tmpdir(), "paperclip-codex-execute-test-"));
    cwd = path.join(root, "workspace");
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  function run(sessionCwd: string) {
    return execute({
      runId: "run-1",
      agent: { id: "agent-1", companyId: "company-1", name: "Agent" },
      runtime: { sessionId: "saved-session", sessionParams: { sessionId: "saved-session", cwd: sessionCwd } },
      config: { cwd, env: { CODEX_HOME: path.join(root, "codex-home") } },
      context: {},
      onLog: async () => {},
    } as unknown as AdapterExecutionContext);
  }

  it("clears the stale session when the fresh retry fails before thread.started", async () => {
    mockRunChildProcess
      .mockResolvedValueOnce(failedProcess({ stderr: "no rollout found for thread id saved-session" }))
      .mockResolvedValueOnce(failedProcess({ stderr: "model overloaded" }));

    const result = await run(cwd);

    expect(mockRunChildProcess).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ sessionId: null, sessionParams: null, clearSession: true });
  });

  it("does not relabel a session saved for another cwd", async () => {
    mockRunChildProcess.mockResolvedValueOnce(failedProcess({ stderr: "model overloaded" }));

    const result = await run(path.join(root, "other"));

    expect(mockRunChildProcess).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ sessionId: null, sessionParams: null, clearSession: false });
  });

  it("keeps the resumed session and does not rerun when tool output mentions a missing session", async () => {
    const stdout = [
      JSON.stringify({
        type: "item.completed",
        item: { type: "command_execution", aggregated_output: "session abc not found" },
      }),
      JSON.stringify({ type: "turn.failed", error: { message: "model overloaded" } }),
    ].join("\n");
    mockRunChildProcess.mockResolvedValue(failedProcess({ stdout }));

    const result = await run(cwd);

    expect(mockRunChildProcess).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ sessionId: "saved-session", errorMessage: "model overloaded" });
  });
});
