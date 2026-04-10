import type { TranscriptEntry, CreateConfigValues } from "@paperclipai/adapter-utils";

export function parseOpenCodeStdoutLine(line: string): TranscriptEntry | null {
  if (!line) return null;
  return { type: "stdout", text: line };
}

export function buildOpenCodeLocalConfig(_values: CreateConfigValues): Record<string, unknown> {
  return {};
}
