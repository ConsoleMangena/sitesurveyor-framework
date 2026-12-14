/**
 * Failed engine requests have to say what the engine objected to.
 *
 * FastAPI answers a rejected body with `{"detail": [{loc, msg, ...}]}`; the
 * client used to interpolate that list straight into the message, and the
 * sandbox showed "… → HTTP 422 — [object Object]".
 */

import { afterEach, describe, expect, it, vi } from "vitest";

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
