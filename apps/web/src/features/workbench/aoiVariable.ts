/**
 * The AOI as a workspace variable, the way Earth Engine scripts use `aoi`:
 * when the operator draws or sets an area in the Sandbox, the page writes it
 * to `aoi.geojson` in the workspace root, and a script reads that file
 * instead of hardcoding coordinates. The editor's "Insert AOI" button pastes
 * a snippet that does exactly this read.
 */

import { aoiGeoJson, boxRing, closeRing, type AoiBox } from "./aoiGeoJson";

type Position = [number, number];

/** Where the Sandbox publishes the current AOI for scripts to read. */
export const AOI_FILE = "aoi.geojson";

/** The workspace file's contents: the AOI geometry as a GeoJSON Polygon. */
export function aoiVariableText(ring: Position[] | null, box: AoiBox): string {
  return aoiGeoJson(ring, box);
}

function fmt(value: number): string {
  return String(Number.isFinite(value) ? Number(value.toFixed(6)) : 0);
}

/**
 * The console line that makes the variable visible when the AOI changes:
 * which file was written, how many points the polygon has, and its bbox.
 */
export function aoiLogLine(ring: Position[] | null, box: AoiBox): string {
  const positions = ring && ring.length >= 3 ? closeRing(ring) : boxRing(box);
  const lons = positions.map(([lon]) => lon);
  const lats = positions.map(([, lat]) => lat);
  const bbox = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)].map(fmt);
  return `aoi set: ${AOI_FILE} — ${positions.length}-point polygon, bbox [${bbox.join(", ")}]`;
}

/**
 * Paste-ready Rust: read the AOI file the Sandbox writes. Kept std-only so a
 * bare `rustc` script compiles it too — scripts run with the workspace as
 * their working directory, so the file is simply at the root. Cargo bins
 * under scripts/src/bin/ can go further and parse the ring with serde_json,
 * already a seeded dependency in scripts/Cargo.toml.
 */
export const AOI_SNIPPET_RUST = `// AOI variable — the Sandbox writes the current area of interest to
// aoi.geojson in the workspace root (a GeoJSON Polygon, [lon, lat] ring);
// read it instead of hardcoding coordinates. Scripts run with the
// workspace as cwd. std-only, so bare rustc compiles this too — Cargo bins
// can parse the ring with serde_json (already in scripts/Cargo.toml).
fn main() {
    let text = std::fs::read_to_string("aoi.geojson")
        .expect("no aoi.geojson — draw or set an AOI in the Sandbox first");
    println!("{text}");
    // Cargo bin: let geo: serde_json::Value = serde_json::from_str(&text)?;
}
`;
