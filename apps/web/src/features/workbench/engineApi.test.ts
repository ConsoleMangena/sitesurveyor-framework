/**
 * Failed engine requests have to say what the engine objected to.
 *
 * FastAPI answers a rejected body with `{"detail": [{loc, msg, ...}]}`; the
 * client used to interpolate that list straight into the message, and the
 * sandbox showed "… → HTTP 422 — [object Object]".
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { setEngineWorkspace } from "@/lib/activeWorkspace";
import { EngineApi, connectEngine, describeEngineError, isLoopbackHost } from "./engineApi";

const target = { lat: -19.5, lon: 29.85, half_deg: 0, client: "", address: "" };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("describeEngineError", () => {
  it("keeps a plain string detail", () => {
    expect(describeEngineError("a polygon AOI needs at least 3 distinct corners")).toBe(
      "a polygon AOI needs at least 3 distinct corners",
    );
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

    const error = await api.setTarget(target).catch((failure: Error) => failure);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "/target → HTTP 422 — half_deg: should be greater than or equal to 0.02",
    );
    expect((error as Error).message).not.toContain("[object Object]");
  });

  it("falls back to the status text when the body is not JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" })),
    );

    const error = await api.setTarget(target).catch((failure: Error) => failure);
    expect((error as Error).message).toBe("/target → HTTP 502 — Bad Gateway");
  });
});

describe("the engine a web deployment points at", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  it("connects to the build's default when this browser has no stored URL", async () => {
    vi.stubEnv("VITE_ENGINE_URL", "https://eo.example.com/");
    localStorage.clear();

    // A trailing slash never reaches the engine: every path is joined onto it.
    await expect(connectEngine(() => {})).resolves.toEqual({
      baseUrl: "https://eo.example.com",
      token: undefined,
    });
  });

  it("prefers the URL the operator typed over the build's default", async () => {
    vi.stubEnv("VITE_ENGINE_URL", "https://eo.example.com");
    localStorage.setItem("wb:engine-url", "https://their-own-engine.example.com");

    await expect(connectEngine(() => {})).resolves.toEqual({
      baseUrl: "https://their-own-engine.example.com",
      token: undefined,
    });
  });

  it("drops a token an earlier build left in the browser", async () => {
    // A browser signs in; it must not keep the operator's shared secret, and it
    // must not keep sending one an older build stored there.
    vi.stubEnv("VITE_ENGINE_URL", "https://eo.example.com");
    localStorage.setItem("wb:engine-token", "operator-secret");

    await expect(connectEngine(() => {})).resolves.toEqual({
      baseUrl: "https://eo.example.com",
      token: undefined,
    });
    expect(localStorage.getItem("wb:engine-token")).toBeNull();
  });

  it("sends the session token, not a typed secret, as the bearer", async () => {
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        seen.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Promise.resolve(jsonResponse(200, { status: "ok" }));
      }),
    );

    const api = new EngineApi(undefined, {
      baseUrl: "https://eo.example.com",
      tokenSource: () => Promise.resolve("session-token"),
    });
    await api.health();

    expect(seen[0]?.authorization).toBe("Bearer session-token");
    vi.unstubAllGlobals();
  });

  it("lets an explicit token win over the session", async () => {
    // The desktop operator typed theirs on purpose.
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        seen.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Promise.resolve(jsonResponse(200, { status: "ok" }));
      }),
    );

    const api = new EngineApi(undefined, {
      baseUrl: "https://eo.example.com",
      token: "typed-secret",
      tokenSource: () => Promise.resolve("session-token"),
    });
    await api.health();

    expect(seen[0]?.authorization).toBe("Bearer typed-secret");
    vi.unstubAllGlobals();
  });

  it("reuses the last credential for URLs an <img> fetches", async () => {
    // Tiles cannot set a header, so the query string has to carry the token --
    // and it is only known after the first request resolved one.
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse(200, { status: "ok" }))));
    const api = new EngineApi(undefined, {
      baseUrl: "https://eo.example.com",
      tokenSource: () => Promise.resolve("session-token"),
    });
    await api.health();

    expect(api.tileUrl("raw__dem.tif", "gray", "clip")).toContain("token=session-token");
    vi.unstubAllGlobals();
  });

  it("reports no engine when the build ships no default and nothing is stored", async () => {
    vi.stubEnv("VITE_ENGINE_URL", "");
    localStorage.clear();
    // Nothing listening on this machine either.
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(connectEngine(() => {})).resolves.toBeNull();
    vi.unstubAllGlobals();
  });

  it("finds the engine running on this machine instead of asking for its URL", async () => {
    vi.stubEnv("VITE_ENGINE_URL", "");
    localStorage.clear();

    const health = (url: string) =>
      url.startsWith("http://127.0.0.1:8771")
        ? Promise.resolve(new Response(JSON.stringify({ status: "ok" }), { status: 200 }))
        : Promise.reject(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", vi.fn((url: string) => health(url)));
    const log: string[] = [];

    await expect(connectEngine((line) => log.push(line))).resolves.toEqual({
      baseUrl: "http://127.0.0.1:8771",
    });
    expect(
      log.some((line) => line.includes("a local engine answered at http://127.0.0.1:8771")),
    ).toBe(true);
    vi.unstubAllGlobals();
  });

  it("keeps the documented port order when several local engines answer", async () => {
    vi.stubEnv("VITE_ENGINE_URL", "");
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("{}", { status: 200 }))));

    await expect(connectEngine(() => {})).resolves.toEqual({ baseUrl: "http://127.0.0.1:8642" });
    vi.unstubAllGlobals();
  });

  it("only probes this machine, never a deployed hostname", () => {
    // A deployed page must never ask a visitor's browser to reach its own
    // 127.0.0.1: there the engine lives on the server and is configured.
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("sitesurveyor.tech")).toBe(false);
    expect(isLoopbackHost("eo-engine.example.com")).toBe(false);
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
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, { ok: true })));
    const api = new EngineApi(undefined, { baseUrl: "http://engine.test", token: "t" });

    await api.status();

    expect(sentHeaders().get("X-Workspace-Id")).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("stays quiet when no workspace is known", async () => {
    setEngineWorkspace(null);
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, { ok: true })));
    const api = new EngineApi(undefined, { baseUrl: "http://engine.test", token: "t" });

    await api.status();

    expect(sentHeaders().get("X-Workspace-Id")).toBeNull();
  });
});

describe("which backend the Sandbox talks to", () => {
  const CLOUD = "https://engine.test";

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("prefers the deployment when the mode asks for the cloud", async () => {
    vi.stubEnv("VITE_ENGINE_URL", "");
    localStorage.setItem("wb:engine-url", CLOUD);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));

    await expect(connectEngine(() => {}, { mode: "cloud" })).resolves.toEqual({ baseUrl: CLOUD });
  });

  it("never leaves this machine when the local mode is chosen", async () => {
    // A cloud engine is configured, and the choice says not to use it.
    vi.stubEnv("VITE_ENGINE_URL", "");
    localStorage.setItem("wb:engine-url", CLOUD);
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("{}", { status: 200 }))));

    await expect(connectEngine(() => {}, { mode: "local" })).resolves.toEqual({
      baseUrl: "http://127.0.0.1:8642",
    });
  });

  it("falls back to the sidecar when there is no network", async () => {
    vi.stubEnv("VITE_ENGINE_URL", "");
    localStorage.setItem("wb:engine-url", CLOUD);
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("{}", { status: 200 }))));
    const onLine = Object.getOwnPropertyDescriptor(Navigator.prototype, "onLine");
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    try {
      await expect(connectEngine(() => {}, { mode: "auto" })).resolves.toEqual({
        baseUrl: "http://127.0.0.1:8642",
      });
    } finally {
      if (onLine) Object.defineProperty(Navigator.prototype, "onLine", onLine);
    }
  });
});
