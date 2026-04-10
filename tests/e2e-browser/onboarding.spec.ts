import { expect, test } from "@playwright/test";
import {
  APP_BASE_URL,
  expectDashboardRenders,
  expectReactAppLoaded,
  gotoCompanyPage,
  resetBrowserState,
  submitCompanyStepThroughOnboarding,
  uniqueName,
} from "./helpers";

test.describe("browser onboarding", () => {
  test.beforeEach(async ({ page }) => {
    await resetBrowserState(page);
  });

  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status === testInfo.expectedStatus) return;
    await page.screenshot({
      path: testInfo.outputPath("onboarding-failure.png"),
      fullPage: true,
    });
  });

  test("loads the React app and handles onboarding or an existing dashboard", async ({ page }) => {
    await page.goto(APP_BASE_URL);
    await expectReactAppLoaded(page);

    let landingState = "waiting";
    await expect.poll(async () => {
      if (await page.getByRole("heading", { name: "Name your company" }).isVisible().catch(() => false)) {
        landingState = "onboarding";
        return landingState;
      }
      if (await page.getByRole("heading", { name: "Dashboard", exact: true }).isVisible().catch(() => false)) {
        landingState = "dashboard";
        return landingState;
      }
      if (await page.getByRole("button", { name: /^(Start Onboarding|New Company)$/i }).isVisible().catch(() => false)) {
        landingState = "start";
        return landingState;
      }
      landingState = "waiting";
      return "waiting";
    }, { timeout: 15_000 }).toMatch(/^(onboarding|dashboard|start)$/);

    if (landingState === "dashboard") {
      await expectDashboardRenders(page);
      return;
    }

    if (landingState === "start") {
      await page.getByRole("button", { name: /^(Start Onboarding|New Company)$/i }).click();
    }

    await expect(page.getByRole("heading", { name: "Name your company" })).toBeVisible();
    const company = await submitCompanyStepThroughOnboarding(
      page,
      uniqueName("Browser Onboarding Co"),
    );

    // The full agent step can depend on local adapter availability. This test
    // stops after the company form submission so it verifies the React wizard
    // and API plumbing without requiring a configured local model runtime.
    await expect(page.getByRole("heading", { name: "Create your first agent" })).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();

    await gotoCompanyPage(page, company, "dashboard");
    await expectDashboardRenders(page);
  });
});
