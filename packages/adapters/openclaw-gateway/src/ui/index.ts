import type { TranscriptEntry, CreateConfigValues } from "@paperclipai/adapter-utils";

export function parseOpenClawGatewayStdoutLine(line: string): TranscriptEntry | null {
  if (!line) return null;
  return { type: "stdout", text: line };
}

export function buildOpenClawGatewayConfig(_values: CreateConfigValues): Record<string, unknown> {
  return {};
}
