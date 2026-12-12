/**
 * Failed engine requests have to say what the engine objected to.
 *
 * FastAPI answers a rejected body with `{"detail": [{loc, msg, ...}]}`; the
 * client used to interpolate that list straight into the message, and the
 * sandbox showed "… → HTTP 422 — [object Object]".
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { EngineApi, describeEngineError } from "./engineApi";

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
