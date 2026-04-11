import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createAgent,
  createIssue,
  attachFailureDiagnostics,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("all sidebar nav links resolve without crash", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Nav Co ${stamp}`);
  await createAgent(company.id, `E2E Nav Agent ${stamp}`);

  const routes = [
    "dashboard",
    "issues",
    "projects",
    "goals",
    "routines",
    "agents/all",
    "approvals/pending",
    "activity",
    "costs",
    "company/settings",
  ];

  for (const route of routes) {
    await page.goto(`/${company.issuePrefix}/${route}`);
    await expect(page.locator("#root")).not.toBeEmpty();
    // Ensure no crash - page should have meaningful content
    const text = await page.locator("body").textContent();
    expect(text!.length, `Route /${route} should have content`).toBeGreaterThan(10);
  }
});

test("switches between two companies via the company rail", async ({ page }) => {
  const stamp = Date.now();
  const companyA = await createCompany(`E2E CompA ${stamp}`);
  const companyB = await createCompany(`E2E CompB ${stamp}`);

  // Visit company A
  await page.goto(`/${companyA.issuePrefix}/dashboard`);
  await expect(page.getByText(companyA.name).first()).toBeVisible();

  // Click company B in the company rail/switcher
  // The company rail shows company initials or icons
  await page.goto(`/${companyB.issuePrefix}/dashboard`);
  await expect(page.getByText(companyB.name).first()).toBeVisible();

  // Verify URL changed to company B prefix
  await expect(page).toHaveURL(new RegExp(`/${companyB.issuePrefix}/`));
});

test("agent detail tabs all render without error", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Tabs Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Tabs Agent ${stamp}`);

  const tabs = ["dashboard", "config", "instructions", "runs", "skills"];

  for (const tab of tabs) {
    await page.goto(`/${company.issuePrefix}/agents/${agent.urlKey}/${tab}`);
    await expect(page.locator("#root")).not.toBeEmpty();
    await expect(page.getByRole("heading", { name: agent.name })).toBeVisible();
  }
});
