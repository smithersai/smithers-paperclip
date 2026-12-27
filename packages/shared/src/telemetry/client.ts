import { createHash } from "node:crypto";
import type {
  TelemetryConfig,
  TelemetryEvent,
  TelemetryEventName,
  TelemetryState,
} from "./types.js";

const DEFAULT_ENDPOINT = "https://telemetry.paperclip.ing/ingest";
const BATCH_SIZE = 50;
const SEND_TIMEOUT_MS = 5_000;

export class TelemetryClient {
  private readonly queue: TelemetryEvent[] = [];
  private readonly inFlight = new Set<Promise<void>>();
  private readonly config: TelemetryConfig;
  private readonly stateFactory: () => TelemetryState;
  private readonly version: string;
  private state: TelemetryState | null = null;
  private flushInterval: ReturnType<typeof setInterval> | null = null;

  constructor(config: TelemetryConfig, stateFactory: () => TelemetryState, version: string) {
    this.config = config;
    this.stateFactory = stateFactory;
    this.version = version;
  }

  track(
    eventName: TelemetryEventName,
    dimensions?: TelemetryEvent["dimensions"] | (() => TelemetryEvent["dimensions"]),
  ): void {
    if (!this.config.enabled) return;
    let eventDimensions: TelemetryEvent["dimensions"];
    try {
      this.getState();
      eventDimensions = typeof dimensions === "function" ? dimensions() : dimensions ?? {};
    } catch {
      // State or dimensions unavailable. Drop this event and try again next time.
      return;
    }

    this.queue.push({
      name: eventName,
      occurredAt: new Date().toISOString(),
      dimensions: eventDimensions,
    });

    if (this.queue.length >= BATCH_SIZE) this.sendQueuedEvents();
  }

  async flush(): Promise<void> {
    this.sendQueuedEvents();
    // An automatic flush may already have emptied the queue before shutdown.
    await Promise.all(this.inFlight);
  }

  private sendQueuedEvents(): void {
    if (!this.config.enabled || !this.state || this.queue.length === 0) return;
    const request = this.send(this.queue.splice(0), this.state);
    this.inFlight.add(request);
    void request.finally(() => this.inFlight.delete(request));
  }

  private async send(events: TelemetryEvent[], state: TelemetryState): Promise<void> {
    const endpoint = this.config.endpoint ?? DEFAULT_ENDPOINT;
    const app = this.config.app ?? "paperclip";
    const schemaVersion = this.config.schemaVersion ?? "1";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
    try {
      await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app,
          schemaVersion,
          installId: state.installId,
          version: this.version,
          events,
        }),
        signal: controller.signal,
      });
    } catch {
      // Fire-and-forget: silent failure, no retries
    } finally {
      clearTimeout(timer);
    }
  }

  startPeriodicFlush(intervalMs: number = 60_000): void {
    if (this.flushInterval) return;
    this.flushInterval = setInterval(() => {
      void this.flush();
    }, intervalMs);
    // Allow the process to exit even if the interval is still active
    if (typeof this.flushInterval === "object" && "unref" in this.flushInterval) {
      this.flushInterval.unref();
    }
  }

  stop(): void {
    if (this.flushInterval) {
      clearInterval(this.flushInterval);
      this.flushInterval = null;
    }
  }

  hashPrivateRef(value: string): string {
    const state = this.getState();
    return createHash("sha256")
      .update(state.salt + value)
      .digest("hex")
      .slice(0, 16);
  }

  private getState(): TelemetryState {
    if (!this.state) {
      this.state = this.stateFactory();
    }
    return this.state;
  }
}
