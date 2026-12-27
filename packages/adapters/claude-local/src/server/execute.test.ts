import { describe, expect, it, vi } from "vitest";
import { runChildProcess } from "@paperclipai/adapter-utils/server-utils";
import { execute } from "./execute.js";

vi.mock("@paperclipai/adapter-utils/server-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@paperclipai/adapter-utils/server-utils")>()),
  readPaperclipRuntimeSkillEntries: async () => [],
  runChildProcess: vi.fn(),
}));

async function runResult(result: Record<string, unknown>) {
  vi.mocked(runChildProcess).mockResolvedValueOnce({
    stdout: JSON.stringify({ type: "result", ...result }) + "\n",
    stderr: "diagnostic only",
    exitCode: 0,
    signal: null,
    timedOut: false,
    pid: null,
    startedAt: null,
  });
  return execute({
    runId: "fixture",
    agent: { id: "a", companyId: "c", name: "fixture", adapterType: "claude_local", adapterConfig: {} },
    runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: null },
    config: { command: process.execPath },
    context: {},
    onLog: async () => {},
  });
}

describe("Claude terminal results", () => {
  it("preserves a structured failure when the process exits successfully", async () => {
    const result = await runResult({ is_error: true, result: "generation failed" });
    expect(result.exitCode).toBe(0);
    expect(result.errorMessage).toContain("generation failed");
  });

  it("reports a failure without a message instead of reporting exit code zero", async () => {
    const result = await runResult({ is_error: true });
    expect(result.errorMessage).toBe("Claude run failed");
  });

  it("keeps successful results successful despite diagnostic stderr", async () => {
    const result = await runResult({ is_error: false, result: "done" });
    expect(result.errorMessage).toBeNull();
  });
});
