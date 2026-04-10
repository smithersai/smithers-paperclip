import { expect, test } from "@playwright/test";
import {
  createAgentViaApi,
  createCompanyViaApi,
  createIssueThroughUi,
  escapeRegExp,
  expectReactAppLoaded,
  gotoCompanyPage,
  resetBrowserState,
  uniqueName,
} from "./helpers";

test.describe("browser issue CRUD", () => {
  test.beforeEach(async ({ page }) => {
    await resetBrowserState(page);
  });

  test("creates an issue from the visible UI and opens its detail page", async ({ page, request }) => {
    const company = await createCompanyViaApi(request, uniqueName("Browser Issue Co"));
    await createAgentViaApi(request, company, {
      name: uniqueName("Browser Issue Agent"),
      role: "engineer",
      title: "Issue E2E Agent",
    });

    await gotoCompanyPage(page, company, "issues");
    await expectReactAppLoaded(page);

    await expect(page.getByRole("heading", { name: "Issues", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^(New Issue|Create Issue)$/ }).first()).toBeVisible();

    const issueTitle = uniqueName("Browser created issue");
    const issue = await createIssueThroughUi(page, issueTitle);
    expect(issue.title).toBe(issueTitle);

    const issueLink = page.getByRole("link", { name: new RegExp(escapeRegExp(issueTitle)) });
    await issueLink.click();

    const issueRef = issue.identifier ?? issue.id;
    await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/issues/${issueRef}`));
    await expect(page.getByText(issueTitle).first()).toBeVisible();
    await expect(page.getByLabel("breadcrumb").getByRole("link", { name: "Issues" })).toBeVisible();

    // Keep failures here browser-facing: a visible create/update error means
    // the UI broke while exercising the real dialog and list, not only an API.
    await expect(page.locator("body")).not.toContainText(/Failed to create issue|Request failed/i);
  });
});
