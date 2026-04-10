/**
 * Live events system.
 *
 * WebSocket-based real-time event broadcasting.
 * Clients subscribe by company ID and receive typed events.
 */

import { EventEmitter } from "node:events";

export interface LiveEvent {
  type: string;
  companyId: string;
  payload: Record<string, unknown>;
  timestamp: number;
}

class LiveEventBus extends EventEmitter {
  publish(event: LiveEvent) {
    this.emit(`company:${event.companyId}`, event);
    this.emit("*", event);
  }

  subscribe(companyId: string, handler: (event: LiveEvent) => void) {
    this.on(`company:${companyId}`, handler);
    return () => this.off(`company:${companyId}`, handler);
  }
}

export const liveEventBus = new LiveEventBus();

// Helper functions for common event types
export function emitAgentStatus(companyId: string, agentId: string, status: string) {
  liveEventBus.publish({
    type: "agent.status",
    companyId,
    payload: { agentId, status },
    timestamp: Date.now(),
  });
}

export function emitRunStatus(companyId: string, runId: string, status: string, agentId: string) {
  liveEventBus.publish({
    type: "heartbeat.run.status",
    companyId,
    payload: { runId, status, agentId },
    timestamp: Date.now(),
  });
}

export function emitRunQueued(companyId: string, runId: string, agentId: string) {
  liveEventBus.publish({
    type: "heartbeat.run.queued",
    companyId,
    payload: { runId, agentId },
    timestamp: Date.now(),
  });
}

export function emitActivity(companyId: string, action: string, entityType: string, entityId: string, details?: Record<string, unknown>) {
  liveEventBus.publish({
    type: "activity.logged",
    companyId,
    payload: { action, entityType, entityId, ...details },
    timestamp: Date.now(),
  });
}

export function emitIssueUpdate(companyId: string, issueId: string, changes: Record<string, unknown>) {
  liveEventBus.publish({
    type: "issue.updated",
    companyId,
    payload: { issueId, ...changes },
    timestamp: Date.now(),
  });
}
