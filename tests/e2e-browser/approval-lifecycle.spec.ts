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

test("shows pending approval in list and approves it", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Approval Co ${stamp}`);
  const approval = await createApproval(company.id, `E2E Hire Approval ${stamp}`, "hire_agent");

  await page.goto(`/${company.issuePrefix}/approvals/pending`);
  // Approval list shows the type as heading, not the custom title
  await expect(page.getByText(/Hire Agent/i).first()).toBeVisible();
  await expect(page.getByRole("tab", { name: /Pending/i })).toBeVisible();

  // Approve directly from the list card
  await page.getByRole("button", { name: /Approve/i }).first().click();

  // Verify via API
  const updated = await api<Approval>(`/companies/${company.id}/approvals/${approval.id}`);
  expect(updated.status).toBe("approved");
});

test("rejects a pending approval from the list", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Reject Co ${stamp}`);
  // Use hire_agent type which renders inline Approve/Reject buttons
  const approval = await createApproval(company.id, `E2E Reject Approval ${stamp}`, "hire_agent");

  await page.goto(`/${company.issuePrefix}/approvals/pending`);
  await expect(page.getByRole("tab", { name: /Pending/i })).toBeVisible();

  await page.getByRole("button", { name: /Reject/i }).first().click();

  const updated = await api<Approval>(`/companies/${company.id}/approvals/${approval.id}`);
  expect(updated.status).toBe("rejected");
});
