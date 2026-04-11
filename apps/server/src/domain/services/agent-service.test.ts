import { afterEach, describe, expect, it } from "vitest";
import { closeDatabase, getSqlite, initDatabase } from "../db/client.js";
import { migrateDatabase } from "../db/migrate.js";
import { agentService } from "./agent-service.js";
import { companyService } from "./company-service.js";

describe("agentService shortname invariants", () => {
  afterEach(() => {
    closeDatabase();
  });

  it("blocks shortname collisions with active or paused agents", async () => {
    initDatabase({ path: ":memory:" });
    await migrateDatabase(getSqlite());

    const company = companyService.create({ name: "Acme" });
    expect(company?.id).toBeTruthy();
    const companyId = String(company?.id);

    const first = agentService.create(companyId, { name: "QA" });
    expect(first?.urlKey).toBe("qa");

    expect(() => agentService.create(companyId, { name: "QA" })).toThrow(/already exists/i);

    const paused = agentService.pause(companyId, String(first?.id));
    expect(paused?.status).toBe("paused");
    expect(() => agentService.create(companyId, { name: "QA" })).toThrow(/already exists/i);
  });

  it("allows shortname reuse after termination", async () => {
    initDatabase({ path: ":memory:" });
    await migrateDatabase(getSqlite());

    const company = companyService.create({ name: "Acme" });
    expect(company?.id).toBeTruthy();
    const companyId = String(company?.id);

    const terminated = agentService.create(companyId, { name: "Release Manager" });
    expect(terminated?.urlKey).toBe("release-manager");
    const ended = agentService.terminate(companyId, String(terminated?.id));
    expect(ended?.status).toBe("terminated");

    const replacement = agentService.create(companyId, { name: "Release Manager" });
    expect(replacement?.urlKey).toBe("release-manager");
    expect(replacement?.id).not.toBe(terminated?.id);
  });
});
