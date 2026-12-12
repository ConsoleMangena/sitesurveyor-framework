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
}: {
  side: SidebarSide;
  width: number;
  onResize: (width: number) => void;
}) {
  const drag = useRef<{ startX: number; startWidth: number } | null>(null);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: width };

    const move = (moveEvent: PointerEvent) => {
      if (!drag.current) return;
      onResize(dragSidebarWidth(side, drag.current.startWidth, drag.current.startX, moveEvent.clientX));
    };
    const up = () => {
      drag.current = null;
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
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
      onDoubleClick={() => onResize(SIDEBAR_LIMITS[side].initial)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 12;
        // The keys move the handle, not the panel: on the right side a step
        // left is a wider panel, exactly as dragging it left would be.
        const direction = side === "left" ? 1 : -1;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          onResize(clampSidebarWidth(side, width - step * direction));
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          onResize(clampSidebarWidth(side, width + step * direction));
        }
        if (event.key === "Home") {
          event.preventDefault();
          onResize(SIDEBAR_LIMITS[side].initial);
        }
      }}
      className="group relative z-10 hidden w-1.5 shrink-0 cursor-col-resize touch-none bg-transparent hover:bg-border focus-visible:bg-primary/40 focus-visible:outline-none md:block"
    >
      <span className="sr-only">Resize panel</span>
    </div>
  );
}
