import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, getSqlite, initDatabase } from "../db/client.js";
import { migrateDatabase } from "../db/migrate.js";
import { agentService } from "./agent-service.js";
import { companyService } from "./company-service.js";
import { issueService } from "./issue-service.js";

describe("cycle checks on persisted relationships", () => {
  let companyId: string;

  beforeEach(async () => {
    closeDatabase();
    await migrateDatabase(initDatabase({ path: ":memory:" }));
    companyId = companyService.create({ name: "Release team" })!.id;
  });

  afterEach(() => closeDatabase());

  function block(from: string, to: string) {
    issueService.addRelation(companyId, from, to, "blocks");
  }

  function relations() {
    return getSqlite().prepare("SELECT * FROM issue_relations ORDER BY rowid").all();
  }

  function createDiamond() {
    const issue = (title: string): string => issueService.create(companyId, { title })!.id;
    const plan = issue("Plan");
    const build = issue("Build");
    const docs = issue("Write docs");
    const ship = issue("Ship");
    block(plan, build);
    block(plan, docs);
    block(build, ship);
    block(docs, ship);
    return { plan, build, docs, ship };
  }

  it("allows a shortcut through a diamond but preserves all rows on a cycle or retry", () => {
    const { plan, build, docs, ship } = createDiamond();
    const diamond = relations();
    expect(diamond).toMatchObject([
      { source_issue_id: plan, target_issue_id: build },
      { source_issue_id: plan, target_issue_id: docs },
      { source_issue_id: build, target_issue_id: ship },
      { source_issue_id: docs, target_issue_id: ship },
    ]);

    expect(() => block(ship, plan)).toThrow("Adding this blocks relation would create a cycle");
    expect(relations()).toEqual(diamond);
    block(plan, ship);
    const withShortcut = relations();
    expect(withShortcut).toEqual([
      ...diamond,
      expect.objectContaining({
        company_id: companyId,
        source_issue_id: plan,
        target_issue_id: ship,
        relation_type: "blocks",
      }),
    ]);
    block(plan, ship);
    expect(relations()).toEqual(withShortcut);
  });

  it("allows the reverse dependency only after deleting the last intervening issue", () => {
    const { plan, build, docs, ship } = createDiamond();
    issueService.delete(companyId, build);
    expect(() => block(ship, plan)).toThrow("Adding this blocks relation would create a cycle");
    expect(() => block(build, ship)).toThrow("Issue not found");
    expect(() => block(plan, build)).toThrow("Issue not found");
    expect(relations()).toMatchObject([
      { source_issue_id: plan, target_issue_id: docs },
      { source_issue_id: docs, target_issue_id: ship },
    ]);

    issueService.delete(companyId, docs);
    expect(relations()).toEqual([]);
    expect(() => block(ship, ship)).toThrow("Adding this blocks relation would create a cycle");
    block(ship, plan);
    expect(relations()).toMatchObject([{ source_issue_id: ship, target_issue_id: plan }]);
  });

  it("rejects a combined rename and cyclic move, then permits it after detaching the subtree", () => {
    const agent = (name: string, reportsTo?: string): string =>
      agentService.create(companyId, { name, reportsTo })!.id;
    const director = agent("Director");
    const lead = agent("Lead", director);
    const engineer = agent("Engineer", lead);
    const trainee = agent("Trainee", engineer);
    const moveLead = () => agentService.update(companyId, lead, { name: "Reviewer", reportsTo: trainee });

    const before = agentService.getById(companyId, lead);
    expect(before).toMatchObject({ name: "Lead", urlKey: "lead", reportsTo: director });
    expect(moveLead).toThrow("Cycle detected in reporting chain");
    expect(agentService.getById(companyId, lead)).toEqual(before);

    agentService.update(companyId, engineer, { reportsTo: null });
    moveLead();
    expect(agentService.getById(companyId, lead)).toMatchObject({
      name: "Reviewer",
      urlKey: "reviewer",
      reportsTo: trainee,
    });
    expect(agentService.getById(companyId, trainee)?.reportsTo).toBe(engineer);
    expect(() => agentService.update(companyId, engineer, { reportsTo: lead })).toThrow(
      "Cycle detected in reporting chain",
    );
    expect(agentService.getById(companyId, engineer)?.reportsTo).toBeNull();
  });
});
