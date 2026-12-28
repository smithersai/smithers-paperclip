import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AdapterExecutionContext, AdapterExecutionResult, AdapterInvocationMeta, AdapterSessionCodec } from "../adapter-utils/src/types.js";
import type { runChildProcess } from "../adapter-utils/src/server-utils.js";

export function sessionRetryContract(
  load: () => Promise<{
    execute: (ctx: AdapterExecutionContext) => Promise<AdapterExecutionResult>;
    sessionCodec?: AdapterSessionCodec;
  }>,
  run: typeof runChildProcess,
  replacement?: { id: string; event: Record<string, unknown> },
) {
  it.each([
    { wake: true, retryExitCode: 0, newSession: null },
    { wake: false, retryExitCode: 0, newSession: null },
    { wake: true, retryExitCode: 1, newSession: null },
    ...(replacement ? [{ wake: true, retryExitCode: 0, newSession: replacement }] : []),
  ])("rebuilds the prompt and updates the session for %o", async ({ wake, retryExitCode, newSession }) => {
    const home = await mkdtemp(join(tmpdir(), "adapter-resume-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    try {
      vi.resetModules();
      const { execute, sessionCodec } = await load();
      const attempts: AdapterInvocationMeta[] = [];
      const base = { timedOut: false, pid: null, startedAt: null, signal: null };
      const child = vi.mocked(run).mockReset();
      child.mockResolvedValueOnce({
        ...base,
        exitCode: 1,
        stderr: "Unknown session",
        stdout: JSON.stringify({ type: "result", is_error: true, result: "Unknown session" }),
      }).mockResolvedValueOnce({
        ...base,
        exitCode: retryExitCode,
        stderr: retryExitCode ? "retry failed" : "",
        stdout: JSON.stringify(newSession?.event ?? { type: "result", result: retryExitCode ? "retry failed" : "done" }),
      });

      const context: AdapterExecutionContext = {
        runId: "fixture",
        agent: { id: "a", companyId: "c", name: "test", adapterType: "local", adapterConfig: {} },
        runtime: { sessionId: "stale", sessionParams: null, sessionDisplayId: null, taskKey: null },
        config: {
          command: process.execPath,
          cwd: home,
          env: { CODEX_HOME: home },
          promptTemplate: "heartbeat {{agent.id}}",
          bootstrapPromptTemplate: "bootstrap {{agent.id}}",
        },
        context: wake ? { paperclipWake: { issue: { id: "i1", title: "Retry fixture" } } } : {},
        onLog: async () => {},
        onMeta: async (meta) => { attempts.push(meta); },
      };
      const result = await execute(context);

      expect(child).toHaveBeenCalledTimes(2);
      expect(attempts).toHaveLength(2);
      for (const [index, meta] of attempts.entries()) {
        const [, , args, options] = child.mock.calls[index]!;
        const prompt = options.stdin ?? args.at(-1);
        const fresh = index === 1;
        expect(args.includes("stale")).toBe(!fresh);
        expect(meta.prompt).toBe(prompt);
        expect(prompt?.includes("bootstrap a")).toBe(fresh);
        expect(prompt?.includes("heartbeat a")).toBe(fresh || !wake);
        expect(prompt?.includes("## Paperclip Resume Delta")).toBe(wake && !fresh);
        expect(prompt?.includes("## Paperclip Wake Payload")).toBe(wake && fresh);
        expect(meta.promptMetrics).toMatchObject({
          promptChars: prompt?.length,
          bootstrapPromptChars: fresh ? "bootstrap a".length : 0,
          heartbeatPromptChars: fresh || !wake ? "heartbeat a".length : 0,
        });
      }
      // Pi creates the replacement session file itself. Other adapters need an ID from stdout.
      let sessionId = newSession?.id ?? null;
      if (attempts[1]!.adapterType === "pi_local" && retryExitCode === 0) {
        const args = child.mock.calls[1]![2];
        expect(args).toContain("--session");
        sessionId = args[args.indexOf("--session") + 1]!;
        expect(sessionId).toMatch(/\.jsonl$/);
      }
      expect(result).toMatchObject({
        exitCode: retryExitCode,
        sessionId,
        sessionDisplayId: sessionId,
        sessionParams: sessionId ? { sessionId, cwd: home } : null,
        clearSession: !sessionId,
      });

      if (sessionId) {
        // Resume using the stored parameters alone, without the legacy ID fallback.
        if (!sessionCodec) throw new Error("Expected a codec for the replacement session");
        const stored = sessionCodec.serialize(result.sessionParams ?? null);
        const sessionParams = sessionCodec.deserialize(JSON.parse(JSON.stringify(stored)));
        expect(sessionParams?.sessionId).toBe(sessionId);
        child.mockResolvedValueOnce({ ...base, exitCode: 0, stdout: "", stderr: "" });
        const next = await execute({
          ...context,
          runId: "next",
          runtime: { ...context.runtime, sessionId: null, sessionParams },
        });
        expect(child).toHaveBeenCalledTimes(3);
        expect(child.mock.calls[2]![2]).toContain(sessionId);
        expect(next.sessionId).toBe(sessionId);
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(home, { recursive: true, force: true });
    }
  });
}
