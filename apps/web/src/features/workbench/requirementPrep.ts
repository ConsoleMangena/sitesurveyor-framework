/**
 * The method requirements this app can go and satisfy, and how.
 *
 * A `needs.requires` entry is evidence the engine cannot derive: the method's
 * limitations say it has to be prepared in `data/external` by the operator. One
 * shipped key names a product the engine *can* make — an NDVI (`/indices`) — and
 * it lands in a folder a method never reads, so the preparation is two steps:
 * run the product, then put a copy where the plan looks. Everything else
 * (lineament density, rainfall, an AOI) has to be supplied from outside, and
 * this returns null so the card can say so plainly rather than offer a button
 * that cannot help.
 */

/** Where a method's prepared evidence is read from. */
export const EXTERNAL_DIR = "data/external";

/** One requirement the app can prepare, as the card offers it. */
export interface RequirementPreparation {
  /** What the button offers to do. */
  action: string;
  /** The workspace file the product lands at, before it is copied across. */
  product: string;
  /** The folder a method reads prepared evidence from. */
  into: string;
  /** The product to compute. */
  kind: "ndvi";
}

/** The words of a requirement key: `rainfall` is `rainfall`, `NDVI` is `ndvi`. */
export function keyWords(key: string): string[] {
  return key
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== "");
}

/**
 * How to prepare one requirement, or null when the engine cannot produce it.
 *
 * The match is on the key's words, so a catalogue that spells the same evidence
 * `ndvi` or `NDVI_2023` still gets the button.
 */
export function preparationFor(key: string): RequirementPreparation | null {
  const parts = keyWords(key);
  if (parts.includes("ndvi")) {
    return {
      action: "Build NDVI",
      // `POST /indices` writes into `outputs/`, which is exactly the folder the
      // requirement's own label warns a method never reads.
      product: "outputs/ndvi.tif",
      into: EXTERNAL_DIR,
      kind: "ndvi",
    };
  }
  // Rainfall used to be here: the engine no longer fetches CHIRPS, because a
  // remote-sensing engine fetches imagery and leaves climatology to the
  // operator's own source. The requirement still stands, so the row says what
  // to prepare instead of offering a button that would now do nothing.
  return null;
}
