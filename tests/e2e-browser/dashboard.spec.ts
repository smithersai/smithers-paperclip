import { expect, test } from "@playwright/test";
import {
  createAgentViaApi,
  createCompanyViaApi,
  createIssueViaApi,
  appSidebar,
  expectDashboardRenders,
  expectMetricCardValue,
  expectReactAppLoaded,
  gotoCompanyPage,
  resetBrowserState,
  uniqueName,
} from "./helpers";

test.describe("browser dashboard", () => {
  test.beforeEach(async ({ page }) => {
    await resetBrowserState(page);
  });

  test("renders dashboard counts after API setup", async ({ page, request }) => {
    const company = await createCompanyViaApi(request, uniqueName("Browser Dashboard Co"));
    const agent = await createAgentViaApi(request, company, {
      name: uniqueName("Browser Dashboard Agent"),
      role: "engineer",
      title: "Dashboard E2E Agent",
    });
    const issue = await createIssueViaApi(request, company, {
      title: uniqueName("Browser dashboard in-progress issue"),
      status: "in_progress",
      agentAssigneeId: agent.id,
    });

    await gotoCompanyPage(page, company, "dashboard");
    await expectReactAppLoaded(page);
    await expectDashboardRenders(page);
    await expect(appSidebar(page)).toContainText(company.name);

    await expectMetricCardValue(page, "Agents Enabled", "1");
    await expectMetricCardValue(page, "Tasks In Progress", "1");
    await expectMetricCardValue(page, "Pending Approvals", "0");
    await expect(page.getByText(issue.title).first()).toBeVisible();

    await expect(page.locator("body")).not.toContainText(/Request failed|Failed to load|Cannot read/i);
  });
});
