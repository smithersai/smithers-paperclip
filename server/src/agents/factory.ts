import {
  ClaudeCodeAgent,
  CodexAgent,
  GeminiAgent,
  PiAgent,
  KimiAgent,
  ForgeAgent,
  AmpAgent,
  type AgentLike,
} from "smithers-orchestrator";
import { spawn } from "node:child_process";

type AgentGenerateArgs = {
  prompt?: string;
  messages?: Array<{ content?: unknown }>;
  abortSignal?: AbortSignal;
  timeout?: { totalMs?: number };
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
};

class TestMockAgent implements AgentLike {
  readonly id: string;
  readonly model = "test-mock";
  private readonly config: Record<string, unknown>;

  constructor(id: string, config: Record<string, unknown>) {
    this.id = id;
    this.config = config;
  }

  async generate(args: {
    prompt?: string;
    messages?: Array<{ content?: unknown }>;
    abortSignal?: AbortSignal;
    onStdout?: (text: string) => void;
  }) {
    const delayMs = numberConfig(this.config.delayMs, 0);
    if (delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        args.abortSignal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("Test mock agent aborted"));
        }, { once: true });
      });
    }

    const prompt =
      args.prompt ??
      args.messages?.map((message) => String(message.content ?? "")).join("\n") ??
      "";
    const output = {
      output: stringConfig(this.config.output, `Test mock agent executed ${this.id}`),
      inputTokens: numberConfig(this.config.inputTokens, Math.max(1, Math.ceil(prompt.length / 4))),
      outputTokens: numberConfig(this.config.outputTokens, 7),
      costCents: numberConfig(this.config.costCents, 0),
      sessionId: nullableStringConfig(this.config.sessionId, `test-session-${this.id}`),
      error: nullableStringConfig(this.config.error, null),
    };
    const text = [
      output.output,
      "",
      "```json",
      JSON.stringify(output),
      "```",
    ].join("\n");

    args.onStdout?.(text);
    return {
      text,
      output,
      usage: {
        inputTokens: output.inputTokens,
        outputTokens: output.outputTokens,
      },
      response: {
        messages: [{ role: "assistant", content: text }],
      },
    };
  }
}

class ProcessAgent implements AgentLike {
  readonly id: string;
  readonly model = "process";
  private readonly command: string;
  private readonly args: string[];
  private readonly cwd: string;
  private readonly env: Record<string, string | undefined>;
  private readonly timeoutMs: number;
  private readonly sessionId: string | null;

  constructor(
    id: string,
    config: Record<string, unknown>,
    runtimeContext?: { workingDirectory?: string; env?: Record<string, string> },
  ) {
    this.id = id;
    this.command = stringConfig(config.command, "");
    if (!this.command) {
      throw new Error("process runtime requires runtimeConfig.command");
    }
    this.args = Array.isArray(config.args) ? config.args.map((value) => String(value)) : [];
    this.cwd = stringConfig(config.cwd, runtimeContext?.workingDirectory || process.cwd());
    this.env = {
      ...process.env,
      ...(runtimeContext?.env ?? {}),
      ...stringRecordConfig(config.env),
    };
    this.timeoutMs = numberConfig(config.timeoutMs, 30 * 60 * 1000);
    this.sessionId = nullableStringConfig(config.sessionId, `process-session-${id}`);
  }

  async generate(args: AgentGenerateArgs) {
    const prompt =
      args.prompt ??
      args.messages?.map((message) => String(message.content ?? "")).join("\n") ??
      "";
    const result = await this.runCommand({
      abortSignal: args.abortSignal,
      onStdout: args.onStdout,
      onStderr: args.onStderr,
      timeoutMs: numberConfig(args.timeout?.totalMs, this.timeoutMs),
    });
    const outputText = result.stdout;
    const error = result.error;
    const output = {
      output: outputText,
      inputTokens: Math.max(1, Math.ceil(prompt.length / 4)),
      outputTokens: Math.max(1, Math.ceil(outputText.length / 4)),
      costCents: 0,
      sessionId: this.sessionId,
      error,
    };
    const text = [
      outputText.trimEnd(),
      result.stderr.trimEnd() ? `stderr:\n${result.stderr.trimEnd()}` : "",
      "```json",
      JSON.stringify(output),
      "```",
    ].filter(Boolean).join("\n\n");

    return {
      text,
      output,
      usage: {
        inputTokens: output.inputTokens,
        outputTokens: output.outputTokens,
      },
      response: {
        messages: [{ role: "assistant", content: text }],
      },
    };
  }

  private runCommand(args: {
    abortSignal?: AbortSignal;
    onStdout?: (text: string) => void;
    onStderr?: (text: string) => void;
    timeoutMs: number;
  }): Promise<{
    stdout: string;
    stderr: string;
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    error: string | null;
  }> {
    return new Promise((resolve, reject) => {
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;
      let timedOut = false;

      const child = spawn(this.command, this.args, {
        cwd: this.cwd,
        env: this.env,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        args.abortSignal?.removeEventListener("abort", abortHandler);
      };
      const finish = (
        result: {
          exitCode: number | null;
          signal: NodeJS.Signals | null;
          error: string | null;
        },
      ) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          ...result,
        });
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const abortHandler = () => {
        child.kill("SIGTERM");
        fail(new Error("Process agent aborted"));
      };
      const timer = args.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
          }, args.timeoutMs)
        : null;

      if (args.abortSignal?.aborted) {
        abortHandler();
        return;
      }
      args.abortSignal?.addEventListener("abort", abortHandler, { once: true });

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
        args.onStdout?.(chunk.toString("utf8"));
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
        args.onStderr?.(chunk.toString("utf8"));
      });
      child.once("error", (error) => {
        finish({
          exitCode: null,
          signal: null,
          error: error instanceof Error ? error.message : String(error),
        });
      });
      child.once("close", (code, signal) => {
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
        const error =
          timedOut
            ? `Process timed out after ${args.timeoutMs}ms`
            : code && code !== 0
              ? `Process exited with code ${code}${stderr ? `: ${stderr}` : ""}`
              : signal
                ? `Process exited with signal ${signal}${stderr ? `: ${stderr}` : ""}`
                : null;
        finish({
          exitCode: code,
          signal,
          error,
        });
      });
    });
  }
}

function numberConfig(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function stringConfig(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function nullableStringConfig(value: unknown, fallback: string | null): string | null {
  return value === null || typeof value === "string" ? value : fallback;
}

function stringRecordConfig(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

export function fromAgentRecord(agent: {
  runtimeType: string;
  runtimeConfig: Record<string, unknown>;
  name: string;
  capabilities?: string | null;
}, runtimeContext?: { workingDirectory?: string; env?: Record<string, string> }) {
  const config = agent.runtimeConfig || {};
  const model = config.model as string | undefined;
  const systemPrompt = config.systemPrompt as string | undefined;
  const timeoutMs = (config.timeoutMs as number) || 30 * 60 * 1000;
  const cwd = runtimeContext?.workingDirectory || process.cwd();

  switch (agent.runtimeType) {
    case "test_mock":
      return new TestMockAgent(agent.name, config);
    case "process":
      return new ProcessAgent(agent.name, config, runtimeContext);
    case "claude_local":
      return new ClaudeCodeAgent({
        model: model || "claude-sonnet-4-20250514",
        systemPrompt,
        dangerouslySkipPermissions: true,
        timeoutMs,
      });
    case "codex_local":
      return new CodexAgent({
        model: model || "gpt-5.3-codex",
        systemPrompt,
        yolo: true,
        timeoutMs,
      });
    case "gemini_local":
      return new GeminiAgent({
        model: model || "gemini-2.5-pro",
        systemPrompt,
        timeoutMs,
      });
    case "pi_local":
      return new PiAgent({
        model: model || "pi",
        systemPrompt,
        timeoutMs,
      });
    default:
      // For unsupported runtimes, fall back to Claude
      return new ClaudeCodeAgent({
        model: "claude-sonnet-4-20250514",
        systemPrompt: systemPrompt || `You are an AI agent named ${agent.name}. Runtime type: ${agent.runtimeType}`,
        dangerouslySkipPermissions: true,
        timeoutMs,
      });
  }
}
