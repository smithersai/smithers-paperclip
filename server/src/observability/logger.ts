type LogLevel = "debug" | "info" | "warn" | "error";
type LogContext = Record<string, unknown>;

const redactedValue = "[REDACTED]";
const sensitiveFieldPattern = /(password|secret|token|key)/i;

export const log = {
  debug: (message: string, context?: LogContext) => writeLog("debug", message, context),
  info: (message: string, context?: LogContext) => writeLog("info", message, context),
  warn: (message: string, context?: LogContext) => writeLog("warn", message, context),
  error: (message: string, context?: LogContext) => writeLog("error", message, context),
};

export function redactSensitiveFields(value: unknown): unknown {
  return redactValue(value, new WeakSet<object>());
}

function writeLog(level: LogLevel, message: string, context: LogContext = {}) {
  const redactedContext = redactSensitiveFields(context);
  const record = {
    ...(isRecord(redactedContext) ? redactedContext : {}),
    timestamp: new Date().toISOString(),
    level,
    message,
  };
  const line = JSON.stringify(record);

  switch (level) {
    case "debug":
      console.debug(line);
      break;
    case "warn":
      console.warn(line);
      break;
    case "error":
      console.error(line);
      break;
    case "info":
    default:
      console.info(line);
      break;
  }
}

function redactValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value instanceof Error) {
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    const redacted = redactError(value, seen);
    seen.delete(value);
    return redacted;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, seen));
  }
  if (!isRecord(value)) {
    return serializePrimitive(value);
  }
  if (seen.has(value)) {
    return "[Circular]";
  }

  seen.add(value);
  const redacted: LogContext = {};
  for (const [key, child] of Object.entries(value)) {
    redacted[key] = isSensitiveField(key) ? redactedValue : redactValue(child, seen);
  }
  seen.delete(value);
  return redacted;
}

function redactError(error: Error, seen: WeakSet<object>): LogContext {
  const serialized: LogContext = {
    name: error.name,
    message: error.message,
  };
  if (error.stack) {
    serialized.stack = error.stack;
  }
  if ("cause" in error && error.cause !== undefined) {
    serialized.cause = redactValue(error.cause, seen);
  }
  return serialized;
}

function isSensitiveField(key: string) {
  return sensitiveFieldPattern.test(key);
}

function isRecord(value: unknown): value is LogContext {
  return typeof value === "object" && value !== null;
}

function serializePrimitive(value: unknown) {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "symbol") return value.toString();
  if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
  return value;
}
