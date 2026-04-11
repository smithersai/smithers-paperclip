import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TelemetryClient,
  loadOrCreateState,
  resolveTelemetryConfig,
  trackInstallCompleted,
  trackInstallStarted,
} from "../../../packages/shared/src/telemetry/index.js";

type TelemetrySettings = {
  telemetry_enabled?: boolean;
};

type TelemetryEnvelope = {
  app: string;
  schemaVersion: string;
  installId: string;
  version: string;
  events: Array<{
    name: string;
    occurredAt: string;
    dimensions: Record<string, string | number | boolean>;
  }>;
};

const ORIGINAL_ENV = { ...process.env };
const CI_ENV_VARS = ["CI", "CONTINUOUS_INTEGRATION", "BUILD_NUMBER", "GITHUB_ACTIONS", "GITLAB_CI"];

describe("Telemetry", () => {
  let tempDirs: string[];
  let sentEnvelopes: TelemetryEnvelope[];

  beforeEach(() => {
    tempDirs = [];
    sentEnvelopes = [];

    process.env = { ...ORIGINAL_ENV };
    for (const key of CI_ENV_VARS) {
      delete process.env[key];
    }
    delete process.env.DO_NOT_TRACK;
    delete process.env.PAPERCLIP_TELEMETRY_DISABLED;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body === "string") {
          sentEnvelopes.push(JSON.parse(init.body) as TelemetryEnvelope);
        }
        return { ok: true } as Response;
      }),
    );
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.unstubAllGlobals();
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("telemetry is disabled by default", async () => {
    const settings: TelemetrySettings = { telemetry_enabled: false };
    const stateDir = createTempStateDir(tempDirs);
    const statePath = join(stateDir, "state.json");

    const client = createTelemetryClientFromSettings(settings, stateDir);
    client.track("project.created");
    await client.flush();

    expect(sentEnvelopes).toHaveLength(0);
    expect(existsSync(statePath)).toBe(false);
  });

  it("supports enabling and disabling telemetry via settings", async () => {
    const enabledClient = createTelemetryClientFromSettings(
      { telemetry_enabled: true },
      createTempStateDir(tempDirs),
    );

    enabledClient.track("project.created");
    await enabledClient.flush();

    expect(sentEnvelopes).toHaveLength(1);
    expect(sentEnvelopes[0]?.events).toHaveLength(1);
    expect(sentEnvelopes[0]?.events[0]?.name).toBe("project.created");

    const disabledClient = createTelemetryClientFromSettings(
      { telemetry_enabled: false },
      createTempStateDir(tempDirs),
    );

    disabledClient.track("project.created");
    await disabledClient.flush();

    expect(sentEnvelopes).toHaveLength(1);
  });

  it("applies consent management to telemetry tracking", async () => {
    process.env.DO_NOT_TRACK = "1";
    const noConsentClient = createTelemetryClientFromSettings(
      { telemetry_enabled: true },
      createTempStateDir(tempDirs),
    );

    noConsentClient.track("routine.created");
    await noConsentClient.flush();

    expect(sentEnvelopes).toHaveLength(0);

    delete process.env.DO_NOT_TRACK;
    const withConsentClient = createTelemetryClientFromSettings(
      { telemetry_enabled: true },
      createTempStateDir(tempDirs),
    );

    withConsentClient.track("routine.created");
    await withConsentClient.flush();

    expect(sentEnvelopes).toHaveLength(1);

    process.env.DO_NOT_TRACK = "1";
    const revokedConsentClient = createTelemetryClientFromSettings(
      { telemetry_enabled: true },
      createTempStateDir(tempDirs),
    );

    revokedConsentClient.track("routine.created");
    await revokedConsentClient.flush();

    expect(sentEnvelopes).toHaveLength(1);
  });

  it("records telemetry events when enabled", async () => {
    const stateDir = createTempStateDir(tempDirs);
    const statePath = join(stateDir, "state.json");
    const client = createTelemetryClientFromSettings({ telemetry_enabled: true }, stateDir);

    expect(existsSync(statePath)).toBe(false);

    trackInstallStarted(client);
    trackInstallCompleted(client, { adapterType: "codex_local" });
    client.track("plugin.test_event", {
      source: "e2e",
      retries: 1,
      success: true,
    });

    await client.flush();

    expect(existsSync(statePath)).toBe(true);
    expect(sentEnvelopes).toHaveLength(1);

    const [envelope] = sentEnvelopes;
    expect(envelope.installId.length).toBeGreaterThan(0);
    expect(envelope.events.map((event) => event.name)).toEqual([
      "install.started",
      "install.completed",
      "plugin.test_event",
    ]);
    expect(envelope.events[1]?.dimensions.adapter_type).toBe("codex_local");
    expect(envelope.events[2]?.dimensions).toMatchObject({
      source: "e2e",
      retries: 1,
      success: true,
    });
  });
});

function createTempStateDir(tempDirs: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "paperclip-telemetry-e2e-"));
  tempDirs.push(dir);
  return dir;
}

function createTelemetryClientFromSettings(settings: TelemetrySettings, stateDir: string): TelemetryClient {
  const config = resolveTelemetryConfig({
    enabled: settings.telemetry_enabled === true,
  });

  return new TelemetryClient(
    {
      ...config,
      endpoint: "https://telemetry.paperclip.ing/e2e-test",
      app: "paperclip-e2e",
      schemaVersion: "1",
    },
    () => loadOrCreateState(stateDir, "e2e-test"),
    "e2e-test",
  );
}
