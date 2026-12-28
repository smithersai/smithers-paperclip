// @vitest-environment jsdom

import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "@/lib/queryKeys";
import { CloudAccessGate } from "./CloudAccessGate";

const mocks = vi.hoisted(() => ({ getHealth: vi.fn(), getSession: vi.fn() }));

vi.mock("@/api/health", () => ({ healthApi: { get: mocks.getHealth } }));
vi.mock("@/api/auth", () => ({ authApi: { getSession: mocks.getSession } }));
vi.mock("@/lib/router", () => ({
  Navigate: ({ to }: { to: string }) => <div data-testid="navigate">{to}</div>,
  Outlet: () => <input data-testid="outlet" />,
  useLocation: () => ({ pathname: "/issues", search: "?q=1" }),
}));

describe("CloudAccessGate", () => {
  let container: HTMLDivElement;
  let root: Root;
  let client: QueryClient;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    mocks.getHealth.mockReset();
    mocks.getSession.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    client = new QueryClient();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    vi.unstubAllGlobals();
  });

  async function renderGate() {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <CloudAccessGate />
        </QueryClientProvider>,
      );
    });
  }

  async function waitForElement<T extends Element>(selector: string): Promise<T> {
    return vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      const element = container.querySelector<T>(selector);
      if (!element) throw new Error(`Missing ${selector}`);
      return element;
    });
  }

  it("keeps the app mounted when a background health refetch fails", async () => {
    mocks.getHealth.mockResolvedValueOnce({ status: "ok", deploymentMode: "local_trusted" });
    await renderGate();
    const outlet = await waitForElement<HTMLInputElement>('[data-testid="outlet"]');
    outlet.value = "unsaved";

    mocks.getHealth.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await client.refetchQueries({ queryKey: queryKeys.health });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(client.getQueryState(queryKeys.health)?.status).toBe("error");
    expect(container.querySelector('[data-testid="outlet"]')).toBe(outlet);
    expect(outlet.value).toBe("unsaved");
  });

  it("shows the error when health has never loaded", async () => {
    mocks.getHealth.mockRejectedValue(new Error("offline"));
    await renderGate();

    await waitForElement(".text-destructive");
    expect(container.textContent).toContain("offline");
    expect(container.querySelector('[data-testid="outlet"]')).toBeNull();
  });

  it("offers a retry instead of redirecting when the session request fails", async () => {
    mocks.getHealth.mockResolvedValue({ status: "ok", deploymentMode: "authenticated", bootstrapStatus: "ready" });
    mocks.getSession.mockRejectedValueOnce(new Error("Failed to load session (500)"));
    await renderGate();

    const retry = await waitForElement<HTMLButtonElement>("button");
    expect(container.textContent).toContain("Failed to load session (500)");
    expect(container.querySelector('[data-testid="navigate"]')).toBeNull();

    mocks.getSession.mockResolvedValueOnce({ session: { id: "s", userId: "u" }, user: { id: "u", email: null, name: null } });
    await act(async () => retry.click());
    await waitForElement('[data-testid="outlet"]');
  });

  it("redirects to sign-in when there is no session", async () => {
    mocks.getHealth.mockResolvedValue({ status: "ok", deploymentMode: "authenticated", bootstrapStatus: "ready" });
    mocks.getSession.mockResolvedValue(null);
    await renderGate();

    const navigate = await waitForElement('[data-testid="navigate"]');
    expect(navigate.textContent).toBe("/auth?next=%2Fissues%3Fq%3D1");
  });
});
