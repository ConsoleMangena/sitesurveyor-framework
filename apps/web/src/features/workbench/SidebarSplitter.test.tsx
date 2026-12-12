import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import SidebarSplitter from "./SidebarSplitter.tsx";
import { SIDEBAR_LIMITS } from "./sandboxSidebar.ts";

describe("sidebar splitter", () => {
  it("announces the panel width it controls", () => {
    render(<SidebarSplitter side="left" width={240} onResize={vi.fn()} />);
    const handle = screen.getByRole("separator", { name: /layer panel/i });
    expect(handle).toHaveAttribute("aria-valuenow", "240");
    expect(handle).toHaveAttribute("aria-valuemin", String(SIDEBAR_LIMITS.left.min));
    expect(handle).toHaveAttribute("aria-valuemax", String(SIDEBAR_LIMITS.left.max));
  });

  it("resizes with the arrow keys, and further with shift", () => {
    const onResize = vi.fn();
    render(<SidebarSplitter side="left" width={240} onResize={onResize} />);
    const handle = screen.getByRole("separator", { name: /layer panel/i });

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onResize).toHaveBeenLastCalledWith(252);

    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
    expect(onResize).toHaveBeenLastCalledWith(272);

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onResize).toHaveBeenLastCalledWith(228);
  });

  it("will not drag a panel below its minimum", () => {
    const onResize = vi.fn();
    render(<SidebarSplitter side="right" width={290} onResize={onResize} />);
    const handle = screen.getByRole("separator", { name: /sandbox panel/i });

    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
    expect(onResize).toHaveBeenLastCalledWith(SIDEBAR_LIMITS.right.min);
  });

  it("restores the default width from Home or a double-click", () => {
    const onResize = vi.fn();
    render(<SidebarSplitter side="right" width={480} onResize={onResize} />);
    const handle = screen.getByRole("separator", { name: /sandbox panel/i });

    fireEvent.keyDown(handle, { key: "Home" });
    expect(onResize).toHaveBeenLastCalledWith(SIDEBAR_LIMITS.right.initial);

    fireEvent.doubleClick(handle);
    expect(onResize).toHaveBeenLastCalledWith(SIDEBAR_LIMITS.right.initial);
  });
});
