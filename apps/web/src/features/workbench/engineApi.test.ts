/**
 * Failed engine requests have to say what the engine objected to.
 *
 * FastAPI answers a rejected body with `{"detail": [{loc, msg, ...}]}`; the
 * client used to interpolate that list straight into the message, and the
 * sandbox showed "… → HTTP 422 — [object Object]".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setEngineWorkspace } from "@/lib/activeWorkspace";

const { invokeShell, isTauri } = vi.hoisted(() => ({
  invokeShell: vi.fn(),
  isTauri: vi.fn(),
}));

vi.mock("@/lib/desktop/tauri", () => ({
  invokeShell,
  isTauri,
  // connectEngine subscribes to pull-progress events; a no-op listener is
  // all the tests need.
  loadEvent: vi.fn(async () => ({ listen: vi.fn(async () => vi.fn()) })),
}));
import { EngineApi, connectEngine, describeEngineError } from "./engineApi";

const target = { lat: -19.5, lon: 29.85, half_deg: 0, client: "" };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("describeEngineError", () => {
  it("keeps a plain string detail", () => {
    expect(
      describeEngineError("a polygon AOI needs at least 3 distinct corners"),
    ).toBe("a polygon AOI needs at least 3 distinct corners");
  });

  it("turns validation details into field: reason pairs", () => {
    expect(
      describeEngineError([
        {
          type: "greater_than_equal",
          loc: ["body", "half_deg"],
          msg: "Input should be greater than or equal to 0.02",
        },
      ]),
    ).toBe("half_deg: should be greater than or equal to 0.02");
  });

  it("joins several rejected fields", () => {
    const detail = [
      { loc: ["body", "lat"], msg: "Input should be a valid number" },
      { loc: ["body", "polygon", 0, 1], msg: "Input should be a valid number" },
    ];
    expect(describeEngineError(detail)).toBe(
      "lat: should be a valid number; polygon.0.1: should be a valid number",
    );
  });

  it("says nothing for a body with no detail", () => {
    expect(describeEngineError(undefined)).toBe("");
    expect(describeEngineError({ loc: ["body"] })).toBe("");
  });
});

describe("EngineApi failures", () => {
  const api = new EngineApi(undefined, { baseUrl: "http://engine.test" });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports the field the engine rejected, not an object", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(422, {
          detail: [
            {
              type: "greater_than_equal",
              loc: ["body", "half_deg"],
              msg: "Input should be greater than or equal to 0.02",
              input: 0,
            },
          ],
        }),
      ),
    );

    const error = await api
      .setTarget(target)
      .catch((failure: Error) => failure);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "/target → HTTP 422 — half_deg: should be greater than or equal to 0.02",
    );
    expect((error as Error).message).not.toContain("[object Object]");
  });

  it("falls back to the status text when the body is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html>bad gateway</html>", {
            status: 502,
            statusText: "Bad Gateway",
          }),
      ),
    );

    const error = await api
      .setTarget(target)
      .catch((failure: Error) => failure);
    expect((error as Error).message).toBe("/target → HTTP 502 — Bad Gateway");
  });
});

describe("which workspace a request is about", () => {
  afterEach(() => {
    setEngineWorkspace(null);
    vi.unstubAllGlobals();
  });

  function sentHeaders(): Headers {
    const stub = vi.mocked(fetch);
    const [, init] = stub.mock.calls[0] as [string, RequestInit];
    return new Headers(init.headers);
  }

  it("names the workspace the app is showing", async () => {
    setEngineWorkspace("11111111-1111-4111-8111-111111111111");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { ok: true })),
    );
    const api = new EngineApi(undefined, {
      baseUrl: "http://engine.test",
      token: "t",
    });

    await api.status();

    expect(sentHeaders().get("X-Workspace-Id")).toBe(
      "11111111-1111-4111-8111-111111111111",
    );
  });

  it("stays quiet when no workspace is known", async () => {
    setEngineWorkspace(null);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { ok: true })),
    );
    const api = new EngineApi(undefined, {
      baseUrl: "http://engine.test",
      token: "t",
    });

    await api.status();

    expect(sentHeaders().get("X-Workspace-Id")).toBeNull();
  });
});

describe("the engine the desktop hands the page", () => {
  afterEach(() => {
    invokeShell.mockReset();
    isTauri.mockReset();
    vi.unstubAllGlobals();
  });

  it("asks the shell to start the container and connects where it answers", async () => {
    isTauri.mockReturnValue(true);
    invokeShell.mockResolvedValue({
      docker: true,
      running: true,
      port: 49613,
      token: "a".repeat(48),
      image: "ghcr.io/consolemangena/sitesurveyor-engine:2.2.2",
      error: null,
    });
    const log: string[] = [];

    await expect(connectEngine((line) => log.push(line))).resolves.toEqual({
      port: 49613,
      token: "a".repeat(48),
    });
    expect(invokeShell).toHaveBeenCalledWith("engine_start");
    expect(log[0]).toContain("49613");
  });

  it("repeats the shell's sentence when the container would not start", async () => {
    isTauri.mockReturnValue(true);
    invokeShell.mockResolvedValue({
      docker: false,
      running: false,
      port: null,
      token: null,
      image: "ghcr.io/consolemangena/sitesurveyor-engine:2.2.2",
      error:
        "docker is not installed. The Sandbox runs the Earth Observation engine in a local container.",
    });

    await expect(connectEngine(() => {})).rejects.toThrow(
      /docker is not installed/,
    );
  });

  it("says the remaining truth when the shell answers nothing", async () => {
    isTauri.mockReturnValue(true);
    invokeShell.mockResolvedValue(null);

    await expect(connectEngine(() => {})).rejects.toThrow(
      /desktop shell did not answer/,
    );
  });

  it("has no engine at all in a browser", async () => {
    isTauri.mockReturnValue(false);

    await expect(connectEngine(() => {})).resolves.toBeNull();
    expect(invokeShell).not.toHaveBeenCalled();
  });
});

describe("workspace in the URLs something else fetches", () => {
  afterEach(() => {
    setEngineWorkspace(null);
  });

  const api = () =>
    new EngineApi(undefined, { baseUrl: "http://engine.test", token: "t o k" });

  it("carries the workspace and the token exactly once encoded", () => {
    setEngineWorkspace("team-a");
    const tile = api().tileUrl("dem", "viridis", "aoi");
    expect(tile).toContain("workspace=team-a");
    // "t o k" must survive as t%20o%20k, not t%2520o%2520k (double-encoded).
    expect(tile).toContain("token=t%20o%20k");
    expect(tile).not.toContain("%2520");
    expect(api().fileUrl("stats.csv")).toContain("workspace=team-a");
    expect(api().workspaceDownloadUrl("out/map.png")).toContain("workspace=team-a");
  });

  it("omits the workspace for the default workspace", () => {
    setEngineWorkspace("default");
    expect(api().tileUrl("dem", "viridis", "aoi")).not.toContain("workspace=");
    setEngineWorkspace(null);
    expect(api().workspaceDownloadUrl("out/map.png")).not.toContain("workspace=");
  });
});

describe("index, clip and job-history endpoints", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const api = () =>
    new EngineApi(undefined, { baseUrl: "http://engine.test", token: "t" });

  function lastRequest(): { url: string; init: RequestInit } {
    const stub = vi.mocked(fetch);
    const [url, init] = stub.mock.calls[stub.mock.calls.length - 1] as [
      string,
      RequestInit,
    ];
    return { url, init };
  }

  it("posts an index job to /indices with the requested output name", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { id: "job-1" })),
    );
    const job = await api().indices("ndvi", "out/ndvi.tif");
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/indices");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      index: "ndvi",
      out: "out/ndvi.tif",
      // The scene mask is applied unless the caller says otherwise: an index
      // through a cloud is a number about the cloud.
      mask: true,
    });
    expect(job).toEqual({ id: "job-1" });
  });

  it("sends a null out when the index job names no output", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { id: "job-2" })),
    );
    await api().indices("ndwi");
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/indices");
    expect(JSON.parse(init.body as string)).toEqual({
      index: "ndwi",
      out: null,
      mask: true,
    });
  });

  it("accepts ndbi as an index too", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { id: "job-3" })),
    );
    await api().indices("ndbi", "out/ndbi.tif");
    const { init } = lastRequest();
    expect(JSON.parse(init.body as string)).toEqual({
      index: "ndbi",
      out: "out/ndbi.tif",
      mask: true,
    });
  });

  it("posts a clip job to /layers/clip", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { id: "job-4" })),
    );
    const job = await api().clipLayer("raw__dem.tif", "out/dem_aoi.tif");
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/layers/clip");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      id: "raw__dem.tif",
      out: "out/dem_aoi.tif",
    });
    expect(job).toEqual({ id: "job-4" });
  });

  it("sends a null out when the clip job names no output", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { id: "job-5" })),
    );
    await api().clipLayer("raw__dem.tif");
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/layers/clip");
    expect(JSON.parse(init.body as string)).toEqual({
      id: "raw__dem.tif",
      out: null,
    });
  });

  it("lists the job history from GET /jobs", async () => {
    const history = [{ id: "job-2" }, { id: "job-1" }];
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, history)));
    const jobs = await api().listJobs();
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/jobs");
    expect(init.method ?? "GET").toBe("GET");
    expect(jobs).toEqual(history);
  });
});

describe("layerStats query params", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, { id: "l" })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const api = () =>
    new EngineApi(undefined, { baseUrl: "http://engine.test", token: "t" });

  function lastUrl(): string {
    const stub = vi.mocked(fetch);
    return stub.mock.calls[stub.mock.calls.length - 1][0] as string;
  }

  it("sends cmap, band and aoi=true together", async () => {
    await api().layerStats("out__ndvi.tif", { cmap: "rdylgn", band: "1", aoi: true });
    expect(lastUrl()).toBe(
      "http://engine.test/layers/out__ndvi.tif/stats?cmap=rdylgn&band=1&aoi=true",
    );
  });

  it("carries aoi=true only when aoi is true", async () => {
    await api().layerStats("l", { aoi: true });
    expect(lastUrl()).toBe("http://engine.test/layers/l/stats?aoi=true");
    await api().layerStats("l", { aoi: false });
    expect(lastUrl()).toBe("http://engine.test/layers/l/stats");
    await api().layerStats("l");
    expect(lastUrl()).toBe("http://engine.test/layers/l/stats");
  });

  it("keeps the plain band query for the old stats() call", async () => {
    await api().layerStats("l", { band: "red" });
    expect(lastUrl()).toBe("http://engine.test/layers/l/stats?band=red");
    await api().stats("l", "red");
    expect(lastUrl()).toBe("http://engine.test/layers/l/stats?band=red");
    await api().stats("l");
    expect(lastUrl()).toBe("http://engine.test/layers/l/stats");
  });

  it("encodes unsafe characters in the layer id", async () => {
    await api().layerStats("out__zone 1.tif");
    expect(lastUrl()).toContain("/layers/out__zone%201.tif/stats");
  });
});

describe("the prepare tools", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setEngineWorkspace(null);
  });

  const api = () =>
    new EngineApi(undefined, { baseUrl: "http://engine.test", token: "t o k" });

  function lastRequest(): { url: string; init: RequestInit } {
    const stub = vi.mocked(fetch);
    const [url, init] = stub.mock.calls[stub.mock.calls.length - 1] as [
      string,
      RequestInit,
    ];
    return { url, init };
  }

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { id: "job-9", status: "queued" })),
    );
  });

  it("posts an align body to /align unchanged", async () => {
    const job = await api().align({
      id: "data/raw/optical_red.tif",
      like: "data/raw/dem.tif",
      knob: "bilinear",
      to: "external",
    });
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/align");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      id: "data/raw/optical_red.tif",
      like: "data/raw/dem.tif",
      knob: "bilinear",
      to: "external",
    });
    expect(job).toEqual({ id: "job-9", status: "queued" });
  });

  it("leaves an unnamed grid out of the align body rather than sending null", async () => {
    await api().align({ id: "dem", knob: "nearest", to: "external" });
    const { init } = lastRequest();
    expect(JSON.parse(init.body as string)).toEqual({
      id: "dem",
      knob: "nearest",
      to: "external",
    });
  });

  it("posts a mosaic body to /mosaic", async () => {
    await api().mosaic({
      inputs: ["data/raw/dem_north.tif", "data/raw/dem_south.tif"],
      out: "mosaic",
      to: "external",
    });
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/mosaic");
    expect(JSON.parse(init.body as string)).toEqual({
      inputs: ["data/raw/dem_north.tif", "data/raw/dem_south.tif"],
      out: "mosaic",
      to: "external",
    });
  });

  it("posts a derive body to /derive", async () => {
    await api().derive({
      product: "hillshade",
      to: "external",
      azimuth: 315,
      altitude: 45,
    });
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/derive");
    expect(JSON.parse(init.body as string)).toEqual({
      product: "hillshade",
      to: "external",
      azimuth: 315,
      altitude: 45,
    });
  });

  it("posts an empty report body when nothing is named", async () => {
    await api().report();
    const { url, init } = lastRequest();
    expect(url).toBe("http://engine.test/report");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({});
  });

  it("builds the workspace archive URL with the credential in the query", () => {
    setEngineWorkspace("team-a");
    const url = api().archiveUrl("");
    expect(url).toContain("http://engine.test/ws/archive?path=");
    expect(url).toContain("workspace=team-a");
    // "t o k" survives as t%20o%20k, not t%2520o%2520k (double-encoded).
    expect(url).toContain("token=t%20o%20k");
    expect(url).not.toContain("%2520");
  });

  it("archives one folder when a path is named", () => {
    setEngineWorkspace(null);
    expect(api().archiveUrl("data/raw")).toContain("path=data%2Fraw");
  });
});
