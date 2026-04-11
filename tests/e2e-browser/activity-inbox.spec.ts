import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createAgent,
  createIssue,
  attachFailureDiagnostics,
  api,
  type ActivityEvent,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("activity page shows events after creating entities", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Activity Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Activity Agent ${stamp}`);
  await createIssue(company.id, agent.id, `E2E Activity Issue ${stamp}`);

  // Verify activity events were created via API
  const events = await api<ActivityEvent[]>(`/companies/${company.id}/activity`);
  expect(events.length).toBeGreaterThan(0);

  // Visit activity page
  await page.goto(`/${company.issuePrefix}/activity`);
  await expect(page.locator("#root")).not.toBeEmpty();

  // Activity page should have content about the created entities
  const content = await page.locator("#root").textContent();
  expect(content!.length).toBeGreaterThan(50);
});

test("inbox page loads without crashing", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Inbox Co ${stamp}`);

  await page.goto(`/${company.issuePrefix}/inbox/mine`);
  await expect(page.locator("#root")).not.toBeEmpty();

  // Inbox tabs should be visible
  await expect(page.getByText(/Mine|Recent|All/i).first()).toBeVisible();
});
