import { expect, test } from "@playwright/test";
import {
  resetCompanies,
  createCompany,
  createApproval,
  attachFailureDiagnostics,
  api,
  type Approval,
} from "./helpers";

test.beforeEach(async () => { await resetCompanies(); });
test.afterEach(async ({ page }, testInfo) => { await attachFailureDiagnostics(page, testInfo); });

test("shows pending approval in list and approves it from detail page", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Approval Co ${stamp}`);
  const approval = await createApproval(company.id, `E2E Hire Approval ${stamp}`, "hire_agent");

  await page.goto(`/${company.issuePrefix}/approvals/pending`);
  await expect(page.getByText(approval.title).first()).toBeVisible();

  // Navigate to detail
  await page.getByRole("link", { name: new RegExp(approval.title) }).first().click();
  await expect(page).toHaveURL(new RegExp(`/${company.issuePrefix}/approvals/${approval.id}`));
  await expect(page.getByText(approval.title).first()).toBeVisible();

  // Approve
  await page.getByRole("button", { name: /Approve/i }).first().click();

  // Verify via API
  const updated = await api<Approval>(`/companies/${company.id}/approvals/${approval.id}`);
  expect(updated.status).toBe("approved");
});

test("rejects a pending approval from the detail page", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Reject Co ${stamp}`);
  const approval = await createApproval(company.id, `E2E Reject Approval ${stamp}`, "budget_override_required");

  await page.goto(`/${company.issuePrefix}/approvals/${approval.id}`);
  await expect(page.getByText(approval.title).first()).toBeVisible();

  await page.getByRole("button", { name: /Reject/i }).first().click();

  const updated = await api<Approval>(`/companies/${company.id}/approvals/${approval.id}`);
  expect(updated.status).toBe("rejected");
});
