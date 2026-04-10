import { expect, test } from "@playwright/test";
import {
  appSidebar,
  createCompanyViaApi,
  createIssueThroughUi,
  escapeRegExp,
  expectDashboardRenders,
  expectReactAppLoaded,
  gotoCompanyPage,
  resetBrowserState,
  uniqueName,
} from "./helpers";

test.describe("browser navigation", () => {
  test.beforeEach(async ({ page }) => {
    await resetBrowserState(page);
  });

  test("uses sidebar navigation, company rail switching, and breadcrumbs", async ({ page, request }) => {
    const firstCompany = await createCompanyViaApi(request, uniqueName("Alpha Browser Nav Co"));
    const secondCompany = await createCompanyViaApi(request, uniqueName("Beta Browser Nav Co"));

    await gotoCompanyPage(page, secondCompany, "dashboard");
    await expectReactAppLoaded(page);
    await expectDashboardRenders(page);
    await expect(appSidebar(page)).toContainText(secondCompany.name);

    await appSidebar(page).getByRole("link", { name: "Issues" }).click();
    await expect(page).toHaveURL(new RegExp(`/${secondCompany.issuePrefix}/issues$`));
    await expect(page.getByRole("heading", { name: "Issues", exact: true })).toBeVisible();

    const issueTitle = uniqueName("Browser navigation breadcrumb issue");
    await createIssueThroughUi(page, issueTitle);
    await page.getByRole("link", { name: new RegExp(escapeRegExp(issueTitle)) }).click();
    await expect(page.getByRole("link", { name: "Issues" })).toBeVisible();
    await expect(page.getByText(issueTitle).first()).toBeVisible();

    await page.getByLabel("breadcrumb").getByRole("link", { name: "Issues" }).click();
    await expect(page.getByRole("heading", { name: "Issues", exact: true })).toBeVisible();

    // The mounted company switcher is the left company rail. It should switch
    // company context and navigate to the remembered page for that company.
    await page.locator(`a[href="/${firstCompany.issuePrefix}/dashboard"]`).click();
    await expect(page).toHaveURL(new RegExp(`/${firstCompany.issuePrefix}/dashboard$`));
    await expect(appSidebar(page)).toContainText(firstCompany.name);
    await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();

    await page.getByRole("link", { name: "Dashboard" }).click();
    await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  });
});
