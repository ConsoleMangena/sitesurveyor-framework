/**
 * The window's keyboard layer.
 *
 * Every chord the sandbox answers lives here rather than in the component that
 * happens to own the state, so the header, the palette and the editor agree on
 * what Ctrl+B means. The layer is one listener on `window`, bound for the life
 * of the workbench: the handlers live in a ref, so a re-render with fresh
 * closures never rebinds it and never loses a press halfway through.
 */

import { useEffect, useRef } from "react";

export interface WorkbenchShortcuts {
  /** Ctrl/Cmd+K and Ctrl/Cmd+Shift+P — the command palette. */
  onPalette(): void;
  /** Ctrl/Cmd+P — go to file. */
  /** Ctrl/Cmd+B — fold or show the sidebar. */
  onToggleSidebar(): void;
  /** Ctrl/Cmd+J — fold or show the panel. */
  onTogglePanel(): void;
  /** Ctrl/Cmd+Enter — run the active script. */
  onRun(): void;
  /** Ctrl/Cmd+S — save the active script. */
  onSave(): void;
}

/** A focused field is for typing, not commanding: it keeps its own chords. */
const TYPING_SELECTOR = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/**
 * Inside the code editor, CodeMirror binds Ctrl+Enter (run) and Ctrl+S (save)
 * itself, so the page must not answer those two as well or a script would run
 * and save twice. Those two chords and no others: folding the sidebar or
 * opening the palette has to work while the caret is in the code.
 */
const EDITOR_SELECTOR = ".cm-editor";
const EDITOR_OWNED = new Set(["enter", "s"]);

function ownsKeyboard(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest(TYPING_SELECTOR)) return true;
  if (!EDITOR_OWNED.has(event.key.toLowerCase())) return false;
  return target.closest(EDITOR_SELECTOR) !== null;
}

/** The handler a chord asks for, or null when the keys are not ours. */
function handlerFor(
  shortcuts: WorkbenchShortcuts,
  event: KeyboardEvent,
): (() => void) | null {
  // AltGr arrives as Ctrl+Alt on several layouts; treating it as a command
  // chord would fire while the operator types @ or {.
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  switch (event.key.toLowerCase()) {
    case "k":
      return event.shiftKey ? null : shortcuts.onPalette;
    case "p":
      // Quick open and the palette are one surface here — the script list is
      // already in it — so Ctrl+P points where Ctrl+K does, with or without
      // Shift.
      return shortcuts.onPalette;
    case "b":
      return event.shiftKey ? null : shortcuts.onToggleSidebar;
    case "j":
      return event.shiftKey ? null : shortcuts.onTogglePanel;
    case "enter":
      return event.shiftKey ? null : shortcuts.onRun;
    case "s":
      return event.shiftKey ? null : shortcuts.onSave;
    default:
      return null;
  }
}

export function useWorkbenchShortcuts(shortcuts: WorkbenchShortcuts): void {
  const latest = useRef(shortcuts);

  // Refreshed after every render and read only from the listener below, so the
  // binding needs no dependencies and never churns on a new closure.
  useEffect(() => {
    latest.current = shortcuts;
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      // A held chord repeats: folding the sidebar thirty times a second is
      // never what the operator asked for.
      if (event.repeat) return;
      if (ownsKeyboard(event)) return;
      const handler = handlerFor(latest.current, event);
      if (!handler) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
