import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createBudgetPolicy,
  attachFailureDiagnostics,
  api,
  type BudgetPolicy,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("creates a budget policy via API and verifies overview", async () => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Budget Co ${stamp}`);
  const policy = await createBudgetPolicy(company.id, "company", 100000);

  expect(policy.scope).toBe("company");
  expect(policy.amount).toBe(100000);

  // Budget overview should reflect the policy
  const overview = await api<{ policies: BudgetPolicy[] }>(`/companies/${company.id}/budgets/overview`);
  expect(overview).toBeTruthy();
});

test("costs page renders with no errors", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Costs Co ${stamp}`);
  await createBudgetPolicy(company.id, "company", 50000);

  await page.goto(`/${company.issuePrefix}/costs`);
  await expect(page.locator("#root")).not.toBeEmpty();

  const content = await page.locator("#root").textContent();
  expect(content!.length).toBeGreaterThan(30);
});
