import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { closeDatabase, getSqlite, initDatabase } from "../db/client.js";
import { migrateDatabase } from "../db/migrate.js";
import { initSecrets, resetSecretsForTest } from "../../secrets/index.js";
import { agentService } from "./agent-service.js";
import { approvalService } from "./approval-service.js";
import { assetService } from "./asset-service.js";
import { budgetService } from "./budget-service.js";
import { companyService } from "./company-service.js";
import { costService } from "./cost-service.js";
import { issueService } from "./issue-service.js";
import { projectService } from "./project-service.js";
import { routineService } from "./routine-service.js";
import { secretService } from "./secret-service.js";

describe("service company-boundary invariants", () => {
  beforeEach(async () => {
    closeDatabase();
    const db = initDatabase({ path: ":memory:" });
    await migrateDatabase(db);
    initSecrets("test-service-boundary-invariants");
  });

  afterEach(() => {
    resetSecretsForTest();
    closeDatabase();
  });

  it("rejects routine references that cross company boundaries", () => {
    const companyA = companyService.create({ name: "Company A" });
    const companyB = companyService.create({ name: "Company B" });
    if (!companyA?.id || !companyB?.id) throw new Error("failed to create companies");

    const projectA = projectService.create(companyA.id, { name: "Project A" });
    if (!projectA?.id) throw new Error("failed to create project");

    expect(() =>
      routineService.create(companyB.id, {
        title: "Cross-company routine",
        projectId: projectA.id,
      }),
    ).toThrow(`Project does not belong to company ${companyB.id}`);
  });

  it("rejects pending-approval or terminated routine assignees", () => {
    const company = companyService.create({ name: "Routine Assignee Co" });
    if (!company?.id) throw new Error("failed to create company");
    const agent = agentService.create(company.id, { name: "Pending Agent" });
    if (!agent?.id) throw new Error("failed to create agent");

    getSqlite()
      .prepare("UPDATE agents SET status = 'pending_approval' WHERE id = ? AND company_id = ?")
      .run(agent.id, company.id);

    expect(() =>
      routineService.create(company.id, {
        title: "Routine with pending assignee",
        assigneeId: agent.id,
      }),
    ).toThrow("Pending approval and terminated agents cannot be assigned to routines");
  });

  it("rejects pending-approval issue assignees", () => {
    const company = companyService.create({ name: "Issue Assignee Co" });
    if (!company?.id) throw new Error("failed to create company");
    const agent = agentService.create(company.id, { name: "Issue Agent" });
    const issue = issueService.create(company.id, { title: "Issue 1" });
    if (!agent?.id || !issue?.id) throw new Error("failed to create issue setup");

    getSqlite()
      .prepare("UPDATE agents SET status = 'pending_approval' WHERE id = ? AND company_id = ?")
      .run(agent.id, company.id);

    expect(() =>
      issueService.update(company.id, issue.id, {
        agentAssigneeId: agent.id,
      }),
    ).toThrow("Pending approval and terminated agents cannot be assigned to issues");
  });

  it("rejects approvals linked to issues in another company", () => {
    const companyA = companyService.create({ name: "Approval Company A" });
    const companyB = companyService.create({ name: "Approval Company B" });
    if (!companyA?.id || !companyB?.id) throw new Error("failed to create companies");

    const issueA = issueService.create(companyA.id, { title: "Issue A" });
    if (!issueA?.id) throw new Error("failed to create issue");

    expect(() =>
      approvalService.create(companyB.id, {
        type: "request_board_approval",
        title: "Cross-company approval",
        requesterId: "system",
        requesterType: "system",
        linkedIssueId: issueA.id,
      }),
    ).toThrow(`Issue does not belong to company ${companyB.id}`);
  });

  it("rejects cross-company cost attribution entities", () => {
    const companyA = companyService.create({ name: "Costs A" });
    const companyB = companyService.create({ name: "Costs B" });
    if (!companyA?.id || !companyB?.id) throw new Error("failed to create companies");
    const agentA = agentService.create(companyA.id, { name: "Cost Agent A" });
    if (!agentA?.id) throw new Error("failed to create agent");

    expect(() =>
      costService.recordCost(companyB.id, {
        agentId: agentA.id,
        costCents: 100,
      }),
    ).toThrow(`Agent does not belong to company ${companyB.id}`);
  });

  it("rejects budget policy scoped entities from another company", () => {
    const companyA = companyService.create({ name: "Budget A" });
    const companyB = companyService.create({ name: "Budget B" });
    if (!companyA?.id || !companyB?.id) throw new Error("failed to create companies");
    const agentA = agentService.create(companyA.id, { name: "Budget Agent A" });
    if (!agentA?.id) throw new Error("failed to create agent");

    expect(() =>
      budgetService.create(companyB.id, {
        scope: "agent",
        scopeId: agentA.id,
        amount: 100,
        hardStop: true,
      }),
    ).toThrow(`Agent does not belong to company ${companyB.id}`);
  });

  it("rejects webhook trigger secrets that belong to another company", () => {
    const companyA = companyService.create({ name: "Trigger A" });
    const companyB = companyService.create({ name: "Trigger B" });
    if (!companyA?.id || !companyB?.id) throw new Error("failed to create companies");

    const routineB = routineService.create(companyB.id, { title: "Routine B" });
    if (!routineB?.id) throw new Error("failed to create routine");

    const secretId = randomUUID();
    const now = Math.floor(Date.now() / 1000);
    getSqlite()
      .prepare(
        `INSERT INTO company_secrets (id, company_id, name, description, provider, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'local', ?, ?)`,
      )
      .run(secretId, companyA.id, "WEBHOOK_SECRET_A", "Cross-company trigger secret", now, now);

    expect(() =>
      routineService.addTrigger(companyB.id, routineB.id, {
        type: "webhook",
        secretId,
      }),
    ).toThrow(`Secret does not belong to company ${companyB.id}`);
  });

  it("rejects rotating secrets across company boundaries", () => {
    const companyA = companyService.create({ name: "Secret Company A" });
    const companyB = companyService.create({ name: "Secret Company B" });
    if (!companyA?.id || !companyB?.id) throw new Error("failed to create companies");

    const secret = secretService.create(companyA.id, {
      name: "API_TOKEN",
      value: "initial-token",
    });
    if (!secret?.id) throw new Error("failed to create secret");

    expect(() => {
      secretService.rotate(companyB.id, secret.id, "cross-company-rotate");
    }).toThrow(`Secret does not belong to company ${companyB.id}`);

    const versionRows = getSqlite()
      .prepare("SELECT company_id, version FROM secret_versions WHERE secret_id = ? ORDER BY version ASC")
      .all(secret.id) as Array<{ company_id: string; version: number }>;
    expect(versionRows).toHaveLength(1);
    expect(versionRows[0]?.company_id).toBe(companyA.id);
    expect(versionRows[0]?.version).toBe(1);
  });

  it("rejects cross-company asset reads and deletes", () => {
    const companyA = companyService.create({ name: "Asset Company A" });
    const companyB = companyService.create({ name: "Asset Company B" });
    if (!companyA?.id || !companyB?.id) throw new Error("failed to create companies");

    const asset = assetService.create(companyA.id, {
      objectKey: "artifact-a",
      contentType: "text/plain",
      byteSize: 12,
    });
    if (!asset?.id) throw new Error("failed to create asset");

    expect(assetService.getById(companyA.id, asset.id)?.id).toBe(asset.id);
    expect(assetService.getById(companyB.id, asset.id)).toBeNull();

    expect(() => {
      assetService.delete(companyB.id, asset.id);
    }).toThrow(`Asset does not belong to company ${companyB.id}`);

    expect(assetService.getById(companyA.id, asset.id)?.id).toBe(asset.id);
  });
});
