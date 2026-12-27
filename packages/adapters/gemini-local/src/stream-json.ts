// Gemini CLI stream-json events. Keep these readers browser-safe for transcript rendering.
// https://github.com/google-gemini/gemini-cli/blob/main/packages/core/src/output/types.ts
type Event = Record<string, unknown>;

function record(value: unknown): Event | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Event;
}

function count(...values: unknown[]): number {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return 0;
}

export function readGeminiUsage(event: Event) {
  const usage = record(event.usage) ?? record(event.usageMetadata);
  const metadata = record(usage?.usageMetadata);
  const stats = event.type === "result" && !usage ? record(event.stats) : undefined;
  const source = metadata && Object.keys(metadata).length ? metadata : usage ?? stats ?? {};
  return {
    aggregate: Number.isFinite(stats?.input_tokens),
    inputTokens: count(source.input_tokens, source.inputTokens, source.promptTokenCount),
    outputTokens: count(source.output_tokens, source.outputTokens, source.candidatesTokenCount),
    cachedInputTokens: count(
      source.cached_input_tokens,
      source.cachedInputTokens,
      source.cachedContentTokenCount,
      source.cached,
    ),
  };
}

export function isGeminiResultError(event: Event) {
  return (
    event.is_error === true ||
    event.status === "error" ||
    (typeof event.subtype === "string" && event.subtype.toLowerCase() === "error")
  );
}

export function readGeminiTool(event: Event) {
  if (typeof event.tool_id !== "string") return null;
  const toolUseId = event.tool_id;
  if (event.type === "tool_use" && typeof event.tool_name === "string") {
    return { kind: "tool_call", toolUseId, name: event.tool_name, input: event.parameters ?? {} } as const;
  }
  if (event.type === "tool_result") {
    const isError = event.status === "error";
    const error = record(event.error)?.message;
    const output = typeof event.output === "string" ? event.output : "";
    const content = isError && typeof error === "string" ? error : output;
    return { kind: "tool_result", toolUseId, content, isError } as const;
  }
  return null;
}
