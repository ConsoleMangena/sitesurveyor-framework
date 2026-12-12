/**
 * Ring hygiene: the AOI the map hands over should carry the corners the
 * operator clicked, not the ones Leaflet reported twice.
 */

import { describe, expect, it } from "vitest";

import { dropRepeatedCorners } from "./vectors";

describe("dropRepeatedCorners", () => {
  it("removes the corner a double-click reports twice", () => {
    const ring: Array<[number, number]> = [
      [30.0683, -19.6163],
      [30.061, -19.6308],
      [30.0786, -19.6335],
      [30.0799, -19.6154],
      [30.0799, -19.6154],
    ];
    expect(dropRepeatedCorners(ring)).toEqual([
      [30.0683, -19.6163],
      [30.061, -19.6308],
      [30.0786, -19.6335],
      [30.0799, -19.6154],
    ]);
  });

  it("leaves a ring with no repeats as it was", () => {
    const ring: Array<[number, number]> = [
      [29.7, -19.6],
      [30, -19.6],
      [30, -19.4],
    ];
    expect(dropRepeatedCorners(ring)).toEqual(ring);
  });

  it("keeps a closed ring's first and last corner", () => {
    const ring: Array<[number, number]> = [
      [29.7, -19.6],
      [30, -19.6],
      [30, -19.4],
      [29.7, -19.6],
    ];
    expect(dropRepeatedCorners(ring)).toHaveLength(4);
  });
});
