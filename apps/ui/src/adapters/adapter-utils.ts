/**
 * Adapter utilities — inlined from the former @paperclipai/adapter-utils package.
 *
 * Types, redaction helpers, and adapter defaults used by the UI.
 * Server-side adapter execution is handled by Smithers.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ConfigFieldOption {
  label: string;
  value: string;
}

export interface ConfigFieldSchema {
  key: string;
  label: string;
  type: "text" | "select" | "boolean" | "number" | "textarea" | "password" | "toggle" | "combobox";
  required?: boolean;
  default?: unknown;
  options?: ConfigFieldOption[];
  description?: string;
  placeholder?: string;
  hint?: string;
  meta?: Record<string, unknown>;
}

export interface AdapterConfigSchema {
  fields: ConfigFieldSchema[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CreateConfigValues = Record<string, any>;

export type TranscriptKind =
  | "assistant"
  | "thinking"
  | "user"
  | "tool_call"
  | "tool_result"
  | "init"
  | "result"
  | "stderr"
  | "system"
  | "stdout"
  | "diff";

export type TranscriptDiffChangeType =
  | "add"
  | "remove"
  | "context"
  | "hunk"
  | "file_header"
  | "truncation";

export interface TranscriptEntry {
  kind: TranscriptKind;
  ts: string;
  text?: string;
  delta?: boolean;
  name?: string;
  input?: unknown;
  toolUseId?: string;
  toolName?: string;
  content?: string;
  isError?: boolean;
  subtype?: string;
  errors?: string[];
  model?: string;
  sessionId?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
  changeType?: TranscriptDiffChangeType;
  [key: string]: unknown;
}

export type StdoutLineParser = (line: string, ts: string) => TranscriptEntry[];

// ---------------------------------------------------------------------------
// Redaction helpers
// ---------------------------------------------------------------------------

const HOME_RE = /\/(?:Users|home)\/[^/\s]+/g;
const REDACTED_HOME_PATH_USER = "~";

export function redactHomePathUserSegments(
  text: string,
  opts?: { enabled?: boolean },
): string {
  if (opts && !opts.enabled) return text;
  return text.replace(HOME_RE, REDACTED_HOME_PATH_USER);
}

export function redactHomePathUserSegmentsInValue<T>(
  value: T,
  opts?: { enabled?: boolean },
): T {
  if (opts && !opts.enabled) return value;
  if (typeof value === "string") return redactHomePathUserSegments(value, opts) as T;
  if (Array.isArray(value)) {
    return value.map((item) => redactHomePathUserSegmentsInValue(item, opts)) as T;
  }
  if (value !== null && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, redactHomePathUserSegmentsInValue(item, opts)]),
      ) as T;
    }
  }
  return value;
}

export function redactTranscriptEntryPaths(
  entry: TranscriptEntry,
  opts?: { enabled?: boolean },
): TranscriptEntry {
  return { ...redactHomePathUserSegmentsInValue(entry, opts) };
}

// ---------------------------------------------------------------------------
// Generic stdout parser — works for all built-in adapters
// ---------------------------------------------------------------------------

export function parseGenericStdoutLine(line: string, ts: string): TranscriptEntry[] {
  if (!line) return [];
  return [{ kind: "stdout", ts, text: line }];
}

export function buildGenericAdapterConfig(_values: CreateConfigValues): Record<string, unknown> {
  return {};
}

// ---------------------------------------------------------------------------
// Adapter defaults (previously scattered across adapter packages)
// ---------------------------------------------------------------------------

export const DEFAULT_CODEX_LOCAL_MODEL = "gpt-5.3-codex";
export const DEFAULT_CODEX_LOCAL_BYPASS_APPROVALS_AND_SANDBOX = true;
export const DEFAULT_CURSOR_LOCAL_MODEL = "auto";
export const DEFAULT_GEMINI_LOCAL_MODEL = "auto";
