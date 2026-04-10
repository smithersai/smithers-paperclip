import { expect, test } from "@playwright/test";
import {
  createCompanyViaApi,
  expectReactAppLoaded,
  gotoCompanyPage,
  resetBrowserState,
  uniqueName,
} from "./helpers";

test.describe("browser company settings", () => {
  test.beforeEach(async ({ page }) => {
    await resetBrowserState(page);
  });

  test("renders the company settings form", async ({ page, request }) => {
    const company = await createCompanyViaApi(request, uniqueName("Browser Settings Co"));

    await gotoCompanyPage(page, company, "company/settings");
    await expectReactAppLoaded(page);

    await expect(page.getByRole("heading", { name: "Company Settings" })).toBeVisible();
    await expect(page.getByText("General", { exact: true })).toBeVisible();
    await expect(page.getByText("Company name", { exact: true })).toBeVisible();
    await expect(page.locator('input[type="text"]').first()).toHaveValue(company.name);
    await expect(page.getByText("Hiring", { exact: true })).toBeVisible();
    await expect(page.getByText("Require board approval for new hires", { exact: true })).toBeVisible();

    await expect(page.locator("body")).not.toContainText(/No company selected|Request failed|Failed to load/i);
  });
});
