/**
 * The keyboard layer: which chord reaches which handler, and the situations
 * where the workbench must keep its hands off the keyboard.
 */

import { describe, expect, it, vi } from "vitest";
import { fireEvent, renderHook } from "@testing-library/react";

import { useWorkbenchShortcuts, type WorkbenchShortcuts } from "./useWorkbenchShortcuts";

function handlers(): WorkbenchShortcuts {
  return {
    onPalette: vi.fn(),
    onToggleSidebar: vi.fn(),
    onTogglePanel: vi.fn(),
    onRun: vi.fn(),
    onSave: vi.fn(),
  };
}

/** Binds the layer over a fresh set of spies and returns them. */
function bound(): WorkbenchShortcuts {
  const shortcuts = handlers();
  renderHook(() => useWorkbenchShortcuts(shortcuts));
  return shortcuts;
}

/** Dispatches a keydown the way a browser does, and hands back the event so a
 * test can read whether the layer claimed it. */
function press(init: KeyboardEventInit, target: EventTarget = window): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { cancelable: true, bubbles: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function totalCalls(shortcuts: WorkbenchShortcuts): number {
  return Object.values(shortcuts).reduce<number>(
    (sum, handler) => sum + (handler as ReturnType<typeof vi.fn>).mock.calls.length,
    0,
  );
}

const CHORDS: { chord: string; init: KeyboardEventInit; handler: keyof WorkbenchShortcuts }[] = [
  { chord: "Ctrl+K", init: { key: "k", ctrlKey: true }, handler: "onPalette" },
  {
    chord: "Ctrl+Shift+P",
    init: { key: "P", ctrlKey: true, shiftKey: true },
    handler: "onPalette",
  },
  { chord: "Ctrl+P", init: { key: "p", ctrlKey: true }, handler: "onPalette" },
  { chord: "Ctrl+B", init: { key: "b", ctrlKey: true }, handler: "onToggleSidebar" },
  { chord: "Ctrl+J", init: { key: "j", ctrlKey: true }, handler: "onTogglePanel" },
  { chord: "Ctrl+Enter", init: { key: "Enter", ctrlKey: true }, handler: "onRun" },
  { chord: "Ctrl+S", init: { key: "s", ctrlKey: true }, handler: "onSave" },
];

describe("useWorkbenchShortcuts", () => {
  for (const { chord, init, handler } of CHORDS) {
    it(`runs ${handler} for ${chord} and nothing else`, () => {
      const shortcuts = bound();

      press(init);

      expect(shortcuts[handler]).toHaveBeenCalledTimes(1);
      expect(totalCalls(shortcuts)).toBe(1);
    });

    it(`runs ${handler} for the Cmd form of ${chord}`, () => {
      const shortcuts = bound();
      const { ctrlKey: _ctrlKey, ...rest } = init;

      press({ ...rest, metaKey: true });

      expect(shortcuts[handler]).toHaveBeenCalledTimes(1);
    });
  }

  it("claims the browser default only for the chords it handles", () => {
    bound();

    expect(press({ key: "s", ctrlKey: true }).defaultPrevented).toBe(true);
    // No modifier: a plain letter belongs to whatever has focus.
    expect(press({ key: "s" }).defaultPrevented).toBe(false);
    expect(press({ key: "b", altKey: true }).defaultPrevented).toBe(false);
    expect(press({ key: "q", ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it("wants the exact chord, not a near miss", () => {
    const shortcuts = bound();

    press({ key: "B", ctrlKey: true, shiftKey: true });
    press({ key: "j", ctrlKey: true, altKey: true });
    press({ key: "Enter", ctrlKey: true, shiftKey: true });

    expect(totalCalls(shortcuts)).toBe(0);
  });

  it("stays out of the way while a field has focus", () => {
    const shortcuts = bound();
    const field = document.createElement("input");
    const area = document.createElement("textarea");
    const picker = document.createElement("select");
    const rich = document.createElement("div");
    rich.setAttribute("contenteditable", "true");
    const surface = document.createElement("div");
    rich.appendChild(surface);
    for (const element of [field, area, picker, rich]) document.body.appendChild(element);

    press({ key: "s", ctrlKey: true }, field);
    press({ key: "b", ctrlKey: true }, area);
    press({ key: "j", ctrlKey: true }, picker);
    press({ key: "k", ctrlKey: true }, surface);

    expect(totalCalls(shortcuts)).toBe(0);
    for (const element of [field, area, picker, rich]) element.remove();
  });

  it("leaves the code editor's own chords to CodeMirror", () => {
    const shortcuts = bound();
    const editor = document.createElement("div");
    editor.className = "cm-editor";
    const scroller = document.createElement("div");
    scroller.className = "cm-scroller";
    const code = document.createElement("div");
    code.setAttribute("contenteditable", "true");
    scroller.appendChild(code);
    editor.appendChild(scroller);
    document.body.appendChild(editor);

    // Enter and save are the two the editor binds itself, so answering here
    // would run and save the script twice.
    press({ key: "Enter", ctrlKey: true }, code);
    press({ key: "s", ctrlKey: true }, code);
    press({ key: "s", ctrlKey: true }, scroller);

    expect(totalCalls(shortcuts)).toBe(0);

    // The window's own chords are not the editor's: folding the sidebar or
    // opening the palette has to work while the caret is in the code.
    press({ key: "b", ctrlKey: true }, scroller);
    press({ key: "k", ctrlKey: true }, scroller);

    expect(shortcuts.onToggleSidebar).toHaveBeenCalledTimes(1);
    expect(shortcuts.onPalette).toHaveBeenCalledTimes(1);
    editor.remove();
  });

  it("ignores a key another handler already claimed", () => {
    const shortcuts = bound();
    const claimed = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, cancelable: true });
    claimed.preventDefault();

    window.dispatchEvent(claimed);

    expect(totalCalls(shortcuts)).toBe(0);
  });

  it("ignores keys that are still composing", () => {
    const shortcuts = bound();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true, isComposing: true });

    expect(totalCalls(shortcuts)).toBe(0);
  });

  it("ignores the repeats of a held chord", () => {
    const shortcuts = bound();
    press({ key: "b", ctrlKey: true, repeat: true });

    expect(totalCalls(shortcuts)).toBe(0);
  });

  it("keeps one binding while the handlers change, and uses the newest", () => {
    const addEventListener = vi.spyOn(window, "addEventListener");
    const first = handlers();
    const second = handlers();
    const keydownBindings = () =>
      addEventListener.mock.calls.filter(([type]) => type === "keydown").length;

    const { rerender } = renderHook(
      ({ shortcuts }: { shortcuts: WorkbenchShortcuts }) => useWorkbenchShortcuts(shortcuts),
      { initialProps: { shortcuts: first } },
    );
    const before = keydownBindings();
    expect(before).toBeGreaterThan(0);

    rerender({ shortcuts: second });
    press({ key: "b", ctrlKey: true });

    expect(keydownBindings()).toBe(before);
    expect(second.onToggleSidebar).toHaveBeenCalledTimes(1);
    expect(first.onToggleSidebar).not.toHaveBeenCalled();
    addEventListener.mockRestore();
  });

  it("unbinds when the window unmounts", () => {
    const shortcuts = handlers();
    const { unmount } = renderHook(() => useWorkbenchShortcuts(shortcuts));

    unmount();
    press({ key: "b", ctrlKey: true });

    expect(totalCalls(shortcuts)).toBe(0);
  });
});
