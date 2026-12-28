import type { AuthSession } from "../api/auth";
import type { HealthStatus } from "../api/health";

type QuerySnapshot<T> = { data: T | undefined; error: unknown; isLoading: boolean };

export type CloudAccessGateState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "bootstrap_pending"; hasActiveInvite?: boolean }
  | { kind: "signed_out" }
  | { kind: "ready" };

function errorState(error: unknown): CloudAccessGateState {
  return { kind: "error", message: error instanceof Error ? error.message : "Failed to load app state" };
}

/** Decide what the gate renders. Failed refetches never discard data that already loaded. */
export function resolveCloudAccessGate(
  health: QuerySnapshot<HealthStatus>,
  session: QuerySnapshot<AuthSession | null>,
): CloudAccessGateState {
  const authenticated = health.data?.deploymentMode === "authenticated";
  if (health.isLoading || (authenticated && session.isLoading)) return { kind: "loading" };
  if (health.error && !health.data) return errorState(health.error);
  if (!authenticated) return { kind: "ready" };
  if (health.data?.bootstrapStatus === "bootstrap_pending") {
    return { kind: "bootstrap_pending", hasActiveInvite: health.data.bootstrapInviteActive };
  }
  // `null` is a confirmed signed-out session; `undefined` means it never loaded.
  if (session.data === undefined && session.error) return errorState(session.error);
  return session.data ? { kind: "ready" } : { kind: "signed_out" };
}

export function buildSignInPath(location: { pathname: string; search: string; hash: string }): string {
  const next = encodeURIComponent(`${location.pathname}${location.search}${location.hash}`);
  return `/auth?next=${next}`;
}
