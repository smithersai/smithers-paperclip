// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OnboardingWizard } from "./OnboardingWizard";

const mocks = vi.hoisted(() => ({
  prefix: undefined as string | undefined,
  navigate: vi.fn(),
  companies: { create: vi.fn(), update: vi.fn() },
  goals: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  agents: { create: vi.fn(), update: vi.fn(), testEnvironment: vi.fn() },
  projects: { create: vi.fn() },
  issues: { create: vi.fn() },
}));

vi.mock("../api/companies", () => ({ companiesApi: mocks.companies }));
vi.mock("../api/goals", () => ({ goalsApi: mocks.goals }));
vi.mock("../api/agents", () => ({ agentsApi: mocks.agents }));
vi.mock("../api/projects", () => ({ projectsApi: mocks.projects }));
vi.mock("../api/issues", () => ({ issuesApi: mocks.issues }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [] }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/lib/router", () => ({
  useNavigate: () => mocks.navigate,
  useLocation: () => ({ pathname: mocks.prefix ? "/OLD/onboarding" : "/onboarding" }),
  useParams: () => ({ companyPrefix: mocks.prefix }),
}));
vi.mock("../context/DialogContext", () => ({
  useDialog: () => ({ onboardingOpen: false, onboardingOptions: {}, closeOnboarding: vi.fn() }),
}));
vi.mock("../context/CompanyContext", () => ({
  useCompany: () => ({
    companies: mocks.prefix ? [{ id: "existing", issuePrefix: "OLD", name: "Original" }] : [],
    setSelectedCompanyId: vi.fn(),
  }),
}));
vi.mock("../adapters", () => ({
  listUIAdapters: () => [],
  getUIAdapter: () => ({ label: "Local", buildAdapterConfig: () => ({}) }),
}));
vi.mock("../adapters/use-disabled-adapters", () => ({ useDisabledAdaptersSync: () => new Set() }));
vi.mock("./AsciiArtAnimation", () => ({ AsciiArtAnimation: () => null }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
  DialogPortal: ({ children }: { children: ReactNode }) => children,
}));

let root: Root;
let host: HTMLDivElement;
const pass = { status: "pass", checks: [] };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.prefix = undefined;
  mocks.companies.create.mockResolvedValue({ id: "company", issuePrefix: "NEW" });
  mocks.goals.create.mockResolvedValue({ id: "goal" });
  mocks.goals.list.mockResolvedValue([]);
  mocks.agents.testEnvironment.mockResolvedValue(pass);
  mocks.agents.create.mockResolvedValue({ id: "agent" });
  mocks.projects.create.mockResolvedValue({ id: "project" });
  mocks.issues.create.mockResolvedValue({ identifier: "NEW-1" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function render() {
  act(() => root.render(<OnboardingWizard />));
}

function button(label: string) {
  const match = Array.from(host.querySelectorAll("button")).find((el) => el.textContent?.trim() === label);
  if (!match) throw new Error(`Missing button ${label}`);
  return match;
}

async function click(label: string) {
  await act(async () => button(label).click());
}

function fill(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}

it("requires each setup step and lets a completed agent be revisited without another POST", async () => {
  render();
  for (const label of ["Agent", "Task", "Launch"]) expect(button(label).disabled).toBe(true);
  fill("input", "Acme");
  await click("Next");
  expect(button("Task").disabled).toBe(true);
  await click("Next");
  expect(button("Launch").disabled).toBe(true);
  fill("input", " ");
  expect(button("Next").disabled).toBe(true);
  fill("input", "First task");
  await click("Next");
  await click("Agent");
  await click("Next");
  await click("Launch");
  await click("Create & Open Issue");
  expect(mocks.agents.create).toHaveBeenCalledTimes(1);
  expect(mocks.issues.create).toHaveBeenCalledWith("company", expect.objectContaining({
    assigneeAgentId: "agent", title: "First task",
  }));
  expect(mocks.navigate).toHaveBeenCalledWith("/NEW/issues/NEW-1");
});

it("retries just the goal, reuses both saves on Back and patches edits", async () => {
  mocks.goals.create.mockRejectedValueOnce(new Error("Try later"));
  render();
  fill("input", "Acme");
  fill("textarea", "Grow");
  await click("Next");
  expect(host.textContent).toContain("Company saved. Could not save the goal.");
  expect(button("Agent").disabled).toBe(true);
  await click("Next");
  await click("Back");
  await click("Next");
  expect(button("Agent").getAttribute("aria-current")).toBe("step");
  expect(mocks.companies.create).toHaveBeenCalledTimes(1);
  expect(mocks.goals.create.mock.calls.map(([id]) => id)).toEqual(["company", "company"]);
  expect(mocks.goals.update).not.toHaveBeenCalled();
  await click("Back");
  fill("input", "Acme Labs");
  fill("textarea", "Expand");
  await click("Next");
  expect(mocks.companies.update).toHaveBeenCalledWith("company", { name: "Acme Labs" });
  expect(mocks.goals.update).toHaveBeenCalledWith("goal", { title: "Expand", description: null });
});

it("starts at Agent for an existing company and prevents skipping agent creation", async () => {
  mocks.prefix = "OLD";
  render();
  expect(button("Company").disabled).toBe(true);
  expect(button("Task").disabled).toBe(true);
  expect(host.textContent).not.toContain("Back");
  await click("Next");
  expect(mocks.companies.create).not.toHaveBeenCalled();
  expect(mocks.agents.create).toHaveBeenCalledWith("existing", expect.anything());
});

it.each(["ctrlKey", "metaKey"])("guards %s submissions during company creation and adapter testing", async (key) => {
  let finishCompany!: () => void;
  let finishTest!: () => void;
  mocks.companies.create.mockReturnValueOnce(new Promise((resolve) => {
    finishCompany = () => resolve({ id: "company", issuePrefix: "NEW" });
  }));
  mocks.agents.testEnvironment.mockReturnValueOnce(new Promise((resolve) => {
    finishTest = () => resolve(pass);
  }));
  render();
  const enter = () => host.querySelector("input")!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", [key]: true, bubbles: true, cancelable: true }),
  );
  act(() => { enter(); });
  expect(mocks.companies.create).not.toHaveBeenCalled();
  fill("input", "Acme");
  act(() => { enter(); enter(); });
  expect(mocks.companies.create).toHaveBeenCalledTimes(1);
  await act(async () => finishCompany());
  await click("Test now");
  act(() => { enter(); });
  expect(mocks.agents.testEnvironment).toHaveBeenCalledTimes(1);
  expect(mocks.agents.create).not.toHaveBeenCalled();
  await act(async () => finishTest());
  await act(async () => { enter(); });
  expect(mocks.agents.create).toHaveBeenCalledTimes(1);
});
