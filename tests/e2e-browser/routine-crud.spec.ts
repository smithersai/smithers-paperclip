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

test("lists an API-created routine and opens routine detail", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Routine Co ${stamp}`);
  const agent = await createAgent(company.id, `E2E Routine Agent ${stamp}`);
  const routine = await createRoutine(company.id, `E2E Routine ${stamp}`, agent.id);

  await page.goto(`/${company.issuePrefix}/routines`);
  await expect(page.getByText(routine.title).first()).toBeVisible();

  await page.getByRole("link", { name: new RegExp(routine.title) }).first().click();
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/routines/${routine.id}`));
  await expect(page.getByText(routine.title).first()).toBeVisible();
});
