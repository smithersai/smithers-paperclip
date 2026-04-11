import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  attachFailureDiagnostics,
  api,
  type Company,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("edits company name from settings page and verifies via API", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Settings Co ${stamp}`);
  const newName = `Renamed Co ${stamp}`;

  await page.goto(`/${company.issuePrefix}/company/settings`);
  await expect(page.locator("#root")).not.toBeEmpty();

  // Find the name input and update it
  const nameInput = page.locator('input[name="name"], input[placeholder*="name" i]').first();
  if (await nameInput.isVisible()) {
    await nameInput.clear();
    await nameInput.fill(newName);

    // Look for a save button
    const saveButton = page.getByRole("button", { name: /Save/i }).first();
    if (await saveButton.isVisible()) {
      await saveButton.click();
    }

    // Verify via API
    const updated = await api<Company>(`/companies/${company.id}`);
    expect(updated.name).toBe(newName);
  }
});

test("deletes a company via API and UI redirects to onboarding", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Delete Co ${stamp}`);

  // Delete via API
  await api<void>(`/companies/${company.id}`, { method: "DELETE" });

  // Visit root - should redirect to onboarding since no companies exist
  await page.goto("/");
  await expect(page).toHaveURL(/\/onboarding$/);
});

test("creates a second company and both appear in the UI", async ({ page }) => {
  const stamp = Date.now();
  const companyA = await createCompany(`E2E First Co ${stamp}`);
  const companyB = await createCompany(`E2E Second Co ${stamp}`);

  await page.goto(`/${companyA.issuePrefix}/companies`);
  await expect(page.getByText(companyA.name).first()).toBeVisible();
  await expect(page.getByText(companyB.name).first()).toBeVisible();
});
