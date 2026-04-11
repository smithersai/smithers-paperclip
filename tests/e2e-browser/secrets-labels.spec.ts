import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createLabel,
  createSecret,
  attachFailureDiagnostics,
  api,
  type Label,
  type Secret,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("secrets API endpoint returns empty list for a new company", async () => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Secret Co ${stamp}`);

  // List secrets for a fresh company
  const secrets = await api<Secret[]>(`/companies/${company.id}/secrets`);
  expect(Array.isArray(secrets)).toBe(true);
  expect(secrets.length).toBe(0);
});

test("creates a label via API and it appears in the label list", async () => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Label Co ${stamp}`);
  const label = await createLabel(company.id, `bug-${stamp}`, "#ef4444");

  const labels = await api<Label[]>(`/companies/${company.id}/labels`);
  const found = labels.find((l) => l.name === `bug-${stamp}`);
  expect(found).toBeTruthy();
  expect(found?.color).toBe("#ef4444");
});

test("deletes a label and it no longer appears in the list", async () => {
  const stamp = Date.now();
  const company = await createCompany(`E2E DelLabel Co ${stamp}`);
  const label = await createLabel(company.id, `temp-${stamp}`, "#f59e0b");

  await api<void>(`/companies/${company.id}/labels/${label.id}`, { method: "DELETE" });

  const labels = await api<Label[]>(`/companies/${company.id}/labels`);
  expect(labels.find((l) => l.id === label.id)).toBeUndefined();
});
