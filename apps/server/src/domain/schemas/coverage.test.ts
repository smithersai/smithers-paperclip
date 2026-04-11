import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  companyScopedSchemaKeys,
  featureGroupSchemaCoverage,
  instanceScopedSchemaKeys,
  productSchemas,
  relationalSchemaKeys,
} from "./index.js";

function loadFeatureGroupKeysFromSpec(): string[] {
  const featuresPath = fileURLToPath(
    new URL("../../../../../.smithers/specs/features.md", import.meta.url),
  );
  const text = readFileSync(featuresPath, "utf8");
  return [...text.matchAll(/^\s{2}([A-Z0-9_]+):\s*\[/gm)].map((match) => match[1]);
}

describe("product schema coverage", () => {
  it("covers every feature group from specs/features.md", () => {
    const specFeatureGroups = loadFeatureGroupKeysFromSpec().sort();
    const coverageFeatureGroups = Object.keys(featureGroupSchemaCoverage).sort();

    expect(coverageFeatureGroups).toEqual(specFeatureGroups);
  });

  it("maps each feature group to known schema keys", () => {
    const knownSchemaKeys = new Set(Object.keys(productSchemas));

    for (const [group, keys] of Object.entries(featureGroupSchemaCoverage)) {
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) {
        expect(
          knownSchemaKeys.has(key),
          `Feature group ${group} references unknown schema key ${key}`,
        ).toBe(true);
      }
    }
  });

  it("keeps schema scope partition complete and non-overlapping", () => {
    const allSchemaKeys = Object.keys(productSchemas);
    const scopeKeySet = new Set([
      ...companyScopedSchemaKeys,
      ...instanceScopedSchemaKeys,
      ...relationalSchemaKeys,
    ]);

    expect(scopeKeySet.size).toBe(allSchemaKeys.length);
    expect([...scopeKeySet].sort()).toEqual(allSchemaKeys.sort());
  });

  it("requires companyId on every company-scoped schema", () => {
    const explicitCompanyScopedExceptions = new Set(["company"]);

    for (const schemaKey of companyScopedSchemaKeys) {
      if (explicitCompanyScopedExceptions.has(schemaKey)) continue;
      const schemaShape = (productSchemas[schemaKey] as any).shape as Record<string, unknown>;
      expect(
        Object.prototype.hasOwnProperty.call(schemaShape, "companyId"),
        `${schemaKey} is company-scoped but missing companyId`,
      ).toBe(true);
    }
  });
});
