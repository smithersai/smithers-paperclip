import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createGoal,
  attachFailureDiagnostics,
  api,
  type Goal,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("lists an API-created goal and opens goal detail", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Goal Co ${stamp}`);
  const goal = await createGoal(company.id, `E2E Goal ${stamp}`);

  await page.goto(`/${company.issuePrefix}/goals`);
  await expect(page.getByText(goal.title).first()).toBeVisible();

  await page.getByRole("link", { name: new RegExp(goal.title) }).first().click();
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/goals/${goal.id}`));
  await expect(page.getByText(goal.title).first()).toBeVisible();
});

test("creates a goal from the UI dialog and verifies via API", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E NewGoal Co ${stamp}`);
  const goalTitle = `UI Goal ${stamp}`;

  await page.goto(`/${company.issuePrefix}/goals`);
  await page.getByRole("button", { name: /Add Goal/i }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();

  await dialog.getByPlaceholder("Goal title").fill(goalTitle);
  await dialog.getByRole("button", { name: /Create/i }).click();

  // Wait for the goal to appear on the page (confirms mutation completed)
  await expect(page.getByText(goalTitle).first()).toBeVisible();

  const goals = await api<Goal[]>(`/companies/${company.id}/goals`);
  expect(goals.some((g) => g.title === goalTitle)).toBe(true);
});
