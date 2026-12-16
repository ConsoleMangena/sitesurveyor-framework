import type { FetchOptions, FetchSelection, FetchLayer } from "./types";
import { FETCH_LAYERS } from "./types";

/** Whether a plan input is a layer a fetch can name. */
export function isFetchLayer(key: string): key is FetchLayer {
  return (FETCH_LAYERS as readonly string[]).includes(key);
}

/**
 * The fields a scene request may keep.
 *
 * A composite has no mask — it is cloud-free by construction — so a selection
 * that still carries `mask` from the scene form must not travel with it, or the
 * engine refuses the request. Everything else is passed through as ticked.
 */
export function fetchBands(selection: FetchSelection, opticalSource: string): string[] {
  if (opticalSource !== "s2_l2a") return selection.bands.filter((band) => band !== "mask");
  return selection.bands;
}

/**
 * One request body for `/fetch`, built from what the operator ticked.
 *
 * The point of the function is what it leaves out: a date or a cloud ceiling
 * only means something for imagery, so they ride only when imagery is being
 * fetched, and the layer list is exactly the selection.
 */
export function fetchRequest(
  selection: FetchSelection,
  context: {
    sources: Record<string, string>;
    composite: { year: number; window: string };
    opticalSource: string;
  },
): FetchOptions {
  const wantsOptical = selection.layers.includes("optical");
  const bands = fetchBands(selection, context.opticalSource);
  return {
    mode: "missing",
    ...(Object.keys(context.sources).length ? { sources: context.sources } : {}),
    composite: context.composite,
    ...(wantsOptical && selection.date ? { date: selection.date } : {}),
    ...(wantsOptical && selection.maxCloud !== null
      ? { maxCloud: selection.maxCloud }
      : {}),
    ...(wantsOptical && bands.length ? { bands } : {}),
  };
}

/** The optical source in force, from the registry and the operator's choice. */
export function opticalSourceOf(
  sources: Record<string, string>,
  registry: { data_sources?: Record<string, { default?: string }> } | null | undefined,
): string {
  return sources.optical ?? registry?.data_sources?.optical?.default ?? "s2_l2a";
}
