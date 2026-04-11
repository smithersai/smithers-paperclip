import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("API health endpoint returns ok status", async () => {
  const response = await fetch(`${API_BASE}/health`);
  expect(response.ok).toBe(true);

  const data = await response.json();
  expect(data.status).toBe("ok");
  expect(data.timestamp).toBeTruthy();
});

test("API returns 404 for nonexistent routes", async () => {
  const response = await fetch(`${API_BASE}/nonexistent-route-12345`);
  expect(response.status).toBe(404);
});
