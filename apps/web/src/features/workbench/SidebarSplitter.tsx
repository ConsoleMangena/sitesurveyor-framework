/**
 * The splitter between a side panel and the map canvas.
 *
 * Dragging is the usual way to size a GIS panel; the arrow keys do the same
 * for a keyboard, Home restores the default, and the value is announced so a
 * screen reader knows what the drag is changing.
 */

import { useRef } from "react";
import {
  SIDEBAR_LIMITS,
  clampSidebarWidth,
  dragSidebarWidth,
  type SidebarSide,
} from "./sandboxSidebar";

export default function SidebarSplitter({
  side,
  width,
  onResize,
  onCommit,
}: {
  side: SidebarSide;
  width: number;
  onResize: (width: number) => void;
  /** Called once when the drag ends, with the final width — for persisting. */
  onCommit?: (width: number) => void;
}) {
  const drag = useRef<{ startX: number; startWidth: number; last: number } | null>(null);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: width, last: width };

    const move = (moveEvent: PointerEvent) => {
      if (!drag.current) return;
      const next = dragSidebarWidth(side, drag.current.startWidth, drag.current.startX, moveEvent.clientX);
      drag.current.last = next;
      onResize(next);
    };
    const up = () => {
      // Persist once, at release — not on every pixel of the drag.
      if (drag.current) onCommit?.(drag.current.last);
      drag.current = null;
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize the ${side === "left" ? "layer" : "sandbox"} panel`}
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_LIMITS[side].min}
      aria-valuemax={SIDEBAR_LIMITS[side].max}
      tabIndex={0}
      title={`Drag to resize the ${side === "left" ? "layer" : "sandbox"} panel — double-click to reset`}
      onPointerDown={onPointerDown}
      onDoubleClick={() => {
        onResize(SIDEBAR_LIMITS[side].initial);
        onCommit?.(SIDEBAR_LIMITS[side].initial);
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 12;
        // The keys move the handle, not the panel: on the right side a step
        // left is a wider panel, exactly as dragging it left would be.
        const direction = side === "left" ? 1 : -1;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          const next = clampSidebarWidth(side, width - step * direction);
          onResize(next);
          onCommit?.(next);
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          const next = clampSidebarWidth(side, width + step * direction);
          onResize(next);
          onCommit?.(next);
        }
        if (event.key === "Home") {
          event.preventDefault();
          onResize(SIDEBAR_LIMITS[side].initial);
          onCommit?.(SIDEBAR_LIMITS[side].initial);
        }
      }}
      className="group relative z-10 hidden w-1.5 shrink-0 cursor-col-resize touch-none bg-transparent hover:bg-border focus-visible:bg-primary/40 focus-visible:outline-none md:block"
    >
      <span className="sr-only">Resize panel</span>
    </div>
  );
}
