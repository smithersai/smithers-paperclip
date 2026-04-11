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

test("creates a secret via API and lists it (redacted)", async () => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Secret Co ${stamp}`);
  const secret = await createSecret(company.id, `API_KEY_${stamp}`, "supersecretvalue123");

  expect(secret.name).toBe(`API_KEY_${stamp}`);

  // List secrets — values should be redacted
  const secrets = await api<Secret[]>(`/companies/${company.id}/secrets`);
  const found = secrets.find((s) => s.name === `API_KEY_${stamp}`);
  expect(found).toBeTruthy();
  // Value should NOT be in the response (redacted)
  expect(JSON.stringify(found)).not.toContain("supersecretvalue123");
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
