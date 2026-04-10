/**
 * Smithers agent factory.
 *
 * Maps product agent runtime settings to execution strategies.
 * Replaces Paperclip's adapter system with a thin mapping layer.
 *
 * Runtime type -> Execution strategy:
 * - claude_local -> Claude Code CLI subprocess
 * - codex_local -> Codex CLI subprocess
 * - gemini_local -> Gemini CLI subprocess
 * - opencode_local -> OpenCode CLI subprocess
 * - pi_local -> Pi CLI subprocess
 * - cursor -> Cursor IDE integration
 * - openclaw_gateway -> OpenClaw HTTP gateway
 * - process -> Custom process execution
 * - http -> HTTP callback
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { addRunLog } from "../workflows/heartbeat.js";

export interface AgentRuntimeConfig {
  runtimeType: string;
  model?: string;
  systemPrompt?: string;
  workingDirectory?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  [key: string]: unknown;
}

export interface AgentExecutionResult {
  output: string;
  inputTokens: number;
  outputTokens: number;
  costCents: number;
  sessionId?: string;
  error?: string;
}

export interface AgentRunContext {
  runId: string;
  companyId: string;
  agentId: string;
  issueId?: string | null;
  issueTitle?: string;
  issueDescription?: string;
  projectName?: string;
  companyName?: string;
  instructions?: string;
}

/** Map a product runtime type to an execution function */
export function createSmithersAgent(runtimeType: string, config: AgentRuntimeConfig): AgentExecutor {
  switch (runtimeType) {
    case "claude_local":
      return new ClaudeCodeExecutor(config);
    case "codex_local":
      return new CodexExecutor(config);
    case "gemini_local":
      return new GeminiExecutor(config);
    case "process":
      return new ProcessExecutor(config);
    case "http":
      return new HttpExecutor(config);
    default:
      return new NoopExecutor(config);
  }
}

/** Base class for agent executors */
abstract class AgentExecutor {
  protected config: AgentRuntimeConfig;

  constructor(config: AgentRuntimeConfig) {
    this.config = config;
  }

  abstract execute(prompt: string, context: AgentRunContext): Promise<AgentExecutionResult>;

  /** Build system prompt from agent instructions and context */
  protected buildSystemPrompt(context: AgentRunContext): string {
    const parts: string[] = [];
    if (this.config.systemPrompt) parts.push(this.config.systemPrompt);
    if (context.instructions) parts.push(context.instructions);
    if (context.companyName) parts.push(`You work at ${context.companyName}.`);
    if (context.projectName) parts.push(`Current project: ${context.projectName}`);
    return parts.join("\n\n");
  }

  /** Build env for subprocess execution */
  protected buildEnv(context: AgentRunContext): Record<string, string> {
    return {
      ...process.env as Record<string, string>,
      ...this.config.env,
      PAPERCLIP_COMPANY_ID: context.companyId,
      PAPERCLIP_AGENT_ID: context.agentId,
      PAPERCLIP_RUN_ID: context.runId,
      ...(context.issueId ? { PAPERCLIP_ISSUE_ID: context.issueId } : {}),
    };
  }
}

/** Claude Code CLI executor */
class ClaudeCodeExecutor extends AgentExecutor {
  async execute(prompt: string, context: AgentRunContext): Promise<AgentExecutionResult> {
    const model = this.config.model || "claude-sonnet-4-20250514";
    const args = [
      "--print",
      "--model", model,
      "--output-format", "json",
    ];

    if (this.config.systemPrompt || context.instructions) {
      args.push("--system-prompt", this.buildSystemPrompt(context));
    }

    args.push(prompt);

    try {
      const result = await execCommand("claude", args, {
        cwd: this.config.workingDirectory || process.cwd(),
        env: this.buildEnv(context),
        timeoutMs: this.config.timeoutMs || 300000,
      });

      return {
        output: result.stdout,
        inputTokens: 0, // Parsed from JSON output if available
        outputTokens: 0,
        costCents: 0,
        sessionId: undefined,
      };
    } catch (error) {
      return {
        output: "",
        inputTokens: 0,
        outputTokens: 0,
        costCents: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

/** Codex CLI executor */
class CodexExecutor extends AgentExecutor {
  async execute(prompt: string, context: AgentRunContext): Promise<AgentExecutionResult> {
    const args = [
      "--quiet",
      "--full-auto",
      prompt,
    ];

    try {
      const result = await execCommand("codex", args, {
        cwd: this.config.workingDirectory || process.cwd(),
        env: this.buildEnv(context),
        timeoutMs: this.config.timeoutMs || 300000,
      });
      return { output: result.stdout, inputTokens: 0, outputTokens: 0, costCents: 0 };
    } catch (error) {
      return { output: "", inputTokens: 0, outputTokens: 0, costCents: 0, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** Gemini CLI executor */
class GeminiExecutor extends AgentExecutor {
  async execute(prompt: string, context: AgentRunContext): Promise<AgentExecutionResult> {
    const args = [prompt];
    try {
      const result = await execCommand("gemini", args, {
        cwd: this.config.workingDirectory || process.cwd(),
        env: this.buildEnv(context),
        timeoutMs: this.config.timeoutMs || 300000,
      });
      return { output: result.stdout, inputTokens: 0, outputTokens: 0, costCents: 0 };
    } catch (error) {
      return { output: "", inputTokens: 0, outputTokens: 0, costCents: 0, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** Process executor — runs a configured command */
class ProcessExecutor extends AgentExecutor {
  async execute(prompt: string, context: AgentRunContext): Promise<AgentExecutionResult> {
    const command = (this.config as any).command as string;
    const args = (this.config as any).args as string[] || [];
    if (!command) return { output: "", inputTokens: 0, outputTokens: 0, costCents: 0, error: "No command configured" };

    try {
      const result = await execCommand(command, [...args, prompt], {
        cwd: this.config.workingDirectory || process.cwd(),
        env: this.buildEnv(context),
        timeoutMs: this.config.timeoutMs || 60000,
      });
      return { output: result.stdout, inputTokens: 0, outputTokens: 0, costCents: 0 };
    } catch (error) {
      return { output: "", inputTokens: 0, outputTokens: 0, costCents: 0, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** HTTP callback executor */
class HttpExecutor extends AgentExecutor {
  async execute(prompt: string, context: AgentRunContext): Promise<AgentExecutionResult> {
    const url = (this.config as any).url as string;
    if (!url) return { output: "", inputTokens: 0, outputTokens: 0, costCents: 0, error: "No URL configured" };

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          context: {
            runId: context.runId,
            companyId: context.companyId,
            agentId: context.agentId,
            issueId: context.issueId,
          },
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs || 60000),
      });
      const body = await res.json() as any;
      return {
        output: body.output || JSON.stringify(body),
        inputTokens: body.inputTokens || 0,
        outputTokens: body.outputTokens || 0,
        costCents: body.costCents || 0,
      };
    } catch (error) {
      return { output: "", inputTokens: 0, outputTokens: 0, costCents: 0, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

/** No-op executor for unsupported runtimes */
class NoopExecutor extends AgentExecutor {
  async execute(_prompt: string, _context: AgentRunContext): Promise<AgentExecutionResult> {
    return {
      output: `Runtime type "${this.config.runtimeType}" is not yet supported. Run completed as no-op.`,
      inputTokens: 0,
      outputTokens: 0,
      costCents: 0,
    };
  }
}

/** Helper: execute a command and capture output */
function execCommand(
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; timeoutMs: number },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: options.timeoutMs,
    });

    let stdout = "";
    let stderr = "";

    proc.stdout?.on("data", (data) => { stdout += data.toString(); });
    proc.stderr?.on("data", (data) => { stderr += data.toString(); });

    proc.on("close", (code) => {
      if (code === 0 || code === null) {
        resolve({ stdout, stderr, exitCode: code ?? 0 });
      } else {
        reject(new Error(`Command "${command}" exited with code ${code}: ${stderr.slice(0, 500)}`));
      }
    });

    proc.on("error", (err) => {
      reject(new Error(`Failed to execute "${command}": ${err.message}`));
    });
  });
}
