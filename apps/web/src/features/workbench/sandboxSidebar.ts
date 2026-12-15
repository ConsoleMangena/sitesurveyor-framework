/**
 * Sidebar geometry for the sandbox workspace.
 *
 * A GIS workspace is measured in panels: the operator drags the splitter until
 * the canvas is the size their map needs, and the width is remembered. The
 * sandbox opens at 1000x620 logical, where a 300 px sidebar and a 44 px
 * activity bar leave the editor group around 650, so the width has to be the
 * operator's -- within limits that keep both the sidebar and the map usable.
 */

export type SidebarSide = "left" | "right";

export interface SidebarLimits {
  min: number;
  max: number;
  initial: number;
}

export const SIDEBAR_LIMITS: Record<SidebarSide, SidebarLimits> = {
  /**
   * The one sidebar: the script list, the layer tree, the run form, the engine.
   * Narrow enough to leave the map most of the window, wide enough for a script
   * name and a delete button on one row.
   */
  left: { min: 200, max: 560, initial: 300 },
  /**
   * No longer used by the sandbox, which carries a single sidebar. Kept because
   * the splitter is a two-sided control and its own tests drive both sides; a
   * panel docked right would size from here.
   */
  right: { min: 280, max: 520, initial: 320 },
};

export const sidebarStorageKey = (side: SidebarSide) => `wb:${side}-width`;

/** Keep a width inside the side's limits; a non-number falls back to the default. */
export function clampSidebarWidth(side: SidebarSide, width: number): number {
  const { min, max, initial } = SIDEBAR_LIMITS[side];
  if (!Number.isFinite(width)) return initial;
  return Math.min(Math.max(Math.round(width), min), max);
}

/** The remembered width, or the default when nothing usable is stored. */
export function readSidebarWidth(
  side: SidebarSide,
  storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): number {
  if (!storage) return SIDEBAR_LIMITS[side].initial;
  try {
    const raw = storage.getItem(sidebarStorageKey(side));
    if (raw === null) return SIDEBAR_LIMITS[side].initial;
    const value = Number(raw);
    return Number.isFinite(value) ? clampSidebarWidth(side, value) : SIDEBAR_LIMITS[side].initial;
  } catch {
    // Private mode, a full quota: the default width still works.
    return SIDEBAR_LIMITS[side].initial;
  }
}

export function saveSidebarWidth(
  side: SidebarSide,
  width: number,
  storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage,
): void {
  if (!storage) return;
  try {
    storage.setItem(sidebarStorageKey(side), String(clampSidebarWidth(side, width)));
  } catch {
    // Convenience only: this window keeps the width it was dragged to.
  }
}

/**
 * The width a splitter drag lands on.
 *
 * The left panel grows to the right and the right panel grows to the left, so
 * the same pointer movement means opposite things on either side.
 */
export function dragSidebarWidth(
  side: SidebarSide,
  startWidth: number,
  startX: number,
  clientX: number,
): number {
  const delta = side === "left" ? clientX - startX : startX - clientX;
  return clampSidebarWidth(side, startWidth + delta);
}
