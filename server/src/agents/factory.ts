import { ClaudeCodeAgent, CodexAgent, GeminiAgent, PiAgent, KimiAgent, ForgeAgent, AmpAgent } from "smithers-orchestrator";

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
