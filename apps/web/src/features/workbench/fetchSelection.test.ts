import { describe, expect, it } from "vitest";
import { fetchBands, fetchRequest, isFetchLayer, opticalSourceOf } from "./fetchSelection";
import { DEFAULT_FETCH_SELECTION, OPTICAL_FIELDS, type FetchSelection } from "./types";

const selection = (patch: Partial<FetchSelection> = {}): FetchSelection => ({
  ...DEFAULT_FETCH_SELECTION,
  ...patch,
});

const context = {
  sources: {},
  composite: { year: 2023, window: "annual" },
  opticalSource: "s2_l2a",
};

describe("isFetchLayer", () => {
  it("knows the three layers the engine fetches and nothing else", () => {
    expect(isFetchLayer("optical")).toBe(true);
    expect(isFetchLayer("dem")).toBe(true);
    expect(isFetchLayer("landcover")).toBe(true);
    // A method's prepared evidence is not something a fetch can bring in.
    expect(isFetchLayer("rainfall")).toBe(false);
    expect(isFetchLayer("composite")).toBe(false);
  });
});

describe("fetchBands", () => {
  it("keeps the mask only where a mask exists", () => {
    expect(fetchBands(selection(), "s2_l2a")).toEqual([...OPTICAL_FIELDS]);
    expect(fetchBands(selection(), "gm_s2_annual")).not.toContain("mask");
    expect(fetchBands(selection(), "gm_s2_annual")).toHaveLength(OPTICAL_FIELDS.length - 1);
  });
});

describe("fetchRequest", () => {
  it("asks for imagery alone by default, with the season it is chosen in", () => {
    const request = fetchRequest(selection(), context);
    expect(request.mode).toBe("missing");
    expect(request.composite).toEqual({ year: 2023, window: "annual" });
    expect(request.bands).toEqual([...OPTICAL_FIELDS]);
    // No ceiling and no date means "the clearest overpass in the season".
    expect(request.maxCloud).toBeUndefined();
    expect(request.date).toBeUndefined();
    expect(request.sources).toBeUndefined();
  });

  it("carries a ceiling and a named overpass when the operator set them", () => {
    const request = fetchRequest(selection({ maxCloud: 20, date: "2023-10-28" }), context);
    expect(request.maxCloud).toBe(20);
    expect(request.date).toBe("2023-10-28");
  });

  it("leaves scene options off a request that is not fetching imagery", () => {
    const request = fetchRequest(
      selection({ layers: ["dem"], maxCloud: 10, date: "2023-10-28" }),
      context,
    );
    expect(request.maxCloud).toBeUndefined();
    expect(request.date).toBeUndefined();
    expect(request.bands).toBeUndefined();
  });

  it("drops the mask from a request aimed at a composite", () => {
    const request = fetchRequest(selection(), { ...context, opticalSource: "gm_s2_annual" });
    expect(request.bands).not.toContain("mask");
  });

  it("sends the sources it was given, and none when there are none", () => {
    const chosen = fetchRequest(selection(), { ...context, sources: { optical: "gm_s2_annual" } });
    expect(chosen.sources).toEqual({ optical: "gm_s2_annual" });
    expect(fetchRequest(selection(), { ...context, sources: {} }).sources).toBeUndefined();
  });
});

describe("opticalSourceOf", () => {
  it("prefers the operator's choice, then the catalogue default", () => {
    expect(opticalSourceOf({ optical: "gm_s2_annual" }, null)).toBe("gm_s2_annual");
    expect(
      opticalSourceOf({}, { data_sources: { optical: { default: "s2_l2a" } } }),
    ).toBe("s2_l2a");
    expect(opticalSourceOf({}, null)).toBe("s2_l2a");
  });
});
