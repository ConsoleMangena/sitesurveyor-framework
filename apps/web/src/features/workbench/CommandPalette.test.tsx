/**
 * The palette itself: what it lists, how it narrows, and how it gets out of the
 * way once a command is chosen.
 */

import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import CommandPalette from "./CommandPalette";
import type { PaletteCommand } from "./paletteCommands";

function table(): PaletteCommand[] {
  return [
    {
      id: "view.toggle-sidebar",
      title: "Toggle sidebar",
      group: "View",
      hint: "Ctrl+B",
      run: () => {},
    },
    {
      id: "view.toggle-panel",
      title: "Toggle panel",
      group: "View",
      hint: "Ctrl+J",
      run: () => {},
    },
    {
      id: "script.run",
      title: "Run the active script",
      group: "Script",
      hint: "Ctrl+Enter",
      run: () => {},
    },
  ];
}

/** The palette as the workbench holds it: controlled, opened from somewhere. */
function Harness({
  commands,
  initialOpen = false,
  onOpenChange,
}: {
  commands: PaletteCommand[];
  initialOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open palette
      </button>
      <CommandPalette
        open={open}
        onOpenChange={(next) => {
          onOpenChange?.(next);
          setOpen(next);
        }}
        commands={commands}
      />
    </>
  );
}

describe("CommandPalette", () => {
  it("lists the commands under their groups, chords and all", () => {
    render(<Harness commands={table()} initialOpen />);

    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeTruthy();
    expect(screen.getByText("View")).toBeTruthy();
    expect(screen.getByText("Script")).toBeTruthy();
    expect(screen.getByRole("option", { name: /Toggle sidebar/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Run the active script/ })).toBeTruthy();
    expect(screen.getByText("Ctrl+B")).toBeTruthy();
    expect(screen.getByPlaceholderText("Type a command or search…")).toBeTruthy();
  });

  it("narrows to what the operator types, and says so when nothing is left", async () => {
    const user = userEvent.setup();
    render(<Harness commands={table()} initialOpen />);
    const input = screen.getByPlaceholderText("Type a command or search…");

    await user.type(input, "panel");

    expect(screen.getByText("Toggle panel")).toBeTruthy();
    expect(screen.queryByText("Toggle sidebar")).toBeNull();
    expect(screen.queryByText("Run the active script")).toBeNull();

    await user.clear(input);
    await user.type(input, "zzz");

    expect(screen.getByText("No matching command")).toBeTruthy();
  });

  it("runs the chosen command and closes", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <Harness
        commands={[{ id: "go.show-editor", title: "Show editor", group: "Go to", run }]}
        onOpenChange={onOpenChange}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Open palette" }));
    await user.click(screen.getByRole("option", { name: /Show editor/ }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes before it runs, so a command can open a surface of its own", async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    render(
      <Harness
        commands={[
          {
            id: "go.show-editor",
            title: "Show editor",
            group: "Go to",
            run: () => {
              calls.push("run");
            },
          },
        ]}
        initialOpen
        onOpenChange={(open) => calls.push(`open:${open}`)}
      />,
    );

    await user.click(screen.getByRole("option", { name: /Show editor/ }));

    expect(calls).toEqual(["open:false", "run"]);
  });

  it("hands focus back to whatever had it before the palette", async () => {
    const user = userEvent.setup();
    render(<Harness commands={table()} />);
    const trigger = screen.getByRole("button", { name: "Open palette" });

    await user.click(trigger);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.click(screen.getByRole("option", { name: /Toggle panel/ }));

    expect(trigger).toHaveFocus();
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Harness commands={table()} initialOpen onOpenChange={onOpenChange} />);

    await user.keyboard("{Escape}");

    expect(onOpenChange).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes when the overlay behind it is clicked", async () => {
    const onOpenChange = vi.fn();
    render(<Harness commands={table()} initialOpen onOpenChange={onOpenChange} />);
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    if (!(overlay instanceof HTMLElement)) throw new Error("the palette has no overlay");

    // Radix arms its outside-pointerdown listener on a timeout after mount, and
    // dismisses a deferred press once the click lands.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.pointerDown(overlay, { button: 0 });
    fireEvent.click(overlay);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("starts from a clean box every time it is opened", async () => {
    const user = userEvent.setup();
    render(<Harness commands={table()} />);
    const trigger = screen.getByRole("button", { name: "Open palette" });
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(trigger);
    await user.type(screen.getByPlaceholderText("Type a command or search…"), "panel");
    expect(screen.queryByText("Toggle sidebar")).toBeNull();

    await user.keyboard("{Escape}");
    await user.click(trigger);

    expect(screen.getByPlaceholderText("Type a command or search…")).toHaveValue("");
    expect(screen.getByText("Toggle sidebar")).toBeTruthy();
  });

  it("stays closed when a command throws on the way out", async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const onOpenChange = vi.fn();
    render(
      <Harness
        commands={[
          {
            id: "boom",
            title: "Show editor",
            group: "Go to",
            run: () => {
              throw new Error("engine went away");
            },
          },
        ]}
        initialOpen
        onOpenChange={onOpenChange}
      />,
    );

    await user.click(screen.getByRole("option", { name: /Show editor/ }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(consoleError).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    consoleError.mockRestore();
  });

  it("reports a command that fails after the palette has closed", async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <Harness
        commands={[
          {
            id: "boom",
            title: "Show editor",
            group: "Go to",
            run: () => Promise.reject(new Error("engine went away")),
          },
        ]}
        initialOpen
      />,
    );

    await user.click(screen.getByRole("option", { name: /Show editor/ }));

    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    consoleError.mockRestore();
  });
});
