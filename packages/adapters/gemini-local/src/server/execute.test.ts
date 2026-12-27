import { describe, expect, it, vi } from "vitest";
import { runChildProcess } from "@paperclipai/adapter-utils/server-utils";
import { execute } from "./execute.js";

vi.mock("@paperclipai/adapter-utils/server-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@paperclipai/adapter-utils/server-utils")>()),
  readPaperclipRuntimeSkillEntries: async () => [],
  runChildProcess: vi.fn(),
}));

async function runResult(result: Record<string, unknown>, prior: Record<string, unknown>[] = []) {
  vi.mocked(runChildProcess).mockResolvedValueOnce({
    stdout: [...prior, { type: "result", ...result }].map((event) => JSON.stringify(event)).join("\n") + "\n",
    stderr: "diagnostic only",
    exitCode: 0,
    signal: null,
    timedOut: false,
    pid: null,
    startedAt: null,
  });
  return execute({
    runId: "fixture",
    agent: { id: "a", companyId: "c", name: "fixture", adapterType: "gemini_local", adapterConfig: {} },
    runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: null },
    config: { command: process.execPath },
    context: {},
    onLog: async () => {},
  });
}

describe("Gemini terminal results", () => {
  it("preserves a structured failure when the process exits successfully", async () => {
    const result = await runResult({ status: "error", error: "generation failed" });
    expect(result.exitCode).toBe(0);
    expect(result.errorMessage).toContain("generation failed");
  });

  it("accepts recovery from an intermediate error despite diagnostic stderr", async () => {
    const result = await runResult(
      { status: "success", result: "done" },
      [{ type: "error", message: "retrying" }],
    );
    expect(result.errorMessage).toBeNull();
  });
});
