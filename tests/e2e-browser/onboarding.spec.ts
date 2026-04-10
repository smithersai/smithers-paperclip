import { expect, test } from "@playwright/test";
import {
  completeAgentStep,
  completeTaskAndLaunch,
  createCompanyThroughOnboarding,
  resetBrowserState,
  uniqueName,
} from "./helpers";

test.describe("browser onboarding", () => {
  test.beforeEach(async ({ page }) => {
    await resetBrowserState(page);
  });

  test("loads the React app and completes onboarding through first issue", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#root")).not.toBeEmpty();

    const companyName = uniqueName("Browser Onboarding Co");
    const company = await createCompanyThroughOnboarding(page, companyName);

    const agentName = uniqueName("Browser CEO");
    const agent = await completeAgentStep(page, agentName);
    expect(agent.name).toBe(agentName);

    const taskTitle = uniqueName("Browser onboarding starter issue");
    const issue = await completeTaskAndLaunch(page, taskTitle);
    expect(issue.title).toBe(taskTitle);

    const issueRef = issue.identifier ?? issue.id;
    await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/issues/${issueRef}`));
    await expect(page.getByText(taskTitle).first()).toBeVisible();

    // If this test fails on the agent step with an adapter/environment message,
    // the browser has reached real UI and surfaced a runtime/server break.
    await expect(page.locator("body")).not.toContainText(/Failed to create agent|Adapter environment/i);
  });
});
