import { describe, expect, it, vi } from "vitest";
import { createTestHarness } from "../src/testing.js";

function setup() {
  return createTestHarness({
    manifest: {
      id: "acme.test",
      apiVersion: 1,
      version: "1.0.0",
      displayName: "Test",
      description: "Event filter tests",
      author: "Test",
      categories: ["automation"],
      capabilities: ["events.subscribe", "events.emit"],
      entrypoints: { worker: "./worker.js" },
    },
  });
}

describe("test harness event filters", () => {
  it("uses the envelope company even when the payload is empty or disagrees", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    harness.ctx.events.on("issue.created", { companyId: "c1" }, handler);

    await harness.emit("issue.created", {}, { companyId: "c1" });
    await harness.emit("issue.created", { companyId: "c1" }, { companyId: "c2" });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ companyId: "c1" }));
  });

  it("delivers plugin events to a matching company subscription", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    harness.ctx.events.on("plugin.acme.test.*", { companyId: "c1" }, handler);
    await harness.ctx.events.emit("done", "c1", null);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each(["project", "agent"] as const)("matches the primary %s by its entity ID", async (entityType) => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    const filter = { [`${entityType}Id`]: "target" };
    const name = `${entityType}.created` as const;
    harness.ctx.events.on(name, filter, handler);
    await harness.emit(name, {}, { entityType, entityId: "target" });
    await harness.emit(name, filter, { entityType, entityId: "other" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ entityId: "target" }));
  });

  it("still accepts payload-only fixtures and checks every filter", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    const filter = { companyId: "c1", agentId: "a1", projectId: "p1" };
    harness.ctx.events.on("issue.created", filter, handler);
    await harness.emit("issue.created", filter);
    await harness.emit("issue.created", { ...filter, projectId: "other" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ companyId: "c1" }));
  });

  it("uses the test company when neither the envelope nor the payload supplies one", async () => {
    const harness = setup();
    const handler = vi.fn(async () => {});
    harness.ctx.events.on("issue.created", { companyId: "test-company" }, handler);
    await harness.emit("issue.created", null);
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
