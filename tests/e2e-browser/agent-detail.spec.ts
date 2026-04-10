import { expect, test } from "@playwright/test";
import {
  createAgentViaApi,
  createCompanyViaApi,
  expectReactAppLoaded,
  gotoCompanyPage,
  resetBrowserState,
  uniqueName,
} from "./helpers";

test.describe("browser agent detail", () => {
  test.beforeEach(async ({ page }) => {
    await resetBrowserState(page);
  });

  test("renders agent name, role, and status from API setup", async ({ page, request }) => {
    const company = await createCompanyViaApi(request, uniqueName("Browser Agent Detail Co"));
    const agent = await createAgentViaApi(request, company, {
      name: uniqueName("Browser Detail Agent"),
      role: "engineer",
      title: "Agent Detail E2E",
    });

    await gotoCompanyPage(page, company, `agents/${agent.id}/dashboard`);
    await expectReactAppLoaded(page);

    await expect(page.getByRole("heading", { name: agent.name })).toBeVisible();
    await expect(page.getByText("Engineer - Agent Detail E2E", { exact: true })).toBeVisible();
    await expect(page.getByText("active", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("tab", { name: "Dashboard" })).toBeVisible();

    await expect(page.locator("body")).not.toContainText(/Agent not found|Request failed|Failed to load/i);
  });
});
