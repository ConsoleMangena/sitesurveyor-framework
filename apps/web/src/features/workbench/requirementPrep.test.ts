import { describe, expect, it } from "vitest";

import { EXTERNAL_DIR, keyWords, preparationFor } from "./requirementPrep";

describe("preparing a method's requirements", () => {
  it("builds the NDVI the recharge method asks for", () => {
    expect(preparationFor("ndvi")).toEqual({
      action: "Build NDVI",
      product: "outputs/ndvi.tif",
      into: EXTERNAL_DIR,
      kind: "ndvi",
    });
  });

  it("leaves rainfall to the operator, because the engine fetches imagery only", () => {
    for (const key of ["rainfall", "rain_mean", "chirps_rainfall"]) {
      expect(preparationFor(key)).toBeNull();
    }
  });

  it("offers nothing for evidence the engine cannot produce", () => {
    expect(preparationFor("lineament_density")).toBeNull();
    expect(preparationFor("aoi")).toBeNull();
    // A word that merely contains the letters is not the word: no near misses.
    expect(preparationFor("terrain")).toBeNull();
  });

  it("splits a key into the words a filename would carry", () => {
    expect(keyWords("lineament_density")).toEqual(["lineament", "density"]);
    expect(keyWords("NDVI")).toEqual(["ndvi"]);
  });
});
