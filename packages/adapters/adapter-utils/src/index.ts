/**
 * Adapter utilities stub.
 *
 * This package provides the types and helpers that the copied Paperclip UI
 * imports from @paperclipai/adapter-utils.  Only the UI-consumed surface is
 * implemented here — server-side adapter execution is handled by Smithers.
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
  type: "text" | "select" | "boolean" | "number" | "textarea" | "password";
  required?: boolean;
  default?: unknown;
  options?: ConfigFieldOption[];
  description?: string;
  placeholder?: string;
}

export interface AdapterConfigSchema {
  fields: ConfigFieldSchema[];
}

export type CreateConfigValues = Record<string, unknown>;

export interface TranscriptEntry {
  type: "stdout" | "stderr" | "system";
  text: string;
  timestamp?: string;
}

export type StdoutLineParser = (line: string) => TranscriptEntry | null;

// ---------------------------------------------------------------------------
// Redaction helpers
// ---------------------------------------------------------------------------

const HOME_RE = /\/(?:Users|home)\/[^/\s]+/g;
export const REDACTED_HOME_PATH_USER = "~";

export function redactHomePathUserSegments(text: string): string {
  return text.replace(HOME_RE, REDACTED_HOME_PATH_USER);
}

export function redactHomePathUserSegmentsInValue(value: unknown): unknown {
  if (typeof value === "string") return redactHomePathUserSegments(value);
  return value;
}

export function redactTranscriptEntryPaths(entry: TranscriptEntry): TranscriptEntry {
  return { ...entry, text: redactHomePathUserSegments(entry.text) };
}
