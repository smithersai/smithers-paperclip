import type { TranscriptEntry, CreateConfigValues } from "@paperclipai/adapter-utils";

export function parseCursorStdoutLine(line: string): TranscriptEntry | null {
  if (!line) return null;
  return { type: "stdout", text: line };
}

export function buildCursorLocalConfig(_values: CreateConfigValues): Record<string, unknown> {
  return {};
}
