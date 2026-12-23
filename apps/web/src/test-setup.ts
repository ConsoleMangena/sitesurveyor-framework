import { expect, vi } from "vitest";
import { configure } from "@testing-library/react";
import * as jestDomMatchers from "@testing-library/jest-dom/matchers";
import { webcrypto } from "node:crypto";
import { CompressionStream, DecompressionStream } from "node:stream/web";

// jsdom does not expose the compression streams; browsers have them natively.
// The shapefile reader and its tests use them for deflate zip entries.
if (typeof globalThis.CompressionStream === "undefined") {
  globalThis.CompressionStream = CompressionStream as unknown as typeof globalThis.CompressionStream;
  globalThis.DecompressionStream = DecompressionStream as unknown as typeof globalThis.DecompressionStream;
}

// The matchers are registered by hand rather than through
// "@testing-library/jest-dom/vitest": that entry point imports "vitest" as a
// bare specifier, which only resolves when jest-dom and vitest sit in the
// same node_modules tree. npm hoists them apart whenever another workspace
// pins a different vitest, and the whole suite then fails to load.
expect.extend(jestDomMatchers);

/**
 * Two seconds for every `waitFor` / `findBy*`, instead of the one-second
 * default.
 *
 * One second is sized for a single test file on an idle machine. This suite
 * runs 159 files against a capped worker pool, and a page's first render —
 * a cold module graph plus React's first commit — can overrun it while the
 * rest of the pool is busy. The failure then reads "unable to find an
 * element", blaming the assertion for the machine.
 *
 * It stays at two rather than four because these budgets are paid in
 * sequence: a long interaction chain can spend one per step, and against the
 * 20s `testTimeout` a four-second default turns a clear assertion failure
 * into a bare "test timed out".
 */
configure({ asyncUtilTimeout: 2000 });


// The auth plat column shows a large decorative SVG animation. Tests exercise
// the forms, not the artwork, and parsing the full SVG in jsdom on every auth
// render slows the suite into waitFor timeouts. Stand in with nothing.
vi.mock("@/components/auth/BlocksAnimation", () => ({
  default: () => null,
}));

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// Polyfill ResizeObserver for jsdom (required by Radix ScrollArea)
globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;

// jsdom implements no IntersectionObserver, and the plat's loop gate observes
// one on mount. Never reporting an entry leaves the plate treated as visible,
// which is the state a mounted component is under in a test.
class IntersectionObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

globalThis.IntersectionObserver =
  IntersectionObserverMock as unknown as typeof IntersectionObserver;

// jsdom exposes no SubtleCrypto; file hashing and anchor manifests need it.
if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto as unknown as Crypto,
    configurable: true,
  });
}

// jsdom implements no scrollIntoView, and cmdk (the survey-type picker's
// Command list) scrolls the highlighted item into view on selection.
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// jsdom exposes no matchMedia, and media-gated effects (the plat's hover row
// aim, Radix's responsive parts) call it on mount. Report "no fine pointer" so
// hover-only behaviour stays inert under test. Guarded because suites that opt
// into `@vitest-environment node` run this setup without a DOM.
if (typeof window !== "undefined" && !window.matchMedia) {
  window.matchMedia = ((media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
