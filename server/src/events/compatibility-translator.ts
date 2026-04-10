/**
 * Event compatibility translator.
 *
 * Translates internal events into the shapes expected by
 * the Paperclip UI's live event handlers.
 */

import type { LiveEvent } from "./live-events.js";

export interface UiLiveEvent {
  type: string;
  data: Record<string, unknown>;
}

/**
 * Translate an internal live event to the UI-compatible shape.
 * The Paperclip UI expects events on the WebSocket with a `type` and `data` payload.
 */
export function translateToUiEvent(event: LiveEvent): UiLiveEvent {
  return {
    type: event.type,
    data: {
      ...event.payload,
      companyId: event.companyId,
      timestamp: new Date(event.timestamp).toISOString(),
    },
  };
}
