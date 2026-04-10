import { expect, test } from "@playwright/test";
import {
  createCompanyOnly,
  gotoCompanyPage,
  metricCard,
  resetBrowserState,
  uniqueName,
} from "./helpers";

test.describe("browser dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await resetBrowserState(page);
  });

  test("renders dashboard counts after creating a company in the UI", async ({ page }) => {
    const company = await createCompanyOnly(page, uniqueName("Browser Dashboard Co"));

    await gotoCompanyPage(page, company, "dashboard");
    await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
    await expect(page.locator("aside")).toContainText(company.name);

    await expect(metricCard(page, "Agents Enabled").locator("p").first()).toHaveText("0");
    await expect(metricCard(page, "Tasks In Progress").locator("p").first()).toHaveText("0");
    await expect(metricCard(page, "Pending Approvals").locator("p").first()).toHaveText("0");
    await expect(metricCard(page, "Month Spend")).toContainText("$0");

    await expect(page.getByText("You have no agents.")).toBeVisible();
    await expect(page.getByText("No tasks yet.")).toBeVisible();

    // If this assertion fails with a visible API/request message, the dashboard
    // rendered the real page and exposed a UI compatibility error.
    await expect(page.locator("body")).not.toContainText(/Request failed|Failed to load|Cannot read/i);
  });
});
