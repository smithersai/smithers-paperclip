#!/usr/bin/env node

import { readFileSync, statSync } from "node:fs";

const FEATURE_SPEC_PATH = ".smithers/specs/features.md";
const MATRIX_PATH = "tests/release-gate/feature-test-matrix.json";
const REQUIRED_LAYERS = new Set(["unit", "integration", "workflow", "ui", "e2e", "smoke"]);

function parseFeatureGroups(markdown) {
  const groups = [];
  for (const line of markdown.split("\n")) {
    const match = line.match(/^\s+([A-Z_]+): \[/);
    if (match) groups.push(match[1]);
  }
  return groups;
}

function fail(message) {
  console.error(`feature-matrix: ${message}`);
  process.exitCode = 1;
}

const featuresMd = readFileSync(FEATURE_SPEC_PATH, "utf8");
const matrix = JSON.parse(readFileSync(MATRIX_PATH, "utf8"));

const featureGroups = parseFeatureGroups(featuresMd);
const matrixGroups = new Map();
for (const group of matrix.groups ?? []) {
  if (matrixGroups.has(group.name)) {
    fail(`duplicate matrix group "${group.name}"`);
  }
  matrixGroups.set(group.name, group);
}
const seenLayers = new Set();

for (const group of featureGroups) {
  if (!matrixGroups.has(group)) {
    fail(`missing matrix entry for feature group "${group}"`);
    continue;
  }
  const entry = matrixGroups.get(group);
  if (typeof entry.owner !== "string" || entry.owner.trim() === "") {
    fail(`feature group "${group}" has no owner`);
  }
  if (!Array.isArray(entry.verificationPaths) || entry.verificationPaths.length === 0) {
    fail(`feature group "${group}" has no verification paths`);
    continue;
  }
  for (const verification of entry.verificationPaths) {
    if (!verification || typeof verification !== "object") {
      fail(`feature group "${group}" contains an invalid verification object`);
      continue;
    }
    if (!REQUIRED_LAYERS.has(verification.layer)) {
      fail(
        `feature group "${group}" uses unknown verification layer "${verification.layer}"`,
      );
      continue;
    }
    if (typeof verification.path !== "string" || verification.path.trim() === "") {
      fail(`feature group "${group}" has a verification path with an empty file path`);
      continue;
    }
    if (!statSync(verification.path, { throwIfNoEntry: false })?.isFile()) {
      fail(
        `feature group "${group}" references missing verification file "${verification.path}"`,
      );
    }
    seenLayers.add(verification.layer);
  }
}

for (const matrixGroupName of matrixGroups.keys()) {
  if (!featureGroups.includes(matrixGroupName)) {
    fail(`matrix contains unknown feature group "${matrixGroupName}"`);
  }
}

for (const layer of REQUIRED_LAYERS) {
  if (!seenLayers.has(layer)) {
    fail(`matrix is missing at least one "${layer}" verification path`);
  }
}

if (process.exitCode && process.exitCode !== 0) {
  process.exit(process.exitCode);
}

console.log(
  `feature-matrix: ${featureGroups.length} feature groups validated (${seenLayers.size} layers covered)`,
);
