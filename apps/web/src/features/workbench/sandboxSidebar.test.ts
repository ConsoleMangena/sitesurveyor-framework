import { describe, expect, it, vi } from "vitest";

import {
  SIDEBAR_LIMITS,
  clampSidebarWidth,
  dragSidebarWidth,
  readSidebarWidth,
  saveSidebarWidth,
  sidebarStorageKey,
} from "./sandboxSidebar.ts";

function fakeStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    dump: () => Object.fromEntries(data),
  };
}

describe("sidebar widths", () => {
  it("keeps a dragged width inside the side's limits", () => {
    expect(clampSidebarWidth("left", 20)).toBe(SIDEBAR_LIMITS.left.min);
    expect(clampSidebarWidth("left", 9999)).toBe(SIDEBAR_LIMITS.left.max);
    expect(clampSidebarWidth("right", 300)).toBe(300);
    expect(clampSidebarWidth("right", Number.NaN)).toBe(SIDEBAR_LIMITS.right.initial);
  });

  it("falls back to the default when nothing usable is stored", () => {
    expect(readSidebarWidth("left", fakeStorage())).toBe(SIDEBAR_LIMITS.left.initial);
    expect(readSidebarWidth("left", fakeStorage({ [sidebarStorageKey("left")]: "nonsense" }))).toBe(
      SIDEBAR_LIMITS.left.initial,
    );
    expect(readSidebarWidth("left", null)).toBe(SIDEBAR_LIMITS.left.initial);
  });

  it("remembers the width it is given, clamped", () => {
    const storage = fakeStorage();
    saveSidebarWidth("right", 480, storage);
    expect(storage.dump()[sidebarStorageKey("right")]).toBe("480");
    saveSidebarWidth("left", 9000, storage);
    expect(storage.dump()[sidebarStorageKey("left")]).toBe(String(SIDEBAR_LIMITS.left.max));
    expect(readSidebarWidth("right", storage)).toBe(480);
  });

  it("survives storage that throws", () => {
    const hostile = {
      getItem: vi.fn(() => {
        throw new Error("denied");
      }),
      setItem: vi.fn(() => {
        throw new Error("denied");
      }),
    };
    expect(readSidebarWidth("left", hostile)).toBe(SIDEBAR_LIMITS.left.initial);
    expect(() => saveSidebarWidth("left", 260, hostile)).not.toThrow();
  });

  it("grows the left panel to the right and the right panel to the left", () => {
    // Dragging right widens the left panel...
    expect(dragSidebarWidth("left", 240, 500, 580)).toBe(320);
    // ...and narrows the right one, which grows as the pointer moves left.
    expect(dragSidebarWidth("right", 320, 500, 420)).toBe(400);
    expect(dragSidebarWidth("right", 320, 500, 900)).toBe(SIDEBAR_LIMITS.right.min);
  });

});
