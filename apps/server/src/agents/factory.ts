import { createRequire } from "node:module";
import type { AgentCapabilityRegistry, AgentLike } from "smthrs";
import { spawn } from "node:child_process";
import { access, constants as fsConstants, stat } from "node:fs/promises";
import { join, resolve as resolvePath } from "node:path";

type AgentGenerateArgs = NonNullable<Parameters<AgentLike["generate"]>[0]>;

function agentPrompt(args: AgentGenerateArgs): string {
  if (typeof args.prompt === "string") return args.prompt;
  if (!Array.isArray(args.messages)) return "";
  return args.messages.map((message) => String(message?.content ?? "")).join("\n");
}

function agentTimeout(args: AgentGenerateArgs, fallback: number): number {
  const value = args.timeout;
  return value && typeof value === "object" && "totalMs" in value
    ? numberConfig(value.totalMs, fallback)
    : fallback;
}

export type RuntimeModelInfo = {
  id: string;
  label: string;
};

export type DetectedRuntimeModel = {
  model: string;
  provider: string;
  source: string;
  candidates?: string[];
};

export type AdapterEnvironmentCheck = {
  code: string;
  level: "info" | "warn" | "error";
  message: string;
  detail?: string | null;
  hint?: string | null;
};

export type AdapterEnvironmentTestResult = {
  adapterType: string;
  status: "pass" | "warn" | "fail";
  checks: AdapterEnvironmentCheck[];
  testedAt: string;
};

export type RuntimeConfigField = {
  key: string;
  label: string;
  type: "text" | "select" | "boolean" | "number" | "textarea" | "password" | "toggle" | "combobox";
  required?: boolean;
  default?: unknown;
  options?: Array<{ label: string; value: string }>;
  description?: string;
  placeholder?: string;
  hint?: string;
  meta?: Record<string, unknown>;
};

export type RuntimeConfigSchema = {
  fields: RuntimeConfigField[];
};

export type RuntimeCatalogEntry = {
  type: string;
  label: string;
  source: "builtin" | "external";
  modelsCount: number;
  loaded: boolean;
  disabled: boolean;
  provider: string;
};

export type RuntimeDiagnostics = {
  adapterType: string;
  runtimeType: string;
  canonicalType: string;
  supported: boolean;
  provider: string;
  engine: string | null;
  capabilities: AgentCapabilityRegistry | null;
  warnings: string[];
};

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const PROCESS_KILL_GRACE_MS = 1_000;
const require = createRequire(import.meta.url);

type SmithersBuiltins = {
  ClaudeCodeAgent: new (...args: any[]) => AgentLike;
  CodexAgent: new (...args: any[]) => AgentLike;
  GeminiAgent: new (...args: any[]) => AgentLike;
  PiAgent: new (...args: any[]) => AgentLike;
  KimiAgent: new (...args: any[]) => AgentLike;
  ForgeAgent: new (...args: any[]) => AgentLike;
  AmpAgent: new (...args: any[]) => AgentLike;
};

let smithersBuiltins: SmithersBuiltins | null = null;

function loadSmithersBuiltins(): SmithersBuiltins {
  if (smithersBuiltins) return smithersBuiltins;

  const moduleExports = require("smthrs") as Record<string, unknown>;
  smithersBuiltins = {
    ClaudeCodeAgent: moduleExports.ClaudeCodeAgent as SmithersBuiltins["ClaudeCodeAgent"],
    CodexAgent: moduleExports.CodexAgent as SmithersBuiltins["CodexAgent"],
    GeminiAgent: moduleExports.GeminiAgent as SmithersBuiltins["GeminiAgent"],
    PiAgent: moduleExports.PiAgent as SmithersBuiltins["PiAgent"],
    KimiAgent: moduleExports.KimiAgent as SmithersBuiltins["KimiAgent"],
    ForgeAgent: moduleExports.ForgeAgent as SmithersBuiltins["ForgeAgent"],
    AmpAgent: moduleExports.AmpAgent as SmithersBuiltins["AmpAgent"],
  };
  return smithersBuiltins;
}

const MODEL_CATALOG: Record<string, RuntimeModelInfo[]> = {
  claude_local: [
    { id: "claude-sonnet-4-20250514", label: "Claude Sonnet 4" },
    { id: "claude-opus-4-20250514", label: "Claude Opus 4" },
  ],
  codex_local: [
    { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
    { id: "gpt-5-codex", label: "GPT-5 Codex" },
    { id: "gpt-5", label: "GPT-5" },
  ],
  gemini_local: [
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    { id: "auto", label: "Auto" },
  ],
  pi_local: [
    { id: "pi", label: "Pi" },
  ],
  kimi_local: [
    { id: "kimi-k2-turbo-preview", label: "Kimi K2 Turbo" },
  ],
  forge_local: [
    { id: "default", label: "Default" },
  ],
  amp_local: [
    { id: "default", label: "Default" },
  ],
  cursor: [
    { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
    { id: "auto", label: "Auto" },
  ],
  opencode_local: [
    { id: "kimi-k2-turbo-preview", label: "Kimi K2 Turbo" },
  ],
  hermes_local: [
    { id: "pi", label: "Pi" },
  ],
  droid_local: [
    { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
  ],
  process: [{ id: "default", label: "Default" }],
  http: [{ id: "default", label: "Default" }],
  openclaw_gateway: [{ id: "default", label: "Default" }],
  test_mock: [{ id: "test-mock", label: "Test Mock" }],
};

const DEFAULT_MODEL: Record<string, string | null> = {
  claude_local: "claude-sonnet-4-20250514",
  codex_local: "gpt-5.3-codex",
  gemini_local: "gemini-2.5-pro",
  pi_local: "pi",
  kimi_local: "kimi-k2-turbo-preview",
  forge_local: "default",
  amp_local: "default",
  cursor: "gpt-5.3-codex",
  opencode_local: "kimi-k2-turbo-preview",
  hermes_local: "pi",
  droid_local: "gpt-5.3-codex",
  process: null,
  http: null,
  openclaw_gateway: null,
  test_mock: "test-mock",
};

const RUNTIME_ALIASES: Record<string, string> = {
  claude: "claude_local",
  claude_code: "claude_local",
  codex: "codex_local",
  gemini: "gemini_local",
  pi: "pi_local",
  kimi: "kimi_local",
  forge: "forge_local",
  amp: "amp_local",
  opencode: "opencode_local",
  opencode_local: "opencode_local",
  cursor: "cursor",
  openclaw: "openclaw_gateway",
  openclaw_gateway: "openclaw_gateway",
  hermes: "hermes_local",
  hermes_local: "hermes_local",
  droid: "droid_local",
  droid_local: "droid_local",
  process: "process",
  http: "http",
  test_mock: "test_mock",
};

const RUNTIME_PROVIDER: Record<string, string> = {
  claude_local: "anthropic",
  codex_local: "openai",
  gemini_local: "google",
  pi_local: "pi",
  kimi_local: "moonshot",
  forge_local: "forge",
  amp_local: "amp",
  opencode_local: "opencode",
  cursor: "cursor",
  openclaw_gateway: "openclaw",
  hermes_local: "hermes",
  droid_local: "droid",
  process: "process",
  http: "http",
  test_mock: "test",
};

const RUNTIME_LABELS: Record<string, string> = {
  claude_local: "Claude Code",
  codex_local: "Codex",
  gemini_local: "Gemini CLI",
  pi_local: "Pi",
  kimi_local: "Kimi",
  forge_local: "Forge",
  amp_local: "Amp",
  opencode_local: "OpenCode",
  cursor: "Cursor",
  openclaw_gateway: "OpenClaw Gateway",
  hermes_local: "Hermes",
  droid_local: "Droid",
  process: "Process",
  http: "HTTP",
  test_mock: "Test Mock",
};

const RUNTIME_CANONICAL_TARGET: Record<string, string> = {
  claude_local: "claude_local",
  codex_local: "codex_local",
  gemini_local: "gemini_local",
  pi_local: "pi_local",
  kimi_local: "kimi_local",
  forge_local: "forge_local",
  amp_local: "amp_local",
  opencode_local: "kimi_local",
  cursor: "codex_local",
  openclaw_gateway: "http",
  hermes_local: "pi_local",
  droid_local: "codex_local",
  process: "process",
  http: "http",
  test_mock: "test_mock",
};

const RUNTIME_BINARIES: Record<string, string | null> = {
  claude_local: "claude",
  codex_local: "codex",
  gemini_local: "gemini",
  pi_local: "pi",
  kimi_local: "kimi",
  forge_local: "forge",
  amp_local: "amp",
  opencode_local: "kimi",
  cursor: "codex",
  openclaw_gateway: null,
  hermes_local: "pi",
  droid_local: "codex",
  process: null,
  http: null,
  test_mock: null,
};

const DEFAULT_CONFIG_SCHEMA: RuntimeConfigSchema = {
  fields: [
    {
      key: "model",
      label: "Model",
      type: "combobox",
      description: "Runtime model identifier.",
    },
    {
      key: "systemPrompt",
      label: "System Prompt",
      type: "textarea",
      description: "Optional runtime-level system instructions.",
    },
    {
      key: "cwd",
      label: "Working Directory",
      type: "text",
      description: "Optional working directory override.",
      placeholder: "/absolute/path",
    },
    {
      key: "timeoutMs",
      label: "Timeout (ms)",
      type: "number",
      default: DEFAULT_TIMEOUT_MS,
    },
    {
      key: "sessionId",
      label: "Session ID",
      type: "text",
      description: "Optional explicit session resume id.",
    },
  ],
};

const PROCESS_CONFIG_SCHEMA: RuntimeConfigSchema = {
  fields: [
    {
      key: "command",
      label: "Command",
      type: "text",
      required: true,
      placeholder: "./scripts/run-agent.sh",
    },
    {
      key: "args",
      label: "Arguments",
      type: "text",
      description: "Comma-separated process args.",
    },
    {
      key: "cwd",
      label: "Working Directory",
      type: "text",
      placeholder: "/absolute/path",
    },
    {
      key: "timeoutMs",
      label: "Timeout (ms)",
      type: "number",
      default: DEFAULT_TIMEOUT_MS,
    },
    {
      key: "sessionId",
      label: "Session ID",
      type: "text",
    },
  ],
};

const HTTP_CONFIG_SCHEMA: RuntimeConfigSchema = {
  fields: [
    {
      key: "url",
      label: "Endpoint URL",
      type: "text",
      required: true,
      placeholder: "https://example.com/agent",
    },
    {
      key: "method",
      label: "Method",
      type: "select",
      default: "POST",
      options: [
        { value: "GET", label: "GET" },
        { value: "POST", label: "POST" },
        { value: "PUT", label: "PUT" },
        { value: "PATCH", label: "PATCH" },
      ],
    },
    {
      key: "headers",
      label: "Headers (JSON)",
      type: "textarea",
      description: "Optional JSON object of HTTP headers.",
      placeholder: '{"Authorization":"Bearer ..."}',
    },
    {
      key: "timeoutMs",
      label: "Timeout (ms)",
      type: "number",
      default: 30_000,
    },
  ],
};

class TestMockAgent implements AgentLike {
  readonly id: string;
  readonly model = "test-mock";
  private readonly config: Record<string, unknown>;

  constructor(id: string, config: Record<string, unknown>) {
    this.id = id;
    this.config = config;
  }

  async generate(args: AgentGenerateArgs = {}) {
    const delayMs = numberConfig(this.config.delayMs, 0);
    if (delayMs > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, delayMs);
        args.abortSignal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new Error("Test mock agent aborted"));
          },
          { once: true },
        );
      });
    }

    const prompt = agentPrompt(args);
    const output = {
      output: stringConfig(this.config.output, `Test mock agent executed ${this.id}`),
      inputTokens: numberConfig(this.config.inputTokens, Math.max(1, Math.ceil(prompt.length / 4))),
      outputTokens: numberConfig(this.config.outputTokens, 7),
      costCents: numberConfig(this.config.costCents, 0),
      sessionId: nullableStringConfig(this.config.sessionId, `test-session-${this.id}`),
      error: nullableStringConfig(this.config.error, null),
    };
    const text = [output.output, "", "```json", JSON.stringify(output), "```"].join("\n");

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
    this.args = arrayStringConfig(config.args, parseArgString(config.args));
    this.cwd = stringConfig(config.cwd, runtimeContext?.workingDirectory || process.cwd());
    this.env = {
      ...process.env,
      ...(runtimeContext?.env ?? {}),
      ...stringRecordConfig(config.env),
    };
    this.timeoutMs = configuredTimeoutMs(config, DEFAULT_TIMEOUT_MS);
    this.sessionId = nullableStringConfig(config.sessionId, `process-session-${id}`);
  }

  async generate(args: AgentGenerateArgs = {}) {
    const prompt = agentPrompt(args);
    const result = await this.runCommand({
      abortSignal: args.abortSignal,
      onStdout: args.onStdout,
      onStderr: args.onStderr,
      timeoutMs: agentTimeout(args, this.timeoutMs),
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
    ]
      .filter(Boolean)
      .join("\n\n");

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
      let killTimer: ReturnType<typeof setTimeout> | null = null;

      const child = spawn(this.command, this.args, {
        cwd: this.cwd,
        env: this.env,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        args.abortSignal?.removeEventListener("abort", abortHandler);
      };
      const finish = (result: { exitCode: number | null; signal: NodeJS.Signals | null; error: string | null }) => {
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
      const timer =
        args.timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              child.kill("SIGTERM");
              // Settle here rather than on "close": the child may ignore SIGTERM, and
              // descendants can keep its output pipes open after it exits.
              killTimer = setTimeout(() => {
                child.kill("SIGKILL");
                child.stdout?.destroy();
                child.stderr?.destroy();
                finish({
                  exitCode: child.exitCode,
                  signal: child.signalCode,
                  error: `Process timed out after ${args.timeoutMs}ms`,
                });
              }, PROCESS_KILL_GRACE_MS);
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
        if (killTimer) clearTimeout(killTimer);
        const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
        const error = timedOut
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

class HttpAgent implements AgentLike {
  readonly id: string;
  readonly model = "http";
  private readonly url: string;
  private readonly method: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly sessionId: string | null;
  private readonly includeMessages: boolean;

  constructor(
    id: string,
    config: Record<string, unknown>,
    runtimeContext?: { workingDirectory?: string; env?: Record<string, string> },
  ) {
    this.id = id;
    this.url =
      stringConfig(config.url, "") ||
      stringConfig(config.endpoint, "") ||
      stringConfig(config.baseUrl, "");
    if (!this.url) {
      throw new Error("http runtime requires runtimeConfig.url");
    }
    this.method = (stringConfig(config.method, "POST") || "POST").toUpperCase();
    this.headers = {
      "content-type": "application/json",
      ...stringRecordConfig(parseJsonMaybe(config.headers)),
    };
    const resolvedEnv = {
      ...process.env,
      ...(runtimeContext?.env ?? {}),
      ...stringRecordConfig(config.env),
    };
    if (resolvedEnv.AUTHORIZATION && !this.headers.Authorization) {
      this.headers.Authorization = resolvedEnv.AUTHORIZATION;
    }
    this.timeoutMs = configuredTimeoutMs(config, 30_000);
    this.sessionId = nullableStringConfig(config.sessionId, null);
    this.includeMessages = booleanConfig(config.includeMessages, true);
  }

  async generate(args: AgentGenerateArgs = {}) {
    const prompt = agentPrompt(args);

    const timeoutMs = agentTimeout(args, this.timeoutMs);
    const controller = new AbortController();
    const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const abortForward = () => controller.abort();
    args.abortSignal?.addEventListener("abort", abortForward, { once: true });
    if (args.abortSignal?.aborted) abortForward();

    try {
      const payload: Record<string, unknown> = {
        prompt,
        sessionId: this.sessionId,
        agentId: this.id,
      };
      if (this.includeMessages) {
        payload.messages = args.messages ?? [{ role: "user", content: prompt }];
      }

      const response = await fetch(this.url, {
        method: this.method,
        headers: this.headers,
        body: this.method === "GET" ? undefined : JSON.stringify(payload),
        signal: controller.signal,
      });

      const raw = await response.text();
      const parsed = parseJsonMaybe(raw);
      const outputText =
        typeof parsed?.output === "string"
          ? parsed.output
          : typeof parsed?.text === "string"
            ? parsed.text
            : raw;
      args.onStdout?.(outputText);

      const error = !response.ok
        ? `HTTP ${response.status}${outputText ? `: ${outputText.slice(0, 240)}` : ""}`
        : nullableStringConfig(parsed?.error, null);
      const sessionId = nullableStringConfig(parsed?.sessionId, this.sessionId);
      const inputTokens = numberConfig(parsed?.inputTokens, Math.max(1, Math.ceil(prompt.length / 4)));
      const outputTokens = numberConfig(parsed?.outputTokens, Math.max(1, Math.ceil(outputText.length / 4)));
      const costCents = numberConfig(parsed?.costCents, 0);

      const output = {
        output: outputText,
        inputTokens,
        outputTokens,
        costCents,
        sessionId,
        error,
      };
      const text = [outputText.trimEnd(), "```json", JSON.stringify(output), "```"].join("\n\n");

      return {
        text,
        output,
        usage: {
          inputTokens,
          outputTokens,
        },
        response: {
          messages: [{ role: "assistant", content: text }],
        },
      };
    } catch (error) {
      const message =
        error instanceof Error && error.name === "AbortError"
          ? args.abortSignal?.aborted
            ? "HTTP runtime aborted"
            : `HTTP runtime timed out after ${timeoutMs}ms`
          : error instanceof Error
            ? error.message
            : String(error);
      return {
        text: message,
        output: {
          output: "",
          inputTokens: Math.max(1, Math.ceil(prompt.length / 4)),
          outputTokens: 0,
          costCents: 0,
          sessionId: this.sessionId,
          error: message,
        },
        usage: {
          inputTokens: Math.max(1, Math.ceil(prompt.length / 4)),
          outputTokens: 0,
        },
        response: {
          messages: [{ role: "assistant", content: message }],
        },
      };
    } finally {
      if (timer) clearTimeout(timer);
      args.abortSignal?.removeEventListener("abort", abortForward);
    }
  }
}

function numberConfig(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function configuredTimeoutMs(config: Record<string, unknown>, fallback: number): number {
  const timeoutSec = numberConfig(config.timeoutSec, 0);
  return numberConfig(config.timeoutMs, timeoutSec > 0 ? Math.round(timeoutSec * 1000) : fallback);
}

function stringConfig(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function nullableStringConfig(value: unknown, fallback: string | null): string | null {
  return value === null || typeof value === "string" ? value : fallback;
}

function booleanConfig(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function stringRecordConfig(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

function arrayStringConfig(value: unknown, fallback: string[]): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item));
  }
  return fallback;
}

function parseArgString(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseJsonMaybe(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function summarizeStatus(checks: AdapterEnvironmentCheck[]): AdapterEnvironmentTestResult["status"] {
  if (checks.some((check) => check.level === "error")) return "fail";
  if (checks.some((check) => check.level === "warn")) return "warn";
  return "pass";
}

async function commandExists(
  command: string,
  env?: Record<string, string | undefined>,
  cwd = process.cwd(),
): Promise<boolean> {
  if (!command) return false;
  if (command.includes("/")) {
    try {
      await access(resolvePath(cwd, command), fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  const pathValue = env?.PATH ?? process.env.PATH ?? "";
  const paths = pathValue.split(":").filter(Boolean);
  for (const pathEntry of paths) {
    const candidate = join(pathEntry, command);
    try {
      await access(candidate, fsConstants.X_OK);
      return true;
    } catch {
      // continue
    }
  }
  return false;
}

async function validateDirectory(pathValue: string): Promise<boolean> {
  if (!pathValue) return false;
  try {
    const info = await stat(pathValue);
    return info.isDirectory();
  } catch {
    return false;
  }
}

function binaryForRuntime(type: string): string | null {
  const normalized = normalizeRuntimeType(type);
  return RUNTIME_BINARIES[normalized] ?? null;
}

function runtimeSchemaForType(type: string): RuntimeConfigSchema {
  const normalized = normalizeRuntimeType(type);
  if (normalized === "process") return PROCESS_CONFIG_SCHEMA;
  if (normalized === "http" || normalized === "openclaw_gateway") return HTTP_CONFIG_SCHEMA;

  const modelOptions = listRuntimeModels(normalized).map((model) => ({
    value: model.id,
    label: model.label,
  }));

  if (modelOptions.length === 0) {
    return DEFAULT_CONFIG_SCHEMA;
  }

  return {
    fields: DEFAULT_CONFIG_SCHEMA.fields.map((field) =>
      field.key === "model"
        ? {
            ...field,
            options: modelOptions,
          }
        : field,
    ),
  };
}

function canonicalRuntimeTarget(type: string): string {
  const normalized = normalizeRuntimeType(type);
  return RUNTIME_CANONICAL_TARGET[normalized] ?? normalized;
}

function runtimeSystemPrompt(config: Record<string, unknown>, agentName: string): string | undefined {
  const systemPrompt = asNonEmptyString(config.systemPrompt);
  if (systemPrompt) return systemPrompt;
  const promptTemplate = asNonEmptyString(config.promptTemplate);
  if (promptTemplate) return promptTemplate;
  return `You are an AI agent named ${agentName}.`;
}

function runtimeTimeoutMs(config: Record<string, unknown>): number {
  const timeoutMs = numberConfig(config.timeoutMs, NaN);
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) return timeoutMs;
  const timeoutSec = numberConfig(config.timeoutSec, NaN);
  if (Number.isFinite(timeoutSec) && timeoutSec > 0) return Math.round(timeoutSec * 1000);
  return DEFAULT_TIMEOUT_MS;
}

function runtimeCwd(
  config: Record<string, unknown>,
  runtimeContext?: { workingDirectory?: string; env?: Record<string, string> },
): string {
  return stringConfig(config.cwd, runtimeContext?.workingDirectory || process.cwd());
}

function runtimeEnv(
  config: Record<string, unknown>,
  runtimeContext?: { workingDirectory?: string; env?: Record<string, string> },
): Record<string, string> {
  return {
    ...(runtimeContext?.env ?? {}),
    ...stringRecordConfig(config.env),
  };
}

function runtimeModel(config: Record<string, unknown>, runtimeType: string): string | undefined {
  const configured = asNonEmptyString(config.model);
  if (configured) return configured;
  const fallback = DEFAULT_MODEL[normalizeRuntimeType(runtimeType)] ?? null;
  return fallback ?? undefined;
}

function normalizeCapabilities(value: unknown): AgentCapabilityRegistry | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (typeof record.engine !== "string") return null;
  return record as unknown as AgentCapabilityRegistry;
}

function buildSmithersAgent(
  runtimeType: string,
  agentName: string,
  config: Record<string, unknown>,
  runtimeContext?: { workingDirectory?: string; env?: Record<string, string> },
): AgentLike {
  const model = runtimeModel(config, runtimeType);
  const systemPrompt = runtimeSystemPrompt(config, agentName);
  const timeoutMs = runtimeTimeoutMs(config);
  const cwd = runtimeCwd(config, runtimeContext);
  const env = runtimeEnv(config, runtimeContext);
  const idleTimeoutMs = numberConfig(config.idleTimeoutMs, 0) || undefined;

  switch (runtimeType) {
    case "test_mock":
      return new TestMockAgent(agentName, config);
    case "process":
      return new ProcessAgent(agentName, config, runtimeContext);
    case "http":
      return new HttpAgent(agentName, config, runtimeContext);
    case "claude_local": {
      const { ClaudeCodeAgent } = loadSmithersBuiltins();
      return new ClaudeCodeAgent({
        model,
        systemPrompt,
        cwd,
        env,
        timeoutMs,
        idleTimeoutMs,
        dangerouslySkipPermissions: booleanConfig(
          config.dangerouslySkipPermissions,
          booleanConfig(config.allowDangerouslySkipPermissions, true),
        ),
      });
    }
    case "codex_local": {
      const { CodexAgent } = loadSmithersBuiltins();
      return new CodexAgent({
        model,
        systemPrompt,
        cwd,
        env,
        timeoutMs,
        idleTimeoutMs,
        yolo: booleanConfig(
          config.yolo,
          booleanConfig(config.dangerouslyBypassApprovalsAndSandbox, true),
        ),
      });
    }
    case "gemini_local": {
      const { GeminiAgent } = loadSmithersBuiltins();
      return new GeminiAgent({
        model,
        systemPrompt,
        cwd,
        env,
        timeoutMs,
        idleTimeoutMs,
        yolo: booleanConfig(config.yolo, false),
      });
    }
    case "pi_local": {
      const { PiAgent } = loadSmithersBuiltins();
      return new PiAgent({
        model,
        systemPrompt,
        cwd,
        env,
        timeoutMs,
        idleTimeoutMs,
        session: asNonEmptyString(config.sessionId) ?? undefined,
        skill: arrayStringConfig(config.skill, []),
      });
    }
    case "kimi_local": {
      const { KimiAgent } = loadSmithersBuiltins();
      return new KimiAgent({
        model,
        systemPrompt,
        cwd,
        env,
        timeoutMs,
        idleTimeoutMs,
        session: asNonEmptyString(config.sessionId) ?? undefined,
      });
    }
    case "forge_local": {
      const { ForgeAgent } = loadSmithersBuiltins();
      return new ForgeAgent({
        model,
        systemPrompt,
        cwd,
        env,
        timeoutMs,
        idleTimeoutMs,
        conversationId: asNonEmptyString(config.sessionId) ?? undefined,
      });
    }
    case "amp_local": {
      const { AmpAgent } = loadSmithersBuiltins();
      return new AmpAgent({
        model,
        systemPrompt,
        cwd,
        env,
        timeoutMs,
        idleTimeoutMs,
        dangerouslyAllowAll: booleanConfig(config.yolo, true),
      });
    }
    default: {
      const { ClaudeCodeAgent } = loadSmithersBuiltins();
      return new ClaudeCodeAgent({
        model: DEFAULT_MODEL.claude_local ?? undefined,
        systemPrompt: systemPrompt || `You are an AI agent named ${agentName}. Runtime type: ${runtimeType}`,
        cwd,
        env,
        timeoutMs,
        idleTimeoutMs,
        dangerouslySkipPermissions: true,
      });
    }
  }
}

export function normalizeRuntimeType(runtimeType: string): string {
  const raw = String(runtimeType || "").trim().toLowerCase();
  return RUNTIME_ALIASES[raw] ?? raw;
}

export function runtimeProviderForType(runtimeType: string): string {
  const normalized = normalizeRuntimeType(runtimeType);
  return RUNTIME_PROVIDER[normalized] ?? (normalized || "unknown");
}

export function runtimeCatalog(): RuntimeCatalogEntry[] {
  const types = new Set<string>([
    "claude_local",
    "codex_local",
    "gemini_local",
    "opencode_local",
    "pi_local",
    "cursor",
    "openclaw_gateway",
    "process",
    "http",
    "hermes_local",
    "kimi_local",
    "forge_local",
    "amp_local",
  ]);

  return [...types]
    .sort((left, right) => left.localeCompare(right))
    .map((type) => ({
      type,
      label: RUNTIME_LABELS[type] ?? type,
      source: "builtin" as const,
      modelsCount: listRuntimeModels(type).length,
      loaded: true,
      disabled: false,
      provider: runtimeProviderForType(type),
    }));
}

export function listRuntimeModels(runtimeType: string): RuntimeModelInfo[] {
  const normalized = normalizeRuntimeType(runtimeType);
  const models = MODEL_CATALOG[normalized] ?? MODEL_CATALOG[canonicalRuntimeTarget(normalized)] ?? [];
  return models.map((model) => ({ ...model }));
}

export function detectRuntimeModel(
  runtimeType: string,
  runtimeConfigs: Array<Record<string, unknown>>,
): DetectedRuntimeModel | null {
  const normalized = normalizeRuntimeType(runtimeType);

  for (const config of runtimeConfigs) {
    const model = asNonEmptyString(config.model);
    if (!model) continue;
    const candidates = listRuntimeModels(normalized).map((entry) => entry.id);
    return {
      model,
      provider: runtimeProviderForType(normalized),
      source: "agent_config",
      ...(candidates.length > 0 ? { candidates } : {}),
    };
  }

  const fallback = DEFAULT_MODEL[normalized] ?? DEFAULT_MODEL[canonicalRuntimeTarget(normalized)] ?? null;
  if (!fallback) return null;

  const candidates = listRuntimeModels(normalized).map((entry) => entry.id);
  return {
    model: fallback,
    provider: runtimeProviderForType(normalized),
    source: "runtime_default",
    ...(candidates.length > 0 ? { candidates } : {}),
  };
}

export function runtimeConfigSchema(runtimeType: string): RuntimeConfigSchema {
  return runtimeSchemaForType(runtimeType);
}

export function runtimeCapabilities(
  runtimeType: string,
  runtimeConfig: Record<string, unknown> = {},
): AgentCapabilityRegistry | null {
  try {
    const canonicalType = canonicalRuntimeTarget(runtimeType);
    const agent = buildSmithersAgent(canonicalType, "runtime-capabilities", runtimeConfig);
    return normalizeCapabilities((agent as { capabilities?: unknown }).capabilities);
  } catch {
    return null;
  }
}

export function runtimeSkillSupport(
  runtimeType: string,
  runtimeConfig: Record<string, unknown> = {},
): { supported: boolean; mode: "unsupported" | "persistent" | "ephemeral"; warnings: string[] } {
  const normalized = normalizeRuntimeType(runtimeType);
  if (normalized === "process" || normalized === "http" || normalized === "openclaw_gateway") {
    return {
      supported: false,
      mode: "unsupported",
      warnings: ["This runtime does not expose skill metadata."],
    };
  }

  const capabilities = runtimeCapabilities(normalized, runtimeConfig);
  if (capabilities?.skills.supportsSkills) {
    return {
      supported: true,
      mode: "persistent",
      warnings: [],
    };
  }

  return {
    supported: true,
    mode: "ephemeral",
    warnings: ["Runtime does not expose install-level skills; Paperclip stores desired preferences only."],
  };
}

export function runtimeDiagnostics(
  runtimeType: string,
  runtimeConfig: Record<string, unknown> = {},
): RuntimeDiagnostics {
  const normalized = normalizeRuntimeType(runtimeType);
  const canonicalType = canonicalRuntimeTarget(normalized);
  const capabilities = runtimeCapabilities(normalized, runtimeConfig);
  const warnings: string[] = [];

  if (normalized !== canonicalType) {
    warnings.push(`Runtime ${normalized} uses Smithers compatibility target ${canonicalType}.`);
  }

  return {
    adapterType: normalized,
    runtimeType: normalized,
    canonicalType,
    supported: Boolean(RUNTIME_LABELS[normalized] || RUNTIME_LABELS[canonicalType]),
    provider: runtimeProviderForType(normalized),
    engine: capabilities?.engine ?? null,
    capabilities,
    warnings,
  };
}

export async function testRuntimeEnvironment(
  runtimeType: string,
  config: Record<string, unknown>,
  runtimeContext?: { workingDirectory?: string; env?: Record<string, string> },
): Promise<AdapterEnvironmentTestResult> {
  const normalized = normalizeRuntimeType(runtimeType);
  const checks: AdapterEnvironmentCheck[] = [];
  const env = {
    ...process.env,
    ...(runtimeContext?.env ?? {}),
    ...stringRecordConfig(config.env),
  };

  const registered = Boolean(RUNTIME_LABELS[normalized] || RUNTIME_LABELS[canonicalRuntimeTarget(normalized)]);
  if (!registered) {
    checks.push({
      code: "runtime_unknown",
      level: "error",
      message: `Unknown runtime type: ${runtimeType}`,
      hint: "Use a known runtime type or install an external runtime extension.",
    });
    return {
      adapterType: normalized || runtimeType,
      status: summarizeStatus(checks),
      checks,
      testedAt: new Date().toISOString(),
    };
  }

  checks.push({
    code: "runtime_registered",
    level: "info",
    message: `Runtime is registered as ${normalized}.`,
  });

  const binary = binaryForRuntime(normalized);
  if (binary) {
    const exists = await commandExists(binary, env);
    checks.push(
      exists
        ? {
            code: "runtime_binary_available",
            level: "info",
            message: `Found runtime binary: ${binary}`,
          }
        : {
            code: "runtime_binary_missing",
            level: "error",
            message: `Runtime binary not found: ${binary}`,
            hint: `Install ${binary} and ensure it is available on PATH.`,
          },
    );
  }

  const cwd = asNonEmptyString(config.cwd) ?? runtimeContext?.workingDirectory ?? null;
  if (cwd) {
    const exists = await validateDirectory(cwd);
    checks.push(
      exists
        ? {
            code: "runtime_cwd_valid",
            level: "info",
            message: `Working directory is valid: ${cwd}`,
          }
        : {
            code: "runtime_cwd_invalid",
            level: "warn",
            message: `Configured working directory does not exist: ${cwd}`,
            hint: "Use an existing absolute directory or remove the cwd override.",
          },
    );
  }

  if (normalized === "process") {
    const command = asNonEmptyString(config.command);
    if (!command) {
      checks.push({
        code: "process_command_missing",
        level: "error",
        message: "Process runtime requires runtimeConfig.command.",
        hint: "Set adapterConfig.command to an executable command.",
      });
    } else {
      checks.push({
        code: "process_command_present",
        level: "info",
        message: `Configured command: ${command}`,
      });
      const exists = await commandExists(command, env, cwd ?? undefined);
      checks.push(
        exists
          ? {
              code: "process_command_resolvable",
              level: "info",
              message: `Command is executable: ${command}`,
            }
          : {
              code: "process_command_unresolvable",
              level: "error",
              message: `Command is not executable: ${command}`,
              hint: "Check PATH and command permissions.",
            },
      );
    }
  }

  if (normalized === "http" || normalized === "openclaw_gateway") {
    const urlValue = asNonEmptyString(config.url) ?? asNonEmptyString(config.endpoint);
    if (!urlValue) {
      checks.push({
        code: "http_url_missing",
        level: "error",
        message: "HTTP runtime requires runtimeConfig.url.",
        hint: "Set adapterConfig.url to an absolute http(s) endpoint.",
      });
    } else {
      let parsedUrl: URL | null = null;
      try {
        parsedUrl = new URL(urlValue);
      } catch {
        checks.push({
          code: "http_url_invalid",
          level: "error",
          message: `Invalid URL: ${urlValue}`,
        });
      }

      if (parsedUrl) {
        if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
          checks.push({
            code: "http_url_protocol_invalid",
            level: "error",
            message: `Unsupported URL protocol: ${parsedUrl.protocol}`,
            hint: "Use an http:// or https:// endpoint.",
          });
        } else {
          checks.push({
            code: "http_url_valid",
            level: "info",
            message: `Configured endpoint: ${parsedUrl.toString()}`,
          });

          const controller = new AbortController();
          const probeTimeout = setTimeout(() => controller.abort(), 3000);
          try {
            const response = await fetch(parsedUrl, {
              method: "HEAD",
              signal: controller.signal,
            });
            if (response.ok || response.status === 405 || response.status === 501) {
              checks.push({
                code: "http_endpoint_probe_ok",
                level: "info",
                message: "Endpoint responded to a HEAD probe.",
              });
            } else {
              checks.push({
                code: "http_endpoint_probe_unexpected_status",
                level: "warn",
                message: `Endpoint probe returned HTTP ${response.status}.`,
                hint: "Verify runtime endpoint connectivity from the Gateway host.",
              });
            }
          } catch (error) {
            checks.push({
              code: "http_endpoint_probe_failed",
              level: "warn",
              message: error instanceof Error ? error.message : "Endpoint probe failed",
              hint: "Probe failures are non-fatal; runtime requests may still succeed with proper network/auth settings.",
            });
          } finally {
            clearTimeout(probeTimeout);
          }
        }
      }
    }
  }

  if (normalized === "claude_local" && process.env.ANTHROPIC_API_KEY) {
    checks.push({
      code: "claude_anthropic_api_key_overrides_subscription",
      level: "warn",
      message: "ANTHROPIC_API_KEY is set. Claude CLI may use API billing instead of local subscription auth.",
      hint: "Unset ANTHROPIC_API_KEY if you want Claude CLI subscription behavior.",
    });
  }

  const model = asNonEmptyString(config.model) ?? DEFAULT_MODEL[normalized] ?? null;
  if (!model && normalized !== "process" && normalized !== "http" && normalized !== "openclaw_gateway") {
    checks.push({
      code: "runtime_model_missing",
      level: "warn",
      message: "No model configured; runtime default will be used when available.",
    });
  } else if (model) {
    checks.push({
      code: "runtime_model_configured",
      level: "info",
      message: `Model: ${model}`,
    });
  }

  return {
    adapterType: normalized,
    status: summarizeStatus(checks),
    checks,
    testedAt: new Date().toISOString(),
  };
}

export function fromAgentRecord(
  agent: {
    runtimeType: string;
    runtimeConfig: Record<string, unknown>;
    name: string;
    capabilities?: string | null;
  },
  runtimeContext?: { workingDirectory?: string; env?: Record<string, string> },
) {
  const config = agent.runtimeConfig || {};
  const normalized = normalizeRuntimeType(agent.runtimeType);
  const target = canonicalRuntimeTarget(normalized);

  return buildSmithersAgent(target, agent.name, config, runtimeContext);
}
