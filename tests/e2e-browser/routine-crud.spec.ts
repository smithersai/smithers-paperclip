import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createAgent,
  createRoutine,
  attachFailureDiagnostics,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("routine detail page renders for an API-created routine", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Routine Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Routine Agent ${stamp}`);
  const routine = await createRoutine(company.id, `E2E Routine ${stamp}`, agent.id);

  // Navigate directly to routine detail (routines list may not render items as links)
  await page.goto(`/${company.issuePrefix}/routines/${routine.id}`);
  await expect(page.locator("#root")).not.toBeEmpty();
  await expect(page.getByText(routine.title).first()).toBeVisible();
});
