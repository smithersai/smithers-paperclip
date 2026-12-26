import type { EventFilter, PluginEvent } from "./types.js";

export function allowsEvent(filter: EventFilter, event: PluginEvent): boolean {
  const payload = event.payload as Record<string, unknown> | undefined;

  if (filter.companyId !== undefined) {
    const companyId = event.companyId ?? String(payload?.companyId ?? "");
    if (companyId !== filter.companyId) return false;
  }

  if (filter.projectId !== undefined) {
    const projectId = event.entityType === "project"
      ? event.entityId
      : String(payload?.projectId ?? "");
    if (projectId !== filter.projectId) return false;
  }

  if (filter.agentId !== undefined) {
    const agentId = event.entityType === "agent"
      ? event.entityId
      : String(payload?.agentId ?? "");
    if (agentId !== filter.agentId) return false;
  }

  return true;
}
