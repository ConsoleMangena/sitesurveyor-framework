/**
 * A locked sidebar is folded and immovable.
 *
 * The guided Earth Observation form keeps the workspace frame, and the fold
 * there is not a preference to be toggled back: it used to be an effect that
 * closed the sidebar after paint, which flashed open on mount and snapped shut
 * again whenever the trigger, the rail or Cmd/Ctrl+B re-opened it.
 */

import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Sidebar, SidebarProvider, SidebarTrigger, useSidebar } from "./sidebar";

function Probe() {
  const { locked, state, toggleSidebar } = useSidebar();
  return (
    <div>
      <p data-testid="state">{state}</p>
      <p data-testid="locked">{String(locked)}</p>
      <button type="button" onClick={toggleSidebar}>
        probe toggle
      </button>
    </div>
  );
}

function renderProvider(locked: boolean) {
  return render(
    <SidebarProvider defaultOpen locked={locked}>
      <Sidebar data-testid="sidebar">
        <SidebarTrigger />
      </Sidebar>
      <Probe />
    </SidebarProvider>,
  );
}

describe("a locked sidebar", () => {
  it("paints folded even when the stored preference is open", () => {
    renderProvider(true);

    expect(screen.getByTestId("state").textContent).toBe("collapsed");
    expect(screen.getByTestId("locked").textContent).toBe("true");
  });

  it("cannot be toggled from the context, the trigger or the rail", () => {
    renderProvider(true);

    // No trigger is offered at all: a dead button reads as a broken one.
    expect(screen.queryByRole("button", { name: /toggle sidebar/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /toggle sidebar/i })).not.toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "probe toggle" }));
    expect(screen.getByTestId("state").textContent).toBe("collapsed");
  });

  it("ignores the Cmd/Ctrl+B shortcut", () => {
    renderProvider(true);

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    fireEvent.keyDown(window, { key: "b", metaKey: true });

    expect(screen.getByTestId("state").textContent).toBe("collapsed");
  });

  it("leaves the stored preference alone, so the page it hands back is the reader's", () => {
    document.cookie = "sidebar_state=true; path=/";
    renderProvider(true);

    fireEvent.click(screen.getByRole("button", { name: "probe toggle" }));

    expect(document.cookie).toContain("sidebar_state=true");
  });

  it("behaves normally the moment the lock is lifted", () => {
    document.cookie = "sidebar_state=true; path=/";
    const { rerender } = render(
      <SidebarProvider defaultOpen locked>
        <Sidebar data-testid="sidebar">
          <SidebarTrigger />
        </Sidebar>
        <Probe />
      </SidebarProvider>,
    );
    expect(screen.getByTestId("state").textContent).toBe("collapsed");

    rerender(
      <SidebarProvider defaultOpen locked={false}>
        <Sidebar data-testid="sidebar">
          <SidebarTrigger />
        </Sidebar>
        <Probe />
      </SidebarProvider>,
    );

    // The reader's own state comes back: the cookie said open, so it is open.
    expect(screen.getByTestId("state").textContent).toBe("expanded");
    expect(screen.getByRole("button", { name: /toggle sidebar/i })).toBeInTheDocument();
  });
});
