import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveTelemetryConfig,
  TelemetryClient,
  trackCompanyImported,
  trackProjectCreated,
} from "./index.js";

const state = {
  installId: "test",
  salt: "test",
  createdAt: "2026-01-01T00:00:00.000Z",
  firstSeenVersion: "1",
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("telemetry", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response()));
  });

  it("drops an event if state creation fails and can recover on the next call", async () => {
    const load = vi.fn(() => state).mockImplementationOnce(() => {
      throw new Error("unavailable");
    });
    const client = new TelemetryClient({ enabled: true }, load, "1");
    expect(() => trackProjectCreated(client)).not.toThrow();
    await client.flush();
    expect(fetch).not.toHaveBeenCalled();
    trackProjectCreated(client);
    await client.flush();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("drops private imports if state creation fails", async () => {
    const client = new TelemetryClient({ enabled: true }, () => {
      throw new Error("unavailable");
    }, "1");
    expect(() =>
      trackCompanyImported(client, { sourceType: "local", sourceRef: "sample", isPrivate: true }),
    ).not.toThrow();
    await client.flush();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps public and private import dimensions intact when state is available", async () => {
    const load = vi.fn(() => state);
    const client = new TelemetryClient({ enabled: true }, load, "1");
    const transform = vi.spyOn(client, "hashPrivateRef").mockReturnValue("transformed");
    trackCompanyImported(client, { sourceType: "local", sourceRef: "sample", isPrivate: true });
    trackCompanyImported(client, { sourceType: "local", sourceRef: "public", isPrivate: false });
    await client.flush();

    expect(load).toHaveBeenCalledTimes(1);
    expect(transform).toHaveBeenCalledTimes(1);
    expect(transform).toHaveBeenCalledWith("sample");
    const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(payload.events).toMatchObject([
      { dimensions: { source_type: "local", source_ref: "transformed", source_ref_hashed: true } },
      { dimensions: { source_type: "local", source_ref: "public", source_ref_hashed: false } },
    ]);
  });

  it("never initializes state for a disabled client", async () => {
    const load = vi.fn(() => state);
    const client = new TelemetryClient({ enabled: false }, load, "1");
    trackProjectCreated(client);
    trackCompanyImported(client, { sourceType: "local", sourceRef: "sample", isPrivate: true });
    await client.flush();
    expect(load).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("waits for an automatic batch as well as new events, without resending either", async () => {
    let finish!: () => void;
    const pending = new Promise<Response>((resolve) => {
      finish = () => resolve(new Response());
    });
    vi.mocked(fetch).mockReturnValueOnce(pending);
    const client = new TelemetryClient({ enabled: true }, () => state, "1");
    for (let i = 0; i < 50; i++) trackProjectCreated(client);
    expect(fetch).toHaveBeenCalledTimes(1);
    const done = vi.fn();
    const first = client.flush().then(done);
    trackProjectCreated(client);
    const second = client.flush().then(done);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const settledEarly = done.mock.calls.length;
    finish();
    await Promise.all([first, second]);
    expect(settledEarly).toBe(0);
    expect(done).toHaveBeenCalledTimes(2);
    const sizes = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)).events.length);
    expect(sizes).toEqual([50, 1]);
  });

  it("leaves a failed send settled and does not retry", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    const client = new TelemetryClient({ enabled: true }, () => state, "1");
    trackProjectCreated(client);
    await client.flush();
    await client.flush();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("telemetry defaults", () => {
  beforeEach(() => {
    for (const key of [
      "CI", "CONTINUOUS_INTEGRATION", "BUILD_NUMBER", "GITHUB_ACTIONS", "GITLAB_CI",
      "DO_NOT_TRACK", "PAPERCLIP_TELEMETRY_DISABLED",
    ]) vi.stubEnv(key, undefined);
  });

  it.each(["1", "57", "1024"])("disables telemetry for build number %s", (number) => {
    vi.stubEnv("BUILD_NUMBER", number);
    expect(resolveTelemetryConfig().enabled).toBe(false);
  });

  it("keeps the default when no build number is set", () => {
    expect(resolveTelemetryConfig().enabled).toBe(true);
    vi.stubEnv("BUILD_NUMBER", "");
    expect(resolveTelemetryConfig().enabled).toBe(true);
  });
});
