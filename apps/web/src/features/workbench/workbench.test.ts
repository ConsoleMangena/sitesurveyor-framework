/**
 * Workbench client tests: the sidecar URL contract and the store's refresh
 * behaviour — the pieces the QGIS-style UI depends on.
 *
 * In the test environment there is no Tauri shell and no engine to reach, so
 * `connectEngine` must resolve to null and the store must settle on its
 * offline state instead of pretending an engine exists.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { EngineApi } from "./engineApi";
import { useWorkbenchStore } from "./workbench-store";
import { parseGeoJson, parseKml, polygonRingFromGeoJson, ringAoi } from "./vectors";
import type { EngineHealth, JobInfo, LayerInfo } from "./types";

// The desktop shell is mocked so one test can drive `connect` end to end;
// every other test keeps the default, a browser with no shell at all.
const tauriMocks = vi.hoisted(() => ({
  invokeShell: vi.fn(),
  isTauri: vi.fn(() => false),
  loadEvent: vi.fn(async () => ({ listen: vi.fn(async () => vi.fn()) })),
}));

vi.mock("@/lib/desktop/tauri", () => tauriMocks);

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeJob(id: string, status: JobInfo["status"]): JobInfo {
  return {
    id,
    kind: "indices",
    title: id,
    status,
    error: null,
    started: 1,
    finished: 2,
    events: 0,
    dropped: 0,
  };
}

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

  it("carries the token on URLs fetched outside the header transport", () => {
    // A hosted engine needs the token on tile <img> and download URLs too:
    // neither can set an Authorization header.
    const hosted = new EngineApi(undefined, { baseUrl: "https://eo.example.com", token: "s3cret" });
    expect(hosted.tileUrl("raw__dem.tif", "terrain", "2,98")).toContain("&token=s3cret");
    expect(hosted.rgbTileUrl("raw__optical.tif")).toContain("?bands=red%2Cgreen%2Cblue&token=s3cret");
    expect(hosted.fileUrl("report.pdf")).toBe(
      "https://eo.example.com/files/report.pdf?token=s3cret",
    );
  });
});

describe("workbench store", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    tauriMocks.isTauri.mockReturnValue(false);
    tauriMocks.invokeShell.mockReset();
    useWorkbenchStore.setState({
      connection: "connecting",
      api: null,
      health: null,
      hasApiKey: false,
      layers: [],
      styles: {},
      weights: {},
      sites: [],
      files: [],
      log: [],
      logSources: [],
      job: null,
      jobs: [],
      compareWith: null,
      flyTo: null,
    });
  });

  it("goes offline when no engine answers anywhere", async () => {
    // Neither a stored URL nor a deployment default, and nothing listening on
    // this machine: the probe must give up instead of waiting forever.
    localStorage.clear();
    const fetchSpy = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchSpy);

    await useWorkbenchStore.getState().connect();

    expect(useWorkbenchStore.getState().connection).toBe("offline");
    expect(useWorkbenchStore.getState().api).toBeNull();
    vi.unstubAllGlobals();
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

  it("announces a 501 endpoint once per connection, not on every refresh", async () => {
    // An older engine build (the published 2.2.3 image) answers 501 for
    // /sites; the operator saw the same line three times per visit.
    useWorkbenchStore.setState({
      log: [],
      api: {
        health: async () => ({}) as EngineHealth,
        layers: async () => [],
        status: async () => ({ categories: [], has_api_key: false, outputs: [] }),
        weights: async () => ({}),
        sites: async () => {
          throw new Error(
            "/sites → HTTP 501 — Survey site tables is part of the raster pipeline, which this engine build does not carry yet.",
          );
        },
        files: async () => [],
      } as unknown as EngineApi,
    });
    const store = useWorkbenchStore.getState();
    await store.refresh();
    await store.refresh();
    await store.refresh();
    const announcements = useWorkbenchStore
      .getState()
      .log.filter((line) => line.includes("/sites unavailable"));
    expect(announcements).toHaveLength(1);
  });

  it("does not ask for sites at all when the engine advertises no sites capability", async () => {
    const sites = vi.fn(async () => []);
    useWorkbenchStore.setState({
      log: [],
      api: {
        health: async () => ({ capabilities: { sites: false } }) as EngineHealth,
        layers: async () => [],
        status: async () => ({ categories: [], has_api_key: false, outputs: [] }),
        weights: async () => ({}),
        sites,
        files: async () => [],
      } as unknown as EngineApi,
    });
    await useWorkbenchStore.getState().refresh();
    expect(sites).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().log.some((line) => line.includes("/sites unavailable"))).toBe(false);
  });

  it("capacitates the log and appends lines in order", () => {
    const store = useWorkbenchStore.getState();
    store.appendLog("first");
    store.appendLog("second");
    expect(useWorkbenchStore.getState().log).toEqual(["first", "second"]);
    // consecutive duplicates collapse into one line with a repeat count
    useWorkbenchStore.getState().appendLog("second");
    useWorkbenchStore.getState().appendLog("second");
    expect(useWorkbenchStore.getState().log).toEqual(["first", "second ×3"]);
  });

  it("keeps a source for every log line, in step through a duplicate collapse", () => {
    const store = useWorkbenchStore.getState();
    store.appendLog("connecting", "engine");
    store.appendLog("print(1)", "script");
    store.appendLog("sheet moved", "ui");
    expect(useWorkbenchStore.getState().logSources).toEqual(["engine", "script", "ui"]);

    // The collapse rewrites the last line, so it has to rewrite its source too.
    store.appendLog("print(2)", "script");
    store.appendLog("print(2)", "script");
    const state = useWorkbenchStore.getState();
    expect(state.log).toEqual(["connecting", "print(1)", "sheet moved", "print(2) ×2"]);
    expect(state.logSources).toEqual(["engine", "script", "ui", "script"]);
  });

  it("reads a log seeded without sources as the workspace's own lines", () => {
    // A state set by hand — an older session, a test — carries no sources. The
    // next append must re-align rather than leave the arrays offset.
    useWorkbenchStore.setState({ log: ["seeded one", "seeded two"], logSources: [] });
    useWorkbenchStore.getState().appendLog("printed", "script");
    const state = useWorkbenchStore.getState();
    expect(state.log).toEqual(["seeded one", "seeded two", "printed"]);
    expect(state.logSources).toEqual(["ui", "ui", "script"]);
  });

  it("flies to a requested site and clears the request", () => {
    const store = useWorkbenchStore.getState();
    store.requestFlyTo(-19.5, 29.8);
    expect(useWorkbenchStore.getState().flyTo).toEqual({ lat: -19.5, lon: 29.8 });
    store.clearFlyTo();
    expect(useWorkbenchStore.getState().flyTo).toBeNull();
  });

  it("reorders layers and round-trips a session export/import", async () => {
    const layerA: LayerInfo = {
      id: "raw__dem.tif", name: "dem.tif", group: "raw", path: "X:/raw/dem.tif",
      crs: "EPSG:32735", bounds_wgs84: [29.7, -19.6, 30.0, -19.4], width: 10, height: 10,
      count: 1, dtype: "float32", nodata: null, suggested_cmap: "terrain", size_bytes: 10, mtime: 1,
    };
    const layerB: LayerInfo = { ...layerA, id: "raw__optical.tif", name: "optical.tif" };
    const setTarget = vi.fn().mockResolvedValue({});
    useWorkbenchStore.setState({
      layers: [layerA, layerB],
      layerOrder: [layerA.id, layerB.id],
      health: {
        aoi: {
          lat: -19.5, lon: 29.85, half_deg: 0.12, bbox_wgs84: [29.73, -19.62, 29.97, -19.38],
          slug: "19.50S_29.85E", utm_zone: 35, epsg: 32735, cell_m: 30, polygon: null,
        },
        client: "Farm 12",
      } as unknown as EngineHealth,
      api: {
        health: async () => ({
          aoi: {
            lat: -19.5, lon: 29.85, half_deg: 0.12, bbox_wgs84: [29.73, -19.62, 29.97, -19.38],
            slug: "19.50S_29.85E", utm_zone: 35, epsg: 32735, cell_m: 30, polygon: null,
          },
          client: "Farm 12", dirs: { raw: "", external: "", out: "" },
        }),
        layers: async () => [layerA, layerB],
        status: async () => ({ categories: [], has_api_key: true, outputs: [] }),
        weights: async () => ({}),
        sites: async () => [],
        files: async () => [],
        sources: async () => { throw new Error("no registry"); },
        setTarget,
        clearCache: async () => ({ target: "raw", files_removed: 0, bytes_freed: 0 }),
      } as unknown as EngineApi,
    });
    const store = useWorkbenchStore.getState();
    store.reorderLayer(layerB.id, "up");
    expect(useWorkbenchStore.getState().layerOrder[0]).toBe(layerB.id);

    store.setRunSources({ dem: "dem_srtm" });
    store.addVector({ id: "v9", name: "parcels.geojson", data: { type: "FeatureCollection", features: [] }, featureCount: 0 });
    // A session only carries an AOI once one was actually set.
    useWorkbenchStore.setState({ aoiDefined: true });
    const exported = store.exportSession();
    expect(exported.version).toBe(1);
    expect(exported.aoi?.lat).toBe(-19.5);
    expect(exported.vectors).toHaveLength(1);

    useWorkbenchStore.setState({ vectors: [], runSources: {} });
    await useWorkbenchStore.getState().importSession(exported);
    expect(useWorkbenchStore.getState().vectors).toHaveLength(1);
    expect(useWorkbenchStore.getState().runSources.dem).toBe("dem_srtm");
    expect(setTarget).toHaveBeenCalled();

    await expect(useWorkbenchStore.getState().importSession({ nope: true })).rejects.toThrow(/not a Sandbox session/);

    await useWorkbenchStore.getState().resetSandbox();
    expect(useWorkbenchStore.getState().vectors).toHaveLength(0);
    expect(useWorkbenchStore.getState().aoiPolygon).toBeNull();
  });

  it("imports a poisoned 0, 0 session without moving the AOI there", async () => {
    // Sessions saved while the handoff bug was live hold exactly this AOI.
    const setTarget = vi.fn().mockResolvedValue({});
    useWorkbenchStore.setState({
      log: [],
      aoiDefined: false,
      api: { setTarget } as unknown as EngineApi,
    });
    await useWorkbenchStore.getState().importSession({
      version: 1,
      aoi: { lat: 0, lon: 0, half_deg: 0.02 },
      sources: { dem: "dem_srtm" },
      styles: {},
    });
    expect(setTarget).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().aoiDefined).toBe(false);
    // The rest of the session still lands.
    expect(useWorkbenchStore.getState().runSources.dem).toBe("dem_srtm");
    const lines = useWorkbenchStore.getState().log;
    expect(lines[lines.length - 1]).toContain("session imported without its AOI");
  });

  it("never exports a 0, 0 health AOI as the session place", () => {
    useWorkbenchStore.setState({
      aoiDefined: false,
      health: {
        aoi: { lat: 0, lon: 0, half_deg: 0.02 },
        client: "",
      } as unknown as EngineHealth,
    });
    const exported = useWorkbenchStore.getState().exportSession();
    // No AOI was ever set: the session carries none, instead of inventing one.
    expect(exported.aoi).toBeUndefined();
    expect(exported.aoiDefined).toBe(false);
  });

  it("carries the drawn polygon, vectors and run options", () => {
    const store = useWorkbenchStore.getState();
    store.setAoiPolygon([[29.7, -19.6], [30.0, -19.4], [29.9, -19.3]]);
    expect(useWorkbenchStore.getState().aoiPolygon).toHaveLength(3);
    store.addVector({ id: "v1", name: "parcels.geojson", data: {}, featureCount: 2 });
    expect(useWorkbenchStore.getState().vectors).toHaveLength(1);
    store.removeVector("v1");
    expect(useWorkbenchStore.getState().vectors).toHaveLength(0);
    store.setRunSources({ dem: "dem_srtm" });
    expect(useWorkbenchStore.getState().runSources.dem).toBe("dem_srtm");
  });

  it("loads the job history through loadJobs, newest first", async () => {
    const jobNew = makeJob("job-2", "done");
    const jobOld = makeJob("job-1", "done");
    const listJobs = vi.fn(async () => [jobNew, jobOld]);
    useWorkbenchStore.setState({ api: { listJobs } as unknown as EngineApi });
    await useWorkbenchStore.getState().loadJobs();
    expect(listJobs).toHaveBeenCalledTimes(1);
    expect(useWorkbenchStore.getState().jobs).toEqual([jobNew, jobOld]);
  });

  it("keeps the jobs it already has when /jobs fails", async () => {
    const existing = makeJob("job-1", "done");
    useWorkbenchStore.setState({
      jobs: [existing],
      log: [],
      api: {
        listJobs: async () => {
          throw new Error("/jobs → HTTP 501");
        },
      } as unknown as EngineApi,
    });
    await useWorkbenchStore.getState().loadJobs();
    expect(useWorkbenchStore.getState().jobs).toEqual([existing]);
  });

  it("reorderLayer moves a layer in layerOrder, the one order the tree and map share", () => {
    const layerA: LayerInfo = {
      id: "raw__a.tif", name: "a.tif", group: "raw", path: "X:/raw/a.tif",
      crs: "EPSG:32735", bounds_wgs84: [29.7, -19.6, 30.0, -19.4], width: 10, height: 10,
      count: 1, dtype: "float32", nodata: null, suggested_cmap: "terrain", size_bytes: 10, mtime: 1,
    };
    const layerB: LayerInfo = { ...layerA, id: "raw__b.tif", name: "b.tif" };
    const layerC: LayerInfo = { ...layerA, id: "raw__c.tif", name: "c.tif" };
    useWorkbenchStore.setState({ layers: [layerA, layerB, layerC], layerOrder: [] });
    const order = () => useWorkbenchStore.getState().layerOrder;
    // The engine's inventory is not a stacking order: a move must leave it as
    // the engine answered, or the tree is back to listing something the canvas
    // does not draw by.
    const inventory = () => useWorkbenchStore.getState().layers.map((l) => l.id);

    // Nothing stacked yet: the move starts from the inventory order, which is
    // the order the tree falls back to before anything is moved.
    useWorkbenchStore.getState().reorderLayer("raw__b.tif", "up");
    expect(order()).toEqual(["raw__b.tif", "raw__a.tif", "raw__c.tif"]);
    expect(inventory()).toEqual(["raw__a.tif", "raw__b.tif", "raw__c.tif"]);
    // Already first: a no-op, not a wrap-around.
    useWorkbenchStore.getState().reorderLayer("raw__b.tif", "up");
    expect(order()).toEqual(["raw__b.tif", "raw__a.tif", "raw__c.tif"]);
    useWorkbenchStore.getState().reorderLayer("raw__b.tif", "down");
    expect(order()).toEqual(["raw__a.tif", "raw__b.tif", "raw__c.tif"]);
    // Already last: a no-op too.
    useWorkbenchStore.getState().reorderLayer("raw__c.tif", "down");
    expect(order()).toEqual(["raw__a.tif", "raw__b.tif", "raw__c.tif"]);
    // Unknown id: untouched.
    useWorkbenchStore.getState().reorderLayer("missing.tif", "up");
    expect(order()).toEqual(["raw__a.tif", "raw__b.tif", "raw__c.tif"]);
    expect(inventory()).toEqual(["raw__a.tif", "raw__b.tif", "raw__c.tif"]);
  });

  it("keeps the operator's stacking order across a refresh", async () => {
    const layerA: LayerInfo = {
      id: "raw__a.tif", name: "a.tif", group: "raw", path: "X:/raw/a.tif",
      crs: "EPSG:32735", bounds_wgs84: [29.7, -19.6, 30.0, -19.4], width: 10, height: 10,
      count: 1, dtype: "float32", nodata: null, suggested_cmap: "terrain", size_bytes: 10, mtime: 1,
    };
    const layerB: LayerInfo = { ...layerA, id: "raw__b.tif", name: "b.tif" };
    const layerC: LayerInfo = { ...layerA, id: "raw__c.tif", name: "c.tif" };
    useWorkbenchStore.setState({
      layers: [layerA, layerB, layerC],
      layerOrder: [layerA.id, layerB.id, layerC.id],
      api: {
        health: async () => ({ dirs: { raw: "", external: "", out: "" } }),
        // The engine answers /layers in its own order every time: this test
        // exists because that answer used to be the tree's order too.
        layers: async () => [layerC, layerB, layerA],
        status: async () => ({ categories: [], has_api_key: true, outputs: [] }),
        weights: async () => ({}),
        sites: async () => [],
        files: async () => [],
        sources: async () => { throw new Error("no registry"); },
      } as unknown as EngineApi,
    });
    // Two presses of the tree's up button put C on top of the stack.
    useWorkbenchStore.getState().reorderLayer(layerC.id, "up");
    useWorkbenchStore.getState().reorderLayer(layerC.id, "up");
    expect(useWorkbenchStore.getState().layerOrder).toEqual([layerC.id, layerA.id, layerB.id]);

    await useWorkbenchStore.getState().refresh();

    // The inventory is rebuilt from the engine's answer, as it must be; the
    // stack the operator set survives it. This is the reason the order lives
    // outside `layers` instead of beside it.
    expect(useWorkbenchStore.getState().layers.map((l) => l.id)).toEqual([
      layerC.id, layerB.id, layerA.id,
    ]);
    expect(useWorkbenchStore.getState().layerOrder).toEqual([layerC.id, layerA.id, layerB.id]);
  });

  it("setCompareWith records and clears the comparison layer", () => {
    useWorkbenchStore.getState().setCompareWith("raw__dem.tif");
    expect(useWorkbenchStore.getState().compareWith).toBe("raw__dem.tif");
    useWorkbenchStore.getState().setCompareWith(null);
    expect(useWorkbenchStore.getState().compareWith).toBeNull();
  });

  it("appends a finished job to the history, deduped by id, and re-reads /jobs", async () => {
    const submitted = makeJob("job-1", "running");
    const finished: JobInfo = { ...submitted, status: "done", finished: 2 };
    let onDone: ((error: string | null) => void) | null = null;
    const listJobs = vi.fn(async () => [finished]);
    useWorkbenchStore.setState({
      log: [],
      api: {
        health: async () => ({}) as EngineHealth,
        layers: async () => [],
        status: async () => ({ categories: [], has_api_key: false, outputs: [] }),
        weights: async () => ({}),
        sites: async () => [],
        files: async () => [],
        listJobs,
        subscribeJob: (
          _id: string,
          handlers: { onDone: (error: string | null) => void },
        ) => {
          onDone = handlers.onDone;
          return () => {};
        },
      } as unknown as EngineApi,
    });
    await useWorkbenchStore.getState().startJob(async () => submitted, "NDVI");
    expect(useWorkbenchStore.getState().job?.id).toBe("job-1");
    expect(onDone).not.toBeNull();
    onDone!(null);
    // The finished job lands at the front of the history...
    expect(useWorkbenchStore.getState().jobs[0]).toMatchObject({
      id: "job-1",
      status: "done",
    });
    // ...and a repeated done does not duplicate it.
    onDone!(null);
    expect(
      useWorkbenchStore.getState().jobs.filter((j) => j.id === "job-1"),
    ).toHaveLength(1);
    // The engine's own history is re-read best-effort afterwards.
    expect(listJobs).toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(useWorkbenchStore.getState().jobs).toEqual([finished]);
  });

  it("loads the job history right after connecting", async () => {
    localStorage.clear();
    tauriMocks.isTauri.mockReturnValue(true);
    tauriMocks.invokeShell.mockResolvedValue({
      docker: true, running: true, port: 8123, token: "tok", image: "engine:test", error: null,
    });
    const history = [makeJob("job-2", "done"), makeJob("job-1", "error")];
    const fetched: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: unknown) => {
      const url = String(input);
      fetched.push(url);
      if (url.endsWith("/jobs")) return jsonResponse(200, history);
      if (url.includes("/health")) return jsonResponse(200, {});
      if (url.includes("/layers")) return jsonResponse(200, []);
      if (url.includes("/status"))
        return jsonResponse(200, { categories: [], has_api_key: false, outputs: [] });
      if (url.includes("/weights")) return jsonResponse(200, {});
      if (url.includes("/sites")) return jsonResponse(200, []);
      if (url.includes("/files")) return jsonResponse(200, []);
      if (url.includes("/sources")) return jsonResponse(200, null);
      return jsonResponse(200, {});
    }));
    await useWorkbenchStore.getState().connect();
    expect(useWorkbenchStore.getState().connection).toBe("ready");
    expect(fetched.some((url) => url.endsWith("/jobs"))).toBe(true);
    expect(useWorkbenchStore.getState().jobs).toEqual(history);
    vi.unstubAllGlobals();
    tauriMocks.isTauri.mockReturnValue(false);
    tauriMocks.invokeShell.mockReset();
  });
});

describe("hosted engine + tile options", () => {
  it("builds hosted tile URLs with band and explicit stretch", () => {
    const api = new EngineApi(undefined, { baseUrl: "https://eo.example.com/", token: "secret" });
    const url = api.tileUrl("raw__optical.tif", "viridis", "2,98", { band: "nir", vmin: 0, vmax: 9000 });
    expect(url).toContain("https://eo.example.com/tiles/raw__optical.tif/");
    expect(url).toContain("band=nir");
    expect(url).toContain("vmin=0");
    expect(url).toContain("vmax=9000");
    expect(api.rgbTileUrl("raw__optical.tif")).toContain("/tiles-rgb/raw__optical.tif/");
  });
});

describe("vector parsing", () => {
  const polygonGeoJson = JSON.stringify({
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { name: "Farm 12" },
      geometry: { type: "Polygon", coordinates: [[[29.7, -19.6], [30.0, -19.6], [30.0, -19.4], [29.7, -19.4], [29.7, -19.6]]] },
    }],
  });

  it("parses GeoJSON features and extracts the AOI ring", () => {
    const vector = parseGeoJson(polygonGeoJson, "farm.geojson");
    expect(vector.featureCount).toBe(1);
    const ring = polygonRingFromGeoJson(polygonGeoJson);
    expect(ring).toHaveLength(5);
    const fitted = ringAoi(ring!);
    expect(fitted.lon).toBeCloseTo(29.85, 5);
    expect(fitted.lat).toBeCloseTo(-19.5, 5);
  });

  it("parses KML placemarks into GeoJSON features", () => {
    const kml = `<?xml version="1.0"?><kml><Document>
      <Placemark><name>Borehole 1</name><Point><coordinates>29.85,-19.5,0</coordinates></Point></Placemark>
      <Placemark><name>Farm</name><Polygon><outerBoundaryIs><LinearRing>
      <coordinates>29.7,-19.6,0 30,-19.6,0 30,-19.4,0 29.7,-19.4,0 29.7,-19.6,0</coordinates>
      </LinearRing></outerBoundaryIs></Polygon></Placemark>
    </Document></kml>`;
    const vector = parseKml(kml, "field.kml");
    expect(vector.featureCount).toBe(2);
  });
});
