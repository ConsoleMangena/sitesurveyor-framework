/**
 * The pure helpers behind the Files panel: what a path is, which folder an
 * artifact belongs to, and how the panel groups what `/files` returned.
 *
 * A fetch no longer drops loose rasters in `data/raw`: it files each product
 * under what it is and when it was taken, so these helpers carry the two
 * spellings of one file — the basename a row shows and the relative path a
 * download, a copy or a console expression takes.
 */

import { describe, expect, it } from "vitest";

import {
  artifactPath,
  directoryFolder,
  filePath,
  filterArtifacts,
  folderLabel,
  folderPath,
  formatBytes,
  groupByFolder,
  groupFiles,
  isRasterFileName,
} from "./fileList";
import type { FileArtifact } from "./types";
import { isVectorFileName } from "./vectors";

/** A `data/raw` listing as the new contract sends it: flat and nested alike. */
const RAW: FileArtifact[] = [
  {
    name: "landcover.tif",
    path: "worldcover-2021/landcover.tif",
    folder: "worldcover-2021",
    kind: "raster",
    size_bytes: 10,
    mtime: 1,
  },
  {
    name: "scene.json",
    path: "sentinel-2/2023-06-05/scene.json",
    folder: "sentinel-2/2023-06-05",
    kind: "document",
    size_bytes: 20,
    mtime: 1,
  },
  {
    name: "optical_red.tif",
    path: "sentinel-2/2023-06-05/optical_red.tif",
    folder: "sentinel-2/2023-06-05",
    kind: "raster",
    size_bytes: 30,
    mtime: 1,
  },
  {
    name: "dem.tif",
    path: "cop-dem/dem.tif",
    folder: "cop-dem",
    kind: "raster",
    size_bytes: 40,
    mtime: 1,
  },
  {
    name: "optical_green.tif",
    path: "sentinel-2/2023-annual/optical_green.tif",
    folder: "sentinel-2/2023-annual",
    kind: "raster",
    size_bytes: 50,
    mtime: 1,
  },
  {
    name: "ndvi.tif",
    path: "ndvi.tif",
    folder: "",
    kind: "raster",
    size_bytes: 60,
    mtime: 1,
  },
];

describe("fileList — workspace paths", () => {
  it("names the workspace folder each engine directory stands for", () => {
    expect(directoryFolder("raw")).toBe("data/raw");
    expect(directoryFolder("external")).toBe("data/external");
    expect(directoryFolder("out")).toBe("outputs");
    expect(directoryFolder()).toBe("outputs");
  });

  it("keeps taking a bare filename, for a flat folder", () => {
    expect(filePath("stats.csv")).toBe("outputs/stats.csv");
    expect(filePath("dem.tif", "raw")).toBe("data/raw/dem.tif");
    expect(filePath("rain_mean.tif", "external")).toBe("data/external/rain_mean.tif");
  });

  it("builds the nested path of an artifact, not its basename", () => {
    const band = RAW[2];
    expect(artifactPath(band, "raw")).toBe("data/raw/sentinel-2/2023-06-05/optical_red.tif");
    // The same helper through the flat spelling, for the callers that had a name.
    expect(filePath(band, "raw")).toBe(artifactPath(band, "raw"));
    expect(artifactPath(RAW[5], "raw")).toBe("data/raw/ndvi.tif");
    expect(artifactPath({ ...RAW[0], path: "evidence/soil.tif" }, "external")).toBe(
      "data/external/evidence/soil.tif",
    );
  });

  it("names a folder itself, and the top level as the folder it is in", () => {
    expect(folderPath("sentinel-2/2023-06-05", "raw")).toBe("data/raw/sentinel-2/2023-06-05");
    expect(folderPath("", "raw")).toBe("data/raw");
    expect(folderPath("cop-dem")).toBe("outputs/cop-dem");
    expect(folderLabel("sentinel-2/2023-06-05")).toBe("sentinel-2/2023-06-05");
    expect(folderLabel("")).toBe("(top level)");
  });
});

describe("fileList — grouping by folder", () => {
  it("puts the top level first, then parents before their subfolders, each alphabetically", () => {
    expect(groupByFolder(RAW).map((group) => group.folder)).toEqual([
      "",
      "cop-dem",
      "worldcover-2021",
      "sentinel-2/2023-06-05",
      "sentinel-2/2023-annual",
    ]);
  });

  it("keeps every artifact, ordered by name inside its folder", () => {
    const groups = groupByFolder(RAW);
    expect(groups.reduce((sum, group) => sum + group.files.length, 0)).toBe(RAW.length);
    const scene = groups.find((group) => group.folder === "sentinel-2/2023-06-05");
    expect(scene?.files.map((file) => file.name)).toEqual(["optical_red.tif", "scene.json"]);
    // A folder above its own subfolder, whatever the names are.
    const parents = groupByFolder([
      { ...RAW[3], folder: "a/b", path: "a/b/dem.tif" },
      { ...RAW[0], folder: "a", path: "a/landcover.tif" },
    ]);
    expect(parents.map((group) => group.folder)).toEqual(["a", "a/b"]);
  });

  it("treats a folder written with a trailing slash as the same folder", () => {
    expect(
      groupByFolder([{ ...RAW[3], folder: "cop-dem/" }]).map((group) => group.folder),
    ).toEqual(["cop-dem"]);
  });

  it("groups nothing into nothing", () => {
    expect(groupByFolder([])).toEqual([]);
  });

  it("orders kind groups the way the panel shows them", () => {
    const files: FileArtifact[] = [
      { ...RAW[5], name: "ndvi.png", path: "ndvi.png", kind: "image" },
      { ...RAW[5], name: "stats.csv", path: "stats.csv", kind: "table" },
      { ...RAW[5], name: "aoi.geojson", path: "aoi.geojson", kind: "gis" },
      RAW[5],
    ];
    expect(groupFiles(files).map((group) => group.kind)).toEqual([
      "image",
      "table",
      "gis",
      "raster",
    ]);
  });
});

describe("fileList — search", () => {
  it("matches the basename", () => {
    expect(filterArtifacts(RAW, "optical_red").map((file) => file.name)).toEqual([
      "optical_red.tif",
    ]);
  });

  it("matches a folder segment, so a whole scene comes back", () => {
    expect(filterArtifacts(RAW, "2023-06").map((file) => file.path)).toEqual([
      "sentinel-2/2023-06-05/scene.json",
      "sentinel-2/2023-06-05/optical_red.tif",
    ]);
    expect(filterArtifacts(RAW, "cop-dem").map((file) => file.name)).toEqual(["dem.tif"]);
    expect(filterArtifacts(RAW, "sentinel-2").length).toBe(3);
  });

  it("ignores case and surrounding space, and keeps everything when empty", () => {
    expect(filterArtifacts(RAW, "  DEM.TIF ").map((file) => file.name)).toEqual(["dem.tif"]);
    expect(filterArtifacts(RAW, "")).toBe(RAW);
    expect(filterArtifacts(RAW, "nothing-like-this")).toEqual([]);
  });
});

describe("fileList — files", () => {
  it("knows which files the canvas can draw", () => {
    expect(isVectorFileName("aoi.geojson")).toBe(true);
    expect(isVectorFileName("sites.KML")).toBe(true);
    expect(isVectorFileName("ndvi.png")).toBe(false);
    expect(isVectorFileName("master_site_dossier.json")).toBe(false);
  });

  it("knows a GeoTIFF from anything else, by its basename", () => {
    expect(isRasterFileName("sentinel-2/2023-06-05/optical_red.TIF")).toBe(true);
    expect(isRasterFileName("dem.geotiff")).toBe(true);
    expect(isRasterFileName("stats.csv")).toBe(false);
  });

  it("keeps sizes readable and never negative", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(5 * 1024 * 1024 * 1024)).toBe("5.00 GB");
    expect(formatBytes(-1)).toBe("—");
  });
});
