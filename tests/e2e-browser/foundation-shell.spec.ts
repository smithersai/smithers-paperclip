import { expect, test } from "@playwright/test";

test("copied UI shell renders against compatibility API stubs", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/Paperclip/i);
  await expect(
    page.getByRole("heading", { name: /create your first company/i }),
  ).toBeVisible();
});
