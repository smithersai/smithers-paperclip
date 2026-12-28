// @vitest-environment jsdom

import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigFieldSchema, CreateConfigValues } from "./adapter-utils";
import { SchemaConfigFields, invalidateConfigSchemaCache } from "./schema-config-fields";

vi.mock("../components/ui/popover", () => ({
  Popover: ({ children }: { children?: ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children }: { children?: ReactNode }) => <>{children}</>,
  PopoverContent: () => null,
}));
vi.mock("../components/agent-config-primitives", () => ({
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DraftInput: ({ value }: { value: string }) => <input readOnly value={value} />,
  DraftNumberInput: () => null,
  DraftTextarea: () => null,
  ToggleField: ({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) => (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} />
  ),
}));

const adapterType = "schema_fields_test";
const onSet = vi.fn<(patch: Partial<CreateConfigValues>) => void>();

function Harness({ initial }: { initial: Record<string, unknown> }) {
  const [values, setValues] = useState<CreateConfigValues>({ adapterSchemaValues: initial });
  return (
    <SchemaConfigFields
      mode="create"
      isCreate
      adapterType={adapterType}
      values={values}
      set={(patch) => {
        onSet(patch);
        setValues((current) => ({ ...current, ...patch }));
      }}
      config={{}}
      eff={(_group, _field, original) => original}
      mark={() => {}}
      models={[]}
    />
  );
}

describe("SchemaConfigFields", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    onSet.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    invalidateConfigSchemaCache(adapterType);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function render(fields: ConfigFieldSchema[], initial: Record<string, unknown>) {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ fields }) })));
    await act(async () => {
      root.render(<Harness initial={initial} />);
    });
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
  }

  async function edit(input: HTMLInputElement, value: string) {
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("fills in missing defaults without replacing existing values", async () => {
    await render(
      [
        { key: "model", label: "Model", type: "text", default: "auto" },
        { key: "effort", label: "Effort", type: "text", default: "low" },
      ],
      { model: "custom" },
    );

    expect(onSet).toHaveBeenCalledTimes(1);
    expect(onSet).toHaveBeenCalledWith({ adapterSchemaValues: { model: "custom", effort: "low" } });
  });

  it("stores booleans from boolean fields", async () => {
    await render([{ key: "verbose", label: "Verbose", type: "boolean", default: true }], {});
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    await act(async () => toggle.click());

    expect(onSet).toHaveBeenLastCalledWith({ adapterSchemaValues: { verbose: false } });
  });

  describe("combobox", () => {
    const fields: ConfigFieldSchema[] = [
      { key: "model", label: "Model", type: "combobox", options: [{ label: "Mini", value: "mini" }] },
    ];

    it("commits typed text on blur", async () => {
      await render(fields, { model: "mini" });
      const input = container.querySelector("input")!;

      await edit(input, "my-model");
      await act(async () => input.blur());

      expect(onSet).toHaveBeenLastCalledWith({ adapterSchemaValues: { model: "my-model" } });
      expect(input.value).toBe("my-model");
    });

    it.each(["blur", "Enter"])("clears the saved value on %s", async (trigger) => {
      await render(fields, { model: "mini" });
      const input = container.querySelector("input")!;

      await edit(input, "");
      expect(input.value).toBe("");
      await act(async () => {
        if (trigger === "blur") input.blur();
        else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });

      expect(onSet).toHaveBeenCalledTimes(1);
      expect(onSet.mock.lastCall![0].adapterSchemaValues.model).toBeUndefined();
      expect(input.value).toBe("");
    });

    it("discards the draft on Escape", async () => {
      await render(fields, { model: "mini" });
      const input = container.querySelector("input")!;

      await edit(input, "draft");
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      await act(async () => input.blur());

      expect(onSet).not.toHaveBeenCalled();
      expect(input.value).toBe("mini");
    });
  });
});
