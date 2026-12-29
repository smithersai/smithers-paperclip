// @vitest-environment jsdom

import { act, forwardRef, useImperativeHandle, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./MarkdownEditor", () => ({
  MarkdownEditor: forwardRef<
    { focus: () => void },
    { value: string; onChange: (value: string) => void }
  >(function MarkdownEditorMock(props, ref) {
    const taRef = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(ref, () => ({
      focus: () => taRef.current?.focus(),
    }));
    return (
      <textarea
        ref={taRef}
        data-testid="multiline-md-mock"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
      />
    );
  }),
}));

import { InlineEditor, queueContainedBlurCommit } from "./InlineEditor";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** Lets React detect a DOM value change on controlled textareas (see React #10140). */
function setNativeTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  const previous = textarea.value;
  valueSetter?.call(textarea, value);
  const tracker = (textarea as HTMLTextAreaElement & { _valueTracker?: { setValue: (v: string) => void } })
    ._valueTracker;
  tracker?.setValue(previous);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Matches `queueContainedBlurCommit` (double rAF before commit). Microtasks alone do not run these. */
function flushDoubleRequestAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        resolve();
      });
    });
  });
}

describe("InlineEditor", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.useRealTimers();
  });

  it("offers a button in the heading and restores focus after Escape or Enter", async () => {
    const root = createRoot(container);
    const onSave = vi.fn();
    act(() => root.render(<InlineEditor as="h2" value="Title" onSave={onSave} />));
    const trigger = () => container.querySelector<HTMLButtonElement>("h2 > button")!;
    expect(trigger()?.type).toBe("button");
    expect(trigger().tabIndex).toBe(0);
    expect(trigger().textContent).toBe("Title");

    for (const key of ["Escape", "Enter"]) {
      act(() => trigger().click());
      const input = container.querySelector("textarea")!;
      expect(document.activeElement).toBe(input);
      expect(input.getAttribute("aria-label")).toBe("Edit Title");
      expect(input.value).toBe("Title");
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, 5]);
      act(() => setNativeTextareaValue(input, "Edited"));
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
      expect(document.activeElement).toBe(trigger());
      expect(onSave).toHaveBeenCalledTimes(key === "Escape" ? 0 : 1);
    }
    expect(onSave).toHaveBeenCalledWith("Edited");
    act(() => root.unmount());
  });

  it("labels an empty field, ignores IME keys and leaves focus at the blur destination", async () => {
    const root = createRoot(container);
    const onSave = vi.fn();
    act(() => root.render(<>
      <InlineEditor value="" placeholder="Add title" onSave={onSave} />
      <button type="button">Next</button>
    </>));
    const [trigger, next] = container.querySelectorAll("button");
    expect(trigger.textContent).toBe("Add title");
    act(() => trigger.click());
    const input = container.querySelector("textarea")!;
    expect(input.getAttribute("aria-label")).toBe("Add title");
    act(() => setNativeTextareaValue(input, "Title"));
    for (const key of ["Escape", "Enter"]) {
      act(() => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, isComposing: true }));
      });
      expect(document.activeElement).toBe(input);
      expect(onSave).not.toHaveBeenCalled();
    }
    await act(async () => next.focus());
    expect(onSave).toHaveBeenCalledExactlyOnceWith("Title");
    expect(document.activeElement).toBe(next);
    act(() => root.unmount());
  });

  it("discards a pending multiline change without saving on blur or debounce", async () => {
    vi.useFakeTimers();
    const root = createRoot(container);
    const onSave = vi.fn();
    act(() => root.render(<InlineEditor multiline value="Original" onSave={onSave} />));
    const input = container.querySelector("textarea")!;
    act(() => input.focus());
    act(() => setNativeTextareaValue(input, "Discard"));
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(onSave).not.toHaveBeenCalled();
    expect(input.value).toBe("Original");
    expect(document.activeElement).toBe(input);

    act(() => setNativeTextareaValue(input, "Keep"));
    act(() => input.blur());
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(onSave).toHaveBeenCalledExactlyOnceWith("Keep");
    act(() => root.unmount());
  });

  it("calls onSave with empty string when nullable and the field is cleared (single-line)", () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const root = createRoot(container);

    act(() => {
      root.render(<InlineEditor value="hello" nullable onSave={onSave} />);
    });

    const display = container.querySelector("button");
    expect(display).not.toBeNull();
    expect(display?.textContent).toBe("hello");

    act(() => {
      display!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const textarea = container.querySelector("textarea");
    expect(textarea).not.toBeNull();

    act(() => {
      setNativeTextareaValue(textarea!, "");
    });
    act(() => {
      textarea!.blur();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("");

    act(() => {
      root.unmount();
    });
  });

  it("does not call onSave when nullable is false/omitted and the field is cleared", () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const root = createRoot(container);

    act(() => {
      root.render(<InlineEditor value="hello" onSave={onSave} />);
    });

    const display = container.querySelector("button");
    expect(display).not.toBeNull();

    act(() => {
      display!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const textarea = container.querySelector("textarea");
    expect(textarea).not.toBeNull();

    act(() => {
      setNativeTextareaValue(textarea!, "");
    });
    act(() => {
      textarea!.blur();
    });

    expect(onSave).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
  });

  it("multiline nullable clear uses autosave path (shows Saved after blur)", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const root = createRoot(container);
    const outside = document.createElement("button");
    document.body.appendChild(outside);

    act(() => {
      root.render(<InlineEditor value="hello" multiline nullable onSave={onSave} />);
    });

    const textarea = container.querySelector<HTMLTextAreaElement>('[data-testid="multiline-md-mock"]');
    expect(textarea).not.toBeNull();

    act(() => {
      textarea!.focus();
    });
    act(() => {
      setNativeTextareaValue(textarea!, "");
    });
    act(() => {
      outside.focus();
    });
    await act(async () => {
      await flushDoubleRequestAnimationFrame();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("");
    expect(container.textContent).toContain("Saved");

    act(() => {
      root.unmount();
    });
    outside.remove();
  });
});

describe("queueContainedBlurCommit", () => {
  let container: HTMLDivElement;
  let inside: HTMLTextAreaElement;
  let outside: HTMLButtonElement;
  let originalRequestAnimationFrame: typeof window.requestAnimationFrame;
  let originalCancelAnimationFrame: typeof window.cancelAnimationFrame;

  beforeEach(() => {
    vi.useFakeTimers();
    originalRequestAnimationFrame = window.requestAnimationFrame;
    originalCancelAnimationFrame = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((callback: FrameRequestCallback) =>
      window.setTimeout(() => callback(performance.now()), 0)) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = ((id: number) => window.clearTimeout(id)) as typeof window.cancelAnimationFrame;

    container = document.createElement("div");
    inside = document.createElement("textarea");
    outside = document.createElement("button");
    container.appendChild(inside);
    document.body.append(container, outside);
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRequestAnimationFrame;
    window.cancelAnimationFrame = originalCancelAnimationFrame;
    container.remove();
    outside.remove();
    vi.useRealTimers();
  });

  async function flushFrames() {
    await act(async () => {
      vi.runAllTimers();
      await Promise.resolve();
    });
  }

  it("commits when focus stays outside the editor container", async () => {
    const onCommit = vi.fn();
    const cancel = queueContainedBlurCommit(container, onCommit);

    outside.focus();
    await flushFrames();

    expect(onCommit).toHaveBeenCalledTimes(1);
    cancel();
  });

  it("skips the commit when focus returns inside before the delayed check completes", async () => {
    const onCommit = vi.fn();
    const cancel = queueContainedBlurCommit(container, onCommit);

    outside.focus();
    inside.focus();
    await flushFrames();

    expect(onCommit).not.toHaveBeenCalled();
    cancel();
  });
});
