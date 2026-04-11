import { createHash } from "node:crypto";

function toHex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Deterministic heartbeat run ID derived from an immutable wakeup request ID.
 * Keeping this stable prevents duplicate heartbeat runs on retries/resume.
 */
export function heartbeatRunIdFromWakeupRequest(wakeupRequestId: string): string {
  const digest = toHex(`heartbeat:${wakeupRequestId}`);
  return `hb-${digest.slice(0, 32)}`;
}

export function wakeupDrainRunId(companyId: string, agentId: string | null = null): string {
  const digest = toHex(`wakeup-drain:${companyId}:${agentId ?? "all"}:${Date.now()}`);
  return `wakeup-drain-${digest.slice(0, 16)}`;
}
