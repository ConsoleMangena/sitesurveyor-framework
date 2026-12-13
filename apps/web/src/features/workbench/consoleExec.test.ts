/**
 * The console's exec contract: the AOI on the map travels with the code.
 *
 * The engine binds `aoi` in the snippet from the `site` field, so what the
 * client sends here decides which area the analyst's code processes. These
 * tests pin the payload — present when there is an AOI, absent when the engine
 * has not reported one (older engines reject an unknown shape, and the console
 * must keep running against the defaults).
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { EngineApi } from "./engineApi";

const SITE = {
  lat: -19.5,
  lon: 29.85,
  half_deg: 0.12,
  client: "Acme",
  polygon: [
    [29.75, -19.6],
    [29.95, -19.6],
    [29.95, -19.4],
    [29.75, -19.4],
    [29.75, -19.6],
  ] as Array<[number, number]>,
};

function stubFetch() {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => ({ job_id: "job1", kind: "exec", status: "queued" }),
  } as unknown as Response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function bodyOf(fetchMock: ReturnType<typeof stubFetch>) {
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("EngineApi.exec", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the drawn AOI with the code", async () => {
    const fetchMock = stubFetch();
    await new EngineApi(8123).exec("print(aoi.bounds)", 120, false, SITE);

    const body = bodyOf(fetchMock);
    expect(body.code).toBe("print(aoi.bounds)");
    expect(body.timeout_seconds).toBe(120);
    expect(body.stateful).toBe(false);
    expect(body.site).toEqual(SITE);
  });

  it("leaves the site out when the engine has reported none", async () => {
    const fetchMock = stubFetch();
    await new EngineApi(8123).exec("print('plain')");

    const body = bodyOf(fetchMock);
    expect(body).not.toHaveProperty("site");
  });
});
