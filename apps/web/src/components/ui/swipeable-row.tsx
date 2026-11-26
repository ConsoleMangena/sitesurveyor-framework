import { useRef, useState, type ReactNode, type TouchEvent } from "react";

import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils.ts";

export interface SwipeAction {
  label: string;
  icon: LucideIcon;
  destructive?: boolean;
  onClick: () => void;
}

const ACTION_WIDTH = 68;

/**
 * A list row with swipe-to-reveal actions on touch devices (field teams on
 * phones). Swiping left reveals the action buttons; tapping the row body
 * either forwards the tap (when closed) or closes the actions (when open).
 * Actions are also reachable on desktop via the revealed buttons after a
 * drag, and the row content keeps its own click handling.
 */
export function SwipeableRow({
  actions,
  children,
  className,
  onTap,
}: {
  actions: SwipeAction[];
  children: ReactNode;
  className?: string;
  /** Called when the row body is tapped while the actions are closed. */
  onTap?: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const startX = useRef<number | null>(null);
  const actionsWidth = actions.length * ACTION_WIDTH;
  const open = offset < -4;

  const onTouchStart = (event: TouchEvent) => {
    startX.current = event.touches[0].clientX;
    setDragging(true);
  };

  const onTouchMove = (event: TouchEvent) => {
    if (startX.current === null) return;
    const dx = event.touches[0].clientX - startX.current;
    setOffset(Math.max(-actionsWidth, Math.min(0, dx)));
  };

  const onTouchEnd = () => {
    if (startX.current === null) return;
    startX.current = null;
    setDragging(false);
    // Snap open past half the actions width, otherwise close.
    setOffset(offset < -actionsWidth / 2 ? -actionsWidth : 0);
  };

  const handleBodyClick = () => {
    if (open) {
      setOffset(0);
      return;
    }
    onTap?.();
  };

  const handleBodyKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      handleBodyClick();
    }
  };

  return (
    <div className={cn("relative overflow-hidden", className)}>
      {/* Revealed actions, anchored to the right edge. */}
      <div
        className="absolute inset-y-0 right-0 flex"
        style={{ width: actionsWidth }}
        aria-hidden={!open}
      >
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            tabIndex={open ? 0 : -1}
            onClick={() => {
              action.onClick();
              setOffset(0);
            }}
            className={cn(
              "flex h-full flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-white",
              action.destructive ? "bg-destructive" : "bg-primary",
            )}
            style={{ width: ACTION_WIDTH }}
          >
            <action.icon className="size-4" aria-hidden="true" />
            {action.label}
          </button>
        ))}
      </div>
      {/* Row body, translated by the swipe offset. */}
      <div
        role={onTap ? "button" : undefined}
        tabIndex={onTap ? 0 : undefined}
        onClick={handleBodyClick}
        onKeyDown={onTap ? handleBodyKeyDown : undefined}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        className="relative bg-background transition-transform duration-150 ease-out"
        style={{
          transform: `translateX(${offset}px)`,
          transition: dragging ? "none" : undefined,
          touchAction: "pan-y",
        }}
      >
        {children}
      </div>
    </div>
  );
}
