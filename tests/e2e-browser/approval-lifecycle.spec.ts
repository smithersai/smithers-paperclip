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
  await expect
    .poll(async () => {
      const updated = await api<Approval>(`/companies/${company.id}/approvals/${approval.id}`);
      return updated.status;
    })
    .toBe("approved");
});

test("rejects a pending approval via the API and UI reflects it", async ({ page }) => {
  const stamp = Date.now();
  const company = await createCompany(`E2E Reject Co ${stamp}`);
  const approval = await createApproval(company.id, `E2E Reject Approval ${stamp}`, "hire_agent");

  // Reject via API
  await api<void>(`/companies/${company.id}/approvals/${approval.id}/reject`, {
    method: "POST",
    body: { note: "Rejected by E2E test" },
  });

  const updated = await api<Approval>(`/companies/${company.id}/approvals/${approval.id}`);
  expect(updated.status).toBe("rejected");

  // UI pending list should show no pending approvals
  await page.goto(`/${company.issuePrefix}/approvals/pending`);
  await expect(page.getByText(/No pending approvals/i).first()).toBeVisible();

  // All tab should show the rejected approval
  await page.getByRole("tab", { name: /All/i }).click();
  await expect(page.getByText(/rejected/i).first()).toBeVisible();
});
