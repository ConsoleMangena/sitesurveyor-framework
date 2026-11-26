import { describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@testing-library/react";

import { Check, Trash2 } from "lucide-react";

import { SwipeableRow } from "./swipeable-row.tsx";

function touch(el: Element, x: number) {
  return { touches: [{ clientX: x }] } as unknown as TouchEvent;
}

describe("SwipeableRow", () => {
  it("forwards a tap on the body when closed", () => {
    const onTap = vi.fn();
    render(
      <SwipeableRow
        onTap={onTap}
        actions={[{ label: "Read", icon: Check, onClick: vi.fn() }]}
      >
        <span>Row body</span>
      </SwipeableRow>,
    );
    fireEvent.click(screen.getByText("Row body"));
    expect(onTap).toHaveBeenCalledTimes(1);
  });

  it("reveals the actions after a left swipe and runs the tapped action", () => {
    const onRead = vi.fn();
    const onDelete = vi.fn();
    const onTap = vi.fn();
    const { container } = render(
      <SwipeableRow
        onTap={onTap}
        actions={[
          { label: "Read", icon: Check, onClick: onRead },
          { label: "Delete", icon: Trash2, destructive: true, onClick: onDelete },
        ]}
      >
        <span>Row body</span>
      </SwipeableRow>,
    );
    const body = screen.getByText("Row body").parentElement as HTMLElement;
    fireEvent.touchStart(body, touch(body, 300));
    fireEvent.touchMove(body, touch(body, 180)); // dx = -120, past half of 136
    fireEvent.touchEnd(body, touch(body, 180));
    // Body is translated fully open; the action buttons are now tabbable.
    expect(body.style.transform).toBe("translateX(-136px)");
    const deleteButton = screen.getByRole("button", { name: /delete/i });
    expect(deleteButton.tabIndex).toBe(0);
    fireEvent.click(deleteButton);
    expect(onDelete).toHaveBeenCalledTimes(1);
    // The swipe did not also fire the row tap.
    expect(onTap).not.toHaveBeenCalled();
  });

  it("closes instead of tapping when the actions are already open", () => {
    const onTap = vi.fn();
    const { container } = render(
      <SwipeableRow
        onTap={onTap}
        actions={[{ label: "Read", icon: Check, onClick: vi.fn() }]}
      >
        <span>Row body</span>
      </SwipeableRow>,
    );
    const body = screen.getByText("Row body").parentElement as HTMLElement;
    fireEvent.touchStart(body, touch(body, 300));
    fireEvent.touchMove(body, touch(body, 220));
    fireEvent.touchEnd(body, touch(body, 220));
    expect(body.style.transform).toBe("translateX(-68px)");
    fireEvent.click(body); // tapping the open row closes it, does not navigate
    expect(onTap).not.toHaveBeenCalled();
    expect(body.style.transform).toBe("translateX(0px)");
    expect(container).toBeTruthy();
  });
});
