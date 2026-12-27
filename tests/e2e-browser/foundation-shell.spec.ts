import { expect, test } from "@playwright/test";
import { resetCompanies } from "./helpers";

test("copied UI shell renders against compatibility API stubs", async ({ page }) => {
  await resetCompanies();
  await page.goto("/");
  await expect(page).toHaveTitle(/Paperclip/i);
  await expect(
    page.getByRole("heading", { name: /create your first company/i }),
  ).toBeVisible();
});
