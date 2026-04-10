import type { TranscriptEntry, CreateConfigValues } from "@paperclipai/adapter-utils";

export function parseCodexStdoutLine(line: string): TranscriptEntry | null {
  if (!line) return null;
  return { type: "stdout", text: line };
}

export function buildCodexLocalConfig(_values: CreateConfigValues): Record<string, unknown> {
  return {};
}
