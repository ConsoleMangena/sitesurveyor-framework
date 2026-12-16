/**
 * The Prepare view decides what an operator never sees written down: which
 * layer is the DEM, whether NDVI has its bands, how a raster wants to be
 * resampled, what a tool's output is called, how many overpasses a median can
 * read, and which two layers a change starts from. Each answer is a rule rather
 * than a piece of layout, so each one is tested here instead of trusted.
 */

import { describe, expect, it } from "vitest";

import {
  CLOUD_MASK_KEY,
  compositeAvailability,
  compositeRequest,
  defaultAlignOut,
  defaultCompositeOut,
  defaultDeltaOut,
  defaultDeriveOut,
  defaultKnob,
  defaultMosaicOut,
  deltaPair,
  deltaRequest,
  demLayer,
  deriveAvailability,
  deriveRequest,
  hasOpticalBands,
  isCategoricalLayer,
  isIndexLayer,
  nameWords,
  readCloudMask,
  saveCloudMask,
  sceneDates,
  targetFolderPath,
  tileGroups,
  tilePrefix,
  type LayerLike,
} from "./prepare";

/** A layer as `/layers` reports it, named by the one field a test cares about. */
function layer(name: string, overrides: Partial<LayerLike> = {}): LayerLike {
  return {
    id: `data/raw/${name}.tif`,
    name,
    group: "raw",
    dtype: "float32",
    suggested_cmap: "viridis",
    bands: ["1"],
    ...overrides,
  };
}

/** A scene folder as a fetch files it: one date under `sentinel-2/`. */
function scene(date: string, band = "optical_red"): LayerLike {
  return layer(band, { id: `data/raw/sentinel-2/${date}/${band}.tif` });
}

/** What an output raster from an earlier run looks like: newest by mtime. */
function output(name: string, mtime: number, overrides: Partial<LayerLike> = {}): LayerLike {
  return layer(name, { id: `outputs/${name}.tif`, group: "output", mtime, ...overrides });
}

/** A stand-in for `localStorage`, so the choice is read without a browser. */
function memoryStorage(seed: Record<string, string> = {}) {
  const entries = new Map(Object.entries(seed));
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
  };
}

describe("nameWords", () => {
  it("splits a workspace path into the words a name is made of", () => {
    expect(nameWords("data/raw/dem_north.tif")).toEqual([
      "data",
      "raw",
      "dem",
      "north",
      "tif",
    ]);
  });
});

describe("demLayer", () => {
  it("finds a DEM by the names a fetch gives it", () => {
    expect(demLayer([layer("optical_red"), layer("dem")])?.name).toBe("dem");
    expect(demLayer([layer("dem_srtm")])?.name).toBe("dem_srtm");
    expect(demLayer([layer("nasadem")])?.name).toBe("nasadem");
    expect(demLayer([layer("elevation")])?.name).toBe("elevation");
  });

  it("prefers the fetched DEM over one an operator derived", () => {
    const derived = layer("dem_clip", {
      id: "outputs/dem_clip.tif",
      group: "output",
    });
    expect(demLayer([derived, layer("dem")])?.name).toBe("dem");
    // With nothing in data/raw, a DEM anywhere is better than none.
    expect(demLayer([derived])?.name).toBe("dem_clip");
  });

  it("says nothing when the workspace holds no elevation", () => {
    expect(demLayer([layer("optical_nir"), layer("zones")])).toBeNull();
    expect(demLayer([])).toBeNull();
  });
});

describe("hasOpticalBands", () => {
  it("needs both bands NDVI divides, whichever files carry them", () => {
    expect(hasOpticalBands([layer("optical_nir"), layer("optical_red")])).toBe(true);
  });

  it("accepts one multi-band scene that names both", () => {
    expect(
      hasOpticalBands([layer("s2_composite", { bands: ["blue", "green", "red", "nir"] })]),
    ).toBe(true);
  });

  it("is false while either band is missing", () => {
    expect(hasOpticalBands([layer("optical_red")])).toBe(false);
    expect(hasOpticalBands([layer("optical_nir")])).toBe(false);
    expect(hasOpticalBands([])).toBe(false);
  });

  it("does not read a class name as a band", () => {
    // `predicted` holds "red" as a substring, not as a word.
    expect(hasOpticalBands([layer("predicted_zones")])).toBe(false);
  });
});

describe("resampling a layer wants", () => {
  it("keeps classes on nearest", () => {
    const landcover = layer("landcover", {
      dtype: "uint8",
      bands: ["class"],
      suggested_cmap: "viridis",
    });
    expect(isCategoricalLayer(landcover)).toBe(true);
    expect(defaultKnob(landcover)).toBe("nearest");
    expect(defaultKnob(layer("groundwater_zones", { dtype: "uint8" }))).toBe("nearest");
    // An integer raster with nothing else to say counts classes.
    expect(defaultKnob(layer("clusters", { dtype: "uint8" }))).toBe("nearest");
  });

  it("smooths a surface on bilinear, whatever it is stored as", () => {
    // A DEM is often int16; a terrain colormap is the engine saying so.
    expect(defaultKnob(layer("dem", { dtype: "int16", suggested_cmap: "terrain" }))).toBe(
      "bilinear",
    );
    // A float surface needs no second signal.
    expect(defaultKnob(layer("slope"))).toBe("bilinear");
    // Imagery is a measurement, not a class.
    expect(defaultKnob(layer("optical_red", { dtype: "uint16" }))).toBe("bilinear");
    // NDVI is continuous even though the engine colours it RdYlGn.
    expect(defaultKnob(layer("ndvi", { suggested_cmap: "RdYlGn" }))).toBe("bilinear");
  });

  it("falls back to the engine's own default with no layer chosen", () => {
    expect(defaultKnob(null)).toBe("nearest");
    expect(defaultKnob(undefined)).toBe("nearest");
  });
});

describe("default output names", () => {
  it("names an aligned copy after the layer it came from", () => {
    expect(defaultAlignOut("dem_north")).toBe("dem_north_aligned");
    expect(defaultAlignOut("data/raw/dem.tif")).toBe("dem_aligned");
    expect(defaultAlignOut(layer("optical_red"))).toBe("optical_red_aligned");
  });

  it("keeps a derived product's own name, which is what a method looks for", () => {
    expect(defaultDeriveOut("slope")).toBe("slope");
    expect(defaultDeriveOut("tpi")).toBe("tpi");
  });

  it("offers the mosaic a name before it is renamed", () => {
    expect(defaultMosaicOut()).toBe("mosaic");
  });
});

describe("targetFolderPath", () => {
  it("gives the workspace path of each folder a tool writes to", () => {
    expect(targetFolderPath("raw")).toBe("data/raw");
    expect(targetFolderPath("external")).toBe("data/external");
    expect(targetFolderPath("outputs")).toBe("outputs");
  });
});

describe("deriveRequest", () => {
  it("sends a terrain product to the folder methods read", () => {
    expect(deriveRequest("slope")).toEqual({ product: "slope", to: "external" });
    expect(deriveRequest("aspect")).toEqual({ product: "aspect", to: "external" });
  });

  it("names the light a hillshade is lit from, and TPI's radius", () => {
    expect(deriveRequest("hillshade")).toEqual({
      product: "hillshade",
      to: "external",
      azimuth: 315,
      altitude: 45,
    });
    expect(deriveRequest("tpi")).toEqual({
      product: "tpi",
      to: "external",
      radius_m: 300,
    });
  });

  it("carries the cloud-mask choice on NDVI, and only on NDVI", () => {
    // The engine masks by default; the panel says so rather than leaving it out.
    expect(deriveRequest("ndvi")).toEqual({
      product: "ndvi",
      to: "external",
      mask: true,
    });
    expect(deriveRequest("ndvi", { mask: false })).toEqual({
      product: "ndvi",
      to: "external",
      mask: false,
    });
    // Elevation is not a reflectance ratio: nothing there is cloud.
    expect(deriveRequest("slope", { mask: false })).toEqual({
      product: "slope",
      to: "external",
    });
  });
});

describe("deriveAvailability", () => {
  it("enables the terrain products once the workspace holds a DEM", () => {
    for (const product of ["slope", "aspect", "hillshade", "tpi"] as const) {
      expect(deriveAvailability(product, [layer("dem")])).toEqual({
        enabled: true,
        reason: null,
      });
    }
  });

  it("keeps them disabled without one, and says what to fetch", () => {
    const availability = deriveAvailability("slope", [layer("optical_red")]);
    expect(availability.enabled).toBe(false);
    expect(availability.reason).toMatch(/no dem/i);
    expect(availability.reason).toMatch(/elevation/i);
  });

  it("enables NDVI on the two bands, with or without a DEM", () => {
    expect(
      deriveAvailability("ndvi", [layer("optical_nir"), layer("optical_red")]).enabled,
    ).toBe(true);
    // NDVI divides bands; it reads no elevation at all.
    expect(deriveAvailability("ndvi", [layer("optical_nir")]).enabled).toBe(false);
  });

  it("keeps NDVI disabled without optical bands, and says which", () => {
    const availability = deriveAvailability("ndvi", [layer("dem")]);
    expect(availability.enabled).toBe(false);
    expect(availability.reason).toMatch(/red/i);
    expect(availability.reason).toMatch(/near-infrared/i);
  });
});

describe("tile groups", () => {
  it("names the prefix a tile shares with its siblings", () => {
    expect(tilePrefix(layer("dem_north"))).toBe("dem_");
    expect(tilePrefix(layer("mosaic"))).toBe("");
  });

  it("groups only the prefixes two layers or more answer to", () => {
    const groups = tileGroups([
      layer("dem_north"),
      layer("dem_south"),
      layer("optical_red"),
      layer("slope"),
    ]);
    expect(groups.map((group) => group.prefix)).toEqual(["dem_"]);
    expect(groups[0].layers.map((entry) => entry.name)).toEqual([
      "dem_north",
      "dem_south",
    ]);
  });

  it("has nothing to offer when no product came back in tiles", () => {
    expect(tileGroups([layer("mosaic"), layer("slope")])).toEqual([]);
    expect(tileGroups([])).toEqual([]);
  });
});

describe("the cloud-mask choice", () => {
  it("masks by default, which is what the engine does", () => {
    expect(readCloudMask(memoryStorage())).toBe(true);
    // No storage at all — a test double, a locked-down browser.
    expect(readCloudMask(null)).toBe(true);
  });

  it("reads what it wrote, both ways", () => {
    const storage = memoryStorage();
    saveCloudMask(false, storage);
    expect(storage.entries.get(CLOUD_MASK_KEY)).toBe("0");
    expect(readCloudMask(storage)).toBe(false);

    saveCloudMask(true, storage);
    expect(readCloudMask(storage)).toBe(true);
  });

  it("stays masked when the stored value is not one it wrote", () => {
    expect(readCloudMask(memoryStorage({ [CLOUD_MASK_KEY]: "yes" }))).toBe(true);
    expect(
      readCloudMask({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toBe(true);
  });

  it("survives a store that refuses to be written", () => {
    expect(() =>
      saveCloudMask(false, {
        setItem: () => {
          throw new Error("quota");
        },
      }),
    ).not.toThrow();
  });
});

describe("sceneDates", () => {
  it("counts the overpass folder each fetched scene lands in", () => {
    expect(
      sceneDates([
        scene("2023-06-05"),
        scene("2023-06-05", "optical_nir"),
        scene("2024-08-11"),
      ]),
    ).toEqual(["2023-06-05", "2024-08-11"]);
  });

  it("does not read a provider's annual composite as an overpass", () => {
    expect(
      sceneDates([
        layer("optical_red", { id: "data/raw/sentinel-2/2023-annual/optical_red.tif" }),
        layer("optical_red", { id: "data/raw/sentinel-2/2023-06-05_2024-08-11-median/optical_red.tif" }),
      ]),
    ).toEqual([]);
  });

  it("ignores everything outside the Sentinel-2 folder", () => {
    expect(sceneDates([layer("dem"), layer("ndvi", { id: "outputs/ndvi.tif" })])).toEqual([]);
  });
});

describe("median composite", () => {
  it("names it the way the engine names one it was not asked to name", () => {
    expect(defaultCompositeOut()).toBe("median");
    expect(defaultCompositeOut("2023-06-05")).toBe("median");
    expect(defaultCompositeOut(undefined, "2024-08-11")).toBe("median");
    expect(defaultCompositeOut("2023-06-05", "2024-08-11")).toBe(
      "2023-06-05_2024-08-11-median",
    );
  });

  it("stays disabled under two overpasses, and says how many are held", () => {
    const none = compositeAvailability([layer("dem")]);
    expect(none.enabled).toBe(false);
    expect(none.reason).toMatch(/two overpasses/i);
    expect(none.reason).toMatch(/none/i);

    const one = compositeAvailability([scene("2023-06-05")]);
    expect(one.enabled).toBe(false);
    expect(one.reason).toContain("2023-06-05");
    expect(one.dates).toEqual(["2023-06-05"]);
  });

  it("enables at two overpasses, and reads both", () => {
    const availability = compositeAvailability([
      scene("2024-08-11"),
      scene("2023-06-05"),
    ]);
    expect(availability).toEqual({
      enabled: true,
      reason: null,
      dates: ["2023-06-05", "2024-08-11"],
      chosen: ["2023-06-05", "2024-08-11"],
    });
  });

  it("counts only the overpasses a from/to window keeps", () => {
    const layers = [scene("2023-06-05"), scene("2024-08-11")];
    expect(compositeAvailability(layers, { from: "2024-01-01" }).chosen).toEqual([
      "2024-08-11",
    ]);
    expect(compositeAvailability(layers, { from: "2024-01-01" }).enabled).toBe(false);
    const backwards = compositeAvailability(layers, { from: "2024-08-12" });
    expect(backwards.enabled).toBe(false);
    expect(backwards.reason).toMatch(/holds 2023-06-05, 2024-08-11/);
  });

  it("posts the window, the label and the engine's floor of two scenes", () => {
    expect(compositeRequest({})).toEqual({ out: "median", min_scenes: 2 });
    expect(
      compositeRequest({ from: "2023-06-05", to: "2024-08-11" }),
    ).toEqual({
      from: "2023-06-05",
      to: "2024-08-11",
      out: "2023-06-05_2024-08-11-median",
      min_scenes: 2,
    });
    // A typed name wins over the label the bounds would have made.
    expect(compositeRequest({ from: "2023-06-05", to: "2024-08-11", out: " dry " })).toEqual({
      from: "2023-06-05",
      to: "2024-08-11",
      out: "dry",
      min_scenes: 2,
    });
  });
});

describe("the pair a change starts from", () => {
  it("picks the newest two outputs", () => {
    const older = output("ndvi_2023", 1_700_000_000);
    const newest = output("ndvi_2024", 1_760_000_000);
    const middle = output("score", 1_730_000_000);
    expect(deltaPair([older, middle, newest])).toEqual({ a: newest, b: middle });
  });

  it("falls back to two indices when fewer than two outputs exist", () => {
    // The newer fetch is `a`, so a positive difference is ground that gained.
    const first = { ...scene("2023-06-05", "ndvi"), mtime: 1_700_000_000 };
    const second = { ...scene("2024-08-11", "ndvi"), mtime: 1_760_000_000 };
    expect(deltaPair([first, output("score", 5), second])).toEqual({
      a: second,
      b: first,
    });
  });

  it("leaves the pair to the operator when neither rule fits", () => {
    expect(deltaPair([layer("dem"), layer("landcover")])).toBeNull();
    expect(deltaPair([layer("dem")])).toBeNull();
    expect(deltaPair([])).toBeNull();
  });

  it("knows an index by the words the engine names it with", () => {
    expect(isIndexLayer(layer("ndvi"))).toBe(true);
    expect(isIndexLayer(layer("ndwi_2023"))).toBe(true);
    expect(isIndexLayer(layer("predicted_ndbi_zones"))).toBe(true);
    expect(isIndexLayer(layer("dem"))).toBe(false);
  });

  it("posts a − b under the name the engine would have given it", () => {
    const a = output("ndvi_2024", 2);
    const b = output("ndvi_2023", 1);
    expect(defaultDeltaOut(a, b)).toBe("ndvi_2024_minus_ndvi_2023");
    expect(deltaRequest(a, b)).toEqual({
      a: "outputs/ndvi_2024.tif",
      b: "outputs/ndvi_2023.tif",
      to: "external",
    });
  });
});
