import type { TranscriptEntry, CreateConfigValues } from "@paperclipai/adapter-utils";

export function parsePiStdoutLine(line: string): TranscriptEntry | null {
  if (!line) return null;
  return { type: "stdout", text: line };
}

export function buildPiLocalConfig(_values: CreateConfigValues): Record<string, unknown> {
  return {};
}
