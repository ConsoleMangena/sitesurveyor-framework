/**
 * Workbench client tests: the sidecar URL contract and the store's refresh
 * behaviour — the pieces the QGIS-style UI depends on.
 *
 * In the test environment there is no Tauri shell, so `connectEngine` must
 * resolve to null and the store must settle on its offline state instead of
 * pretending an engine exists.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { EngineApi } from "./engineApi";
import { useWorkbenchStore } from "./workbench-store";
import type { EngineHealth, LayerInfo } from "./types";

describe("EngineApi", () => {
  const api = new EngineApi(8123);

  it("builds tile URLs on the sidecar port with XYZ placeholders", () => {
    const url = api.tileUrl("raw__dem.tif", "terrain", "2,98");
    expect(url).toBe(
      "http://127.0.0.1:8123/tiles/raw__dem.tif/{z}/{x}/{y}.png?cmap=terrain&clip=2%2C98",
    );
  });

  it("encodes unsafe characters in layer ids", () => {
    const url = api.tileUrl("out__zone 1.tif", "magma", "2,98");
    expect(url).toContain("/tiles/out__zone%201.tif/");
  });

  it("exposes file download URLs", () => {
    expect(api.fileUrl("master_site_dossier.json")).toBe(
      "http://127.0.0.1:8123/files/master_site_dossier.json",
    );
    expect(api.fileUrl("a b.csv")).toBe("http://127.0.0.1:8123/files/a%20b.csv");
  });
});

describe("workbench store", () => {
  beforeEach(() => {
    useWorkbenchStore.setState({
      connection: "connecting",
      api: null,
      health: null,
      categories: [],
      hasApiKey: false,
      layers: [],
      styles: {},
      weights: {},
      sites: [],
      files: [],
      log: [],
      job: null,
      flyTo: null,
    });
  });

  it("goes offline outside the desktop shell", async () => {
    await useWorkbenchStore.getState().connect();
    expect(useWorkbenchStore.getState().connection).toBe("offline");
    expect(useWorkbenchStore.getState().api).toBeNull();
  });

  it("keeps the operator's styles across a refresh and hides new layers", async () => {
    const layerA: LayerInfo = {
      id: "raw__dem.tif",
      name: "dem.tif",
      group: "raw",
      path: "X:/raw/dem.tif",
      crs: "EPSG:32735",
      bounds_wgs84: [29.7, -19.6, 30.0, -19.4],
      width: 100,
      height: 100,
      count: 1,
      dtype: "float32",
      nodata: -9999,
      suggested_cmap: "terrain",
      size_bytes: 4096,
      mtime: 1,
    };
    const layerB: LayerInfo = {
      ...layerA,
      id: "out__gwpz_index.tif",
      name: "gwpz_index.tif",
      group: "output",
      suggested_cmap: "magma",
    };

    useWorkbenchStore.setState({
      api: {
        health: async () => ({}) as EngineHealth,
        layers: async () => [layerA],
        status: async () => ({ categories: [], has_api_key: false, outputs: [] }),
        weights: async () => ({}),
        sites: async () => [],
        files: async () => [],
      } as unknown as EngineApi,
    });

    const store = useWorkbenchStore.getState();
    await store.refresh();
    store.toggleLayer("raw__dem.tif");
    useWorkbenchStore.setState({
      api: {
        health: async () => ({}) as EngineHealth,
        layers: async () => [layerA, layerB],
        status: async () => ({ categories: [], has_api_key: false, outputs: [] }),
        weights: async () => ({}),
        sites: async () => [],
        files: async () => [],
      } as unknown as EngineApi,
    });
    await useWorkbenchStore.getState().refresh();

    const styles = useWorkbenchStore.getState().styles;
    // dem.tif kept the operator's visibility; the new output starts hidden
    // with its suggested colormap.
    expect(styles["raw__dem.tif"].visible).toBe(true);
    expect(styles["out__gwpz_index.tif"]).toEqual({
      visible: false,
      opacity: 1,
      cmap: "magma",
    });
  });

  it("capacitates the log and appends lines in order", () => {
    const store = useWorkbenchStore.getState();
    store.appendLog("first");
    store.appendLog("second");
    expect(useWorkbenchStore.getState().log).toEqual(["first", "second"]);
  });

  it("flies to a requested site and clears the request", () => {
    const store = useWorkbenchStore.getState();
    store.requestFlyTo(-19.5, 29.8);
    expect(useWorkbenchStore.getState().flyTo).toEqual({ lat: -19.5, lon: 29.8 });
    store.clearFlyTo();
    expect(useWorkbenchStore.getState().flyTo).toBeNull();
  });
});
