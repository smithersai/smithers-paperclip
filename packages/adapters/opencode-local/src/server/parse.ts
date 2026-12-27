import { asNumber, asString, parseJson, parseObject } from "@paperclipai/adapter-utils/server-utils";
import { terminalErrorText } from "../diagnostics.js";

export function parseOpenCodeJsonl(stdout: string) {
  let sessionId: string | null = null;
  const messages: string[] = [];
  const errors: string[] = [];
  const usage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
  };
  let costUsd = 0;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const event = parseJson(line);
    if (!event) continue;

    const currentSessionId = asString(event.sessionID, "").trim();
    if (currentSessionId) sessionId = currentSessionId;

    const type = asString(event.type, "");

    if (type === "text") {
      const part = parseObject(event.part);
      const text = asString(part.text, "").trim();
      if (text) messages.push(text);
      continue;
    }

    if (type === "step_finish") {
      const part = parseObject(event.part);
      const tokens = parseObject(part.tokens);
      const cache = parseObject(tokens.cache);
      usage.inputTokens += asNumber(tokens.input, 0);
      usage.cachedInputTokens += asNumber(cache.read, 0);
      usage.outputTokens += asNumber(tokens.output, 0) + asNumber(tokens.reasoning, 0);
      costUsd += asNumber(part.cost, 0);
      continue;
    }

    // A tool failure can be recovered within a successful run. Only top-level
    // error events indicate a run failure in the stream.
    if (type === "error") errors.push(terminalErrorText(event));
  }

  return {
    sessionId,
    summary: messages.join("\n\n").trim(),
    usage,
    costUsd,
    errorMessage: errors.length > 0 ? errors.join("\n") : null,
  };
}

export function isOpenCodeUnknownSessionError(stdout: string, stderr: string): boolean {
  // Only diagnostics can justify rerunning a prompt. A message or tool output can quote any error.
  const missing = /\bunknown\s+session\b|\bsession(?:\s+(?:ses|s)_[\w-]+)?\s+not\s+found\b|resource\s+not\s+found:.*[\\/]session[\\/].*\.json|\bno session(?:\s+found\b|[.:! ]*$)/i;
  return [stdout, stderr].some((output) =>
    output.split(/\r?\n/).some((line) => {
      const event = parseJson(line);
      if (!event) return missing.test(line);
      return event.type === "error" && missing.test(terminalErrorText(event));
    }),
  );
}
