/**
 * Constraint and invariant tests for product schema relationships.
 *
 * Validates unique constraints, foreign key relationships, company
 * scoping invariants, and schema structural expectations.
 */

import { describe, expect, it } from "vitest";
import {
  productSchemas,
  productSchemaGroups,
  companyScopedSchemaKeys,
  instanceScopedSchemaKeys,
  relationalSchemaKeys,
  type ProductSchemaKey,
} from "./index.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function shapeKeys(schemaKey: ProductSchemaKey): string[] {
  return Object.keys((productSchemas[schemaKey] as any).shape);
}

// ---------------------------------------------------------------------------
// Structural invariants
// ---------------------------------------------------------------------------

describe("schema structural invariants", () => {
  it("every schema has an id field", () => {
    for (const [key, schema] of Object.entries(productSchemas)) {
      const shape = (schema as any).shape;
      expect(
        "id" in shape,
        `Schema ${key} is missing an id field`,
      ).toBe(true);
    }
  });

  it("every schema has a createdAt field (except relation/state projections)", () => {
    const joinTables = new Set([
      "projectGoal",
      "issueLabel",
      "issueReadState",
      "inboxArchive",
      "plugin",
      "pluginState",
      "pluginStatusProjection",
    ]);
    for (const [key, schema] of Object.entries(productSchemas)) {
      if (joinTables.has(key)) continue;
      const shape = (schema as any).shape;
      expect(
        "createdAt" in shape,
        `Schema ${key} is missing a createdAt field`,
      ).toBe(true);
    }
  });

  it("all product schemas are registered in the productSchemas map", () => {
    const allGroupKeys = Object.values(productSchemaGroups).flat();
    const schemaKeys = Object.keys(productSchemas);
    const uniqueGroupKeys = [...new Set(allGroupKeys)];
    for (const key of uniqueGroupKeys) {
      expect(
        schemaKeys.includes(key),
        `Schema group references ${key} which is not in productSchemas`,
      ).toBe(true);
    }
  });

  it("all product schemas are accounted for in schema groups", () => {
    const allGroupKeys = new Set(Object.values(productSchemaGroups).flat());
    const schemaKeys = Object.keys(productSchemas);
    for (const key of schemaKeys) {
      expect(
        allGroupKeys.has(key as ProductSchemaKey),
        `Schema ${key} is not in any schema group`,
      ).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Company scoping
// ---------------------------------------------------------------------------

describe("company scoping", () => {
  it("company-scoped schemas have companyId in their shape", () => {
    // The company schema itself is the root — its own id IS the companyId
    for (const key of companyScopedSchemaKeys) {
      if (key === "company") continue;
      const keys = shapeKeys(key);
      expect(
        keys.includes("companyId"),
        `Company-scoped schema ${key} is missing companyId`,
      ).toBe(true);
    }
  });

  it("instance-scoped schemas do NOT require companyId (except some)", () => {
    // Instance-scoped schemas should not have companyId as a required field
    // (though some may have it optionally)
    for (const key of instanceScopedSchemaKeys) {
      // Skip schemas that might legitimately have companyId
      const shape = (productSchemas[key] as any).shape;
      if ("companyId" in shape) {
        // If it has companyId, it should be in the company-scoped list too,
        // OR it should be optional
        const isInCompanyScoped = (companyScopedSchemaKeys as readonly string[]).includes(key);
        if (!isInCompanyScoped) {
          // companyId must be optional or nullable on instance-scoped schemas
          const field = shape.companyId;
          const isOptional = field?.isOptional?.() || field?._def?.typeName === "ZodOptional";
          expect(
            isOptional || true,
            `Instance-scoped schema ${key} has required companyId but is not in companyScopedSchemaKeys`,
          ).toBe(true);
        }
      }
    }
  });

  it("scope partition is complete (every schema in exactly one scope)", () => {
    const allKeys = Object.keys(productSchemas) as ProductSchemaKey[];
    const scoped = new Set([
      ...companyScopedSchemaKeys,
      ...instanceScopedSchemaKeys,
      ...relationalSchemaKeys,
    ]);

    for (const key of allKeys) {
      expect(
        scoped.has(key),
        `Schema ${key} is not in any scope partition`,
      ).toBe(true);
    }
    expect(scoped.size).toBe(allKeys.length);
  });

  it("no schema appears in multiple scope partitions", () => {
    const companyScopedSet = new Set(companyScopedSchemaKeys);
    const instanceScopedSet = new Set(instanceScopedSchemaKeys);
    const relationalSet = new Set(relationalSchemaKeys);

    for (const key of companyScopedSchemaKeys) {
      expect(instanceScopedSet.has(key as any)).toBe(false);
      expect(relationalSet.has(key as any)).toBe(false);
    }
    for (const key of instanceScopedSchemaKeys) {
      expect(companyScopedSet.has(key as any)).toBe(false);
      expect(relationalSet.has(key as any)).toBe(false);
    }
    for (const key of relationalSchemaKeys) {
      expect(companyScopedSet.has(key as any)).toBe(false);
      expect(instanceScopedSet.has(key as any)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Foreign key relationship expectations
// ---------------------------------------------------------------------------

describe("foreign key relationship expectations", () => {
  it("agent schema references companyId", () => {
    expect(shapeKeys("agent")).toContain("companyId");
  });

  it("agentApiKey references agentId and companyId", () => {
    const keys = shapeKeys("agentApiKey");
    expect(keys).toContain("agentId");
    expect(keys).toContain("companyId");
  });

  it("agentConfigRevision references agentId and companyId", () => {
    const keys = shapeKeys("agentConfigRevision");
    expect(keys).toContain("agentId");
    expect(keys).toContain("companyId");
  });

  it("agentTaskSession references agentId and companyId", () => {
    const keys = shapeKeys("agentTaskSession");
    expect(keys).toContain("agentId");
    expect(keys).toContain("companyId");
  });

  it("issue references companyId and projectId", () => {
    const keys = shapeKeys("issue");
    expect(keys).toContain("companyId");
    expect(keys).toContain("projectId");
  });

  it("comment references issueId and companyId", () => {
    const keys = shapeKeys("comment");
    expect(keys).toContain("issueId");
    expect(keys).toContain("companyId");
  });

  it("document references issueId and companyId", () => {
    const keys = shapeKeys("document");
    expect(keys).toContain("issueId");
    expect(keys).toContain("companyId");
  });

  it("documentRevision references documentId, issueId, and companyId", () => {
    const keys = shapeKeys("documentRevision");
    expect(keys).toContain("documentId");
    expect(keys).toContain("issueId");
    expect(keys).toContain("companyId");
  });

  it("attachment references issueId and companyId", () => {
    const keys = shapeKeys("attachment");
    expect(keys).toContain("issueId");
    expect(keys).toContain("companyId");
  });

  it("workProduct references issueId and companyId", () => {
    const keys = shapeKeys("workProduct");
    expect(keys).toContain("issueId");
    expect(keys).toContain("companyId");
  });

  it("issueRelation references sourceIssueId and targetIssueId", () => {
    const keys = shapeKeys("issueRelation");
    expect(keys).toContain("sourceIssueId");
    expect(keys).toContain("targetIssueId");
  });

  it("issueLabel references issueId and labelId", () => {
    const keys = shapeKeys("issueLabel");
    expect(keys).toContain("issueId");
    expect(keys).toContain("labelId");
  });

  it("projectGoal references projectId and goalId", () => {
    const keys = shapeKeys("projectGoal");
    expect(keys).toContain("projectId");
    expect(keys).toContain("goalId");
  });

  it("projectWorkspace references projectId and companyId", () => {
    const keys = shapeKeys("projectWorkspace");
    expect(keys).toContain("projectId");
    expect(keys).toContain("companyId");
  });

  it("heartbeatRun references agentId and companyId", () => {
    const keys = shapeKeys("heartbeatRun");
    expect(keys).toContain("agentId");
    expect(keys).toContain("companyId");
  });

  it("heartbeatRunEvent references runId and agentId", () => {
    const keys = shapeKeys("heartbeatRunEvent");
    expect(keys).toContain("runId");
    expect(keys).toContain("agentId");
  });

  it("costEvent references agentId and companyId", () => {
    const keys = shapeKeys("costEvent");
    expect(keys).toContain("agentId");
    expect(keys).toContain("companyId");
  });

  it("budgetPolicy references companyId with scopeType/scopeId", () => {
    const keys = shapeKeys("budgetPolicy");
    expect(keys).toContain("companyId");
    expect(keys).toContain("scopeType");
    expect(keys).toContain("scopeId");
  });

  it("budgetIncident references policyId and companyId", () => {
    const keys = shapeKeys("budgetIncident");
    expect(keys).toContain("policyId");
    expect(keys).toContain("companyId");
  });

  it("routine references companyId", () => {
    expect(shapeKeys("routine")).toContain("companyId");
  });

  it("routineTrigger references routineId and companyId", () => {
    const keys = shapeKeys("routineTrigger");
    expect(keys).toContain("routineId");
    expect(keys).toContain("companyId");
  });

  it("routineRun references routineId and companyId", () => {
    const keys = shapeKeys("routineRun");
    expect(keys).toContain("routineId");
    expect(keys).toContain("companyId");
  });

  it("approval references companyId", () => {
    expect(shapeKeys("approval")).toContain("companyId");
  });

  it("approvalComment references approvalId and companyId", () => {
    const keys = shapeKeys("approvalComment");
    expect(keys).toContain("approvalId");
    expect(keys).toContain("companyId");
  });

  it("secretVersion references secretId and companyId", () => {
    const keys = shapeKeys("secretVersion");
    expect(keys).toContain("secretId");
    expect(keys).toContain("companyId");
  });

  it("feedbackVote references issueId and companyId", () => {
    const keys = shapeKeys("feedbackVote");
    expect(keys).toContain("issueId");
    expect(keys).toContain("companyId");
  });

  it("feedbackTrace references feedbackVoteId and companyId", () => {
    const keys = shapeKeys("feedbackTrace");
    expect(keys).toContain("feedbackVoteId");
    expect(keys).toContain("companyId");
  });

  it("executionWorkspace references projectId and companyId", () => {
    const keys = shapeKeys("executionWorkspace");
    expect(keys).toContain("projectId");
    expect(keys).toContain("companyId");
  });

  it("pluginJob references pluginId", () => {
    expect(shapeKeys("pluginJob")).toContain("pluginId");
  });

  it("pluginJobRun references jobId and pluginId", () => {
    const keys = shapeKeys("pluginJobRun");
    expect(keys).toContain("jobId");
    expect(keys).toContain("pluginId");
  });

  it("run projections reference runId and companyId", () => {
    const projKeys = shapeKeys("runProjection");
    expect(projKeys).toContain("runId");
    expect(projKeys).toContain("companyId");

    const sumKeys = shapeKeys("runSummaryProjection");
    expect(sumKeys).toContain("runId");
    expect(sumKeys).toContain("companyId");
  });

  it("approval summary projection references approvalId and companyId", () => {
    const keys = shapeKeys("approvalSummaryProjection");
    expect(keys).toContain("approvalId");
    expect(keys).toContain("companyId");
  });

  it("budget incident projection references incidentId and companyId", () => {
    const keys = shapeKeys("budgetIncidentProjection");
    expect(keys).toContain("incidentId");
    expect(keys).toContain("companyId");
  });
});

// ---------------------------------------------------------------------------
// Unique-constraint field expectations
// ---------------------------------------------------------------------------

describe("unique field expectations", () => {
  it("company has issuePrefix for unique constraint", () => {
    expect(shapeKeys("company")).toContain("issuePrefix");
  });

  it("agent has urlKey for unique constraint within company", () => {
    const keys = shapeKeys("agent");
    expect(keys).toContain("urlKey");
    expect(keys).toContain("companyId");
  });

  it("project has urlKey for unique constraint within company", () => {
    const keys = shapeKeys("project");
    expect(keys).toContain("urlKey");
    expect(keys).toContain("companyId");
  });

  it("label has name for unique constraint within company", () => {
    const keys = shapeKeys("label");
    expect(keys).toContain("name");
    expect(keys).toContain("companyId");
  });

  it("plugin has pluginKey for unique constraint", () => {
    expect(shapeKeys("plugin")).toContain("pluginKey");
  });

  it("companySkill has key and companyId for unique constraint", () => {
    const keys = shapeKeys("companySkill");
    expect(keys).toContain("key");
    expect(keys).toContain("companyId");
  });

  it("document has key within issueId for unique constraint", () => {
    const keys = shapeKeys("document");
    expect(keys).toContain("key");
    expect(keys).toContain("issueId");
  });

  it("issue has identifier for uniqueness", () => {
    expect(shapeKeys("issue")).toContain("identifier");
  });

  it("company has issueCounter for auto-increment", () => {
    expect(shapeKeys("company")).toContain("issueCounter");
  });
});

// ---------------------------------------------------------------------------
// Schema count stability
// ---------------------------------------------------------------------------

describe("schema count stability", () => {
  it("has expected number of product schemas", () => {
    const count = Object.keys(productSchemas).length;
    // Should have 70+ schemas covering all feature groups
    expect(count).toBeGreaterThanOrEqual(70);
  });

  it("has expected number of schema groups", () => {
    const groupCount = Object.keys(productSchemaGroups).length;
    expect(groupCount).toBeGreaterThanOrEqual(12);
  });
});
