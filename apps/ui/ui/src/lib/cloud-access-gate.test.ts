import { describe, expect, it } from "vitest";
import type { HealthStatus } from "../api/health";
import { buildSignInPath, resolveCloudAccessGate } from "./cloud-access-gate";

const authenticated: HealthStatus = {
  status: "ok",
  deploymentMode: "authenticated",
  bootstrapStatus: "ready",
};
const session = { session: { id: "s", userId: "u" }, user: { id: "u", email: null, name: null } };
const loaded = <T>(data: T) => ({ data, error: null, isLoading: false });
const failed = (message: string) => ({ data: undefined, error: new Error(message), isLoading: false });

describe("resolveCloudAccessGate", () => {
  it("stays ready when a background health refetch fails", () => {
    const health = { ...loaded(authenticated), error: new Error("offline") };
    expect(resolveCloudAccessGate(health, loaded(session))).toEqual({ kind: "ready" });
  });

  it("reports an initial health failure", () => {
    expect(resolveCloudAccessGate(failed("offline"), loaded(null))).toEqual({
      kind: "error",
      message: "offline",
    });
  });

  it("separates a failed session request from a signed-out session", () => {
    expect(resolveCloudAccessGate(loaded(authenticated), failed("500"))).toEqual({
      kind: "error",
      message: "500",
    });
    expect(resolveCloudAccessGate(loaded(authenticated), loaded(null))).toEqual({ kind: "signed_out" });
  });
});

describe("buildSignInPath", () => {
  it("preserves the query and hash", () => {
    const path = buildSignInPath({ pathname: "/PAP/issues/1", search: "?a=b", hash: "#comment-2" });
    expect(new URLSearchParams(path.split("?")[1]).get("next")).toBe(
      "/PAP/issues/1?a=b#comment-2",
    );
  });
});
