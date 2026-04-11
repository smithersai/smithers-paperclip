import { join } from "node:path";
import {
  TelemetryClient,
  loadOrCreateState,
  resolveTelemetryConfig,
  trackProjectCreated,
  trackRoutineCreated,
} from "../../../packages/shared/src/telemetry/index.js";
import type { ServerConfig } from "./config.js";
import { getSqlite } from "./domain/db/client.js";
import { resolveInstancePath } from "./instance.js";

const TELEMETRY_STATE_DIRECTORY = "telemetry";
const TELEMETRY_STATE_FILE = "state.json";
const SERVER_TELEMETRY_VERSION = process.env.PAPERCLIP_VERSION ?? "server-dev";

export interface ServerTelemetry {
  trackProjectCreated(): Promise<void>;
  trackRoutineCreated(): Promise<void>;
  statePath(): string;
}

class ServerTelemetryImpl implements ServerTelemetry {
  private readonly telemetryStateDir: string;

  constructor(private readonly config: ServerConfig) {
    const instancePath = resolveInstancePath(config);
    this.telemetryStateDir = join(instancePath, TELEMETRY_STATE_DIRECTORY);
  }

  statePath(): string {
    return join(this.telemetryStateDir, TELEMETRY_STATE_FILE);
  }

  async trackProjectCreated(): Promise<void> {
    await this.trackWithClient(trackProjectCreated);
  }

  async trackRoutineCreated(): Promise<void> {
    await this.trackWithClient(trackRoutineCreated);
  }

  private async trackWithClient(track: (client: TelemetryClient) => void): Promise<void> {
    const client = new TelemetryClient(
      {
        ...resolveTelemetryConfig({ enabled: this.isTelemetryEnabledForServer() }),
        app: "paperclip-server",
        schemaVersion: "1",
      },
      () => loadOrCreateState(this.telemetryStateDir, SERVER_TELEMETRY_VERSION),
      SERVER_TELEMETRY_VERSION,
    );

    track(client);
    await client.flush();
  }

  private isTelemetryEnabledForServer(): boolean {
    const row = getSqlite()
      .prepare("SELECT value FROM instance_settings WHERE key = ?")
      .get("telemetry_enabled") as { value?: unknown } | undefined;

    if (!row) {
      return this.config.telemetry;
    }

    const parsed = parseBooleanLike(parseStoredValue(row.value));
    return parsed ?? this.config.telemetry;
  }
}

function parseStoredValue(value: unknown): unknown {
  if (typeof value !== "string") {
    return value;
  }

  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function parseBooleanLike(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  if (typeof value !== "string") return null;

  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return false;
  }

  return null;
}

export function createServerTelemetry(config: ServerConfig): ServerTelemetry {
  return new ServerTelemetryImpl(config);
}
