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

function numberConfig(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function stringConfig(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function nullableStringConfig(value: unknown, fallback: string | null): string | null {
  return value === null || typeof value === "string" ? value : fallback;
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
