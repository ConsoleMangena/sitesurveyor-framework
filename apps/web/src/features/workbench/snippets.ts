/**
 * Paste-ready Rust templates for the workspace's Cargo scripts
 * (`scripts/src/bin/…`, compiled with the seeded project's crates:
 * tiff, serde, serde_json). The editor's "Snippets" menu inserts the
 * chosen one at the caret. Pure data plus a lookup helper, so the list is
 * testable without rendering the editor.
 *
 * Scripts run with the workspace as their working directory, so paths are
 * workspace-relative: raw fetches live under `data/raw`, results under
 * `outputs`, and the Sandbox publishes the current AOI as `aoi.geojson`.
 *
 * Templates that use the seeded crates (tiff, serde_json) are flagged
 * `cargoOnly` and only compile as Cargo bins; the editor refuses to paste
 * them into a bare-rustc single file.
 */

import { scriptKind } from "./scriptEditorModel";

export interface Snippet {
  name: string;
  description: string;
  code: string;
  /**
   * True when the template uses the seeded Cargo crates (tiff, serde_json),
   * so it only compiles as a Cargo bin under `scripts/src/bin/`. Single files
   * in `scripts/` compile with bare rustc — std only — and would fail with
   * "unresolved crate" the moment the snippet is pasted there.
   */
  cargoOnly?: boolean;
}

export const SNIPPETS: Snippet[] = [
  {
    name: "DEM stats",
    description:
      "Read every .tif under data/raw, product folders included, and write per-raster min/max/mean to outputs/dem_stats.csv. Cargo bin only (tiff crate).",
    cargoOnly: true,
    code: `// DEM stats — walk data/raw, decode each .tif with the tiff crate, and
// write per-raster min/max/mean to outputs/dem_stats.csv. Cargo bin: tiff
// is a seeded dependency in scripts/Cargo.toml. Runs with the workspace
// as cwd, so data/raw and outputs are relative paths.
use std::fs::{self, File};
use std::io::{BufReader, Write};

use tiff::decoder::{Decoder, DecodingResult};

fn samples_of(path: &str) -> Result<Vec<f64>, String> {
    let file = File::open(path).map_err(|e| format!("cannot open {path}: {e}"))?;
    let mut decoder = Decoder::new(BufReader::new(file))
        .map_err(|e| format!("{path} is not a readable TIFF: {e}"))?;
    let (width, height) = decoder.dimensions().map_err(|e| format!("{path}: {e}"))?;
    let image = decoder.read_image().map_err(|e| format!("cannot decode {path}: {e}"))?;
    let samples = match image {
        DecodingResult::U8(v) => v.into_iter().map(f64::from).collect(),
        DecodingResult::U16(v) => v.into_iter().map(f64::from).collect(),
        DecodingResult::U32(v) => v.into_iter().map(f64::from).collect(),
        DecodingResult::U64(v) => v.into_iter().map(|x| x as f64).collect(),
        DecodingResult::I8(v) => v.into_iter().map(f64::from).collect(),
        DecodingResult::I16(v) => v.into_iter().map(f64::from).collect(),
        DecodingResult::I32(v) => v.into_iter().map(f64::from).collect(),
        DecodingResult::I64(v) => v.into_iter().map(|x| x as f64).collect(),
        DecodingResult::F32(v) => v.into_iter().map(f64::from).collect(),
        DecodingResult::F64(v) => v,
    };
    println!("{path}: {width}x{height}, {} samples", samples.len());
    Ok(samples)
}

fn main() -> Result<(), String> {
    fs::create_dir_all("outputs").map_err(|e| e.to_string())?;
    // A fetch files its bands by product and acquisition
    // (data/raw/sentinel-2/2023-06-05/optical_red.tif, data/raw/dem/dem.tif),
    // so the walk descends into those folders rather than reading one level.
    fn walk(dir: &std::path::Path, found: &mut Vec<String>) {
        let Ok(read) = fs::read_dir(dir) else { return };
        for item in read.filter_map(Result::ok) {
            let path = item.path();
            if path.is_dir() {
                walk(&path, found);
            } else if path.extension().and_then(|e| e.to_str()) == Some("tif") {
                found.push(path.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/"));
            }
        }
    }
    let mut entries: Vec<String> = Vec::new();
    walk(std::path::Path::new("data/raw"), &mut entries);
    entries.sort();
    if entries.is_empty() {
        return Err("no .tif under data/raw — fetch rasters first".to_string());
    }

    let mut csv = String::from("file,width_px,height_px,min,max,mean,count\\n");
    for name in &entries {
        let samples = samples_of(name)?;
        let count = samples.len();
        let (mut min, mut max, mut sum) = (f64::INFINITY, f64::NEG_INFINITY, 0.0);
        for &s in &samples {
            if s.is_finite() {
                min = min.min(s);
                max = max.max(s);
                sum += s;
            }
        }
        let mean = if count > 0 { sum / count as f64 } else { f64::NAN };
        csv.push_str(&format!("{name},{min},{max},{mean},{count}\\n"));
        println!("{name}: min {min:.3} max {max:.3} mean {mean:.3}");
    }

    let out = "outputs/dem_stats.csv";
    let mut file = File::create(out).map_err(|e| e.to_string())?;
    file.write_all(csv.as_bytes()).map_err(|e| e.to_string())?;
    println!("wrote {out}");
    Ok(())
}
`,
  },
  {
    name: "NDVI from bands",
    description:
      "Compute NDVI = (NIR - Red) / (NIR + Red) from data/raw/optical_nir.tif + optical_red.tif (the exact files the engine's /indices button needs — fetch the optical composite first) and write outputs/ndvi_check.csv. Cargo bin only (tiff crate).",
    cargoOnly: true,
    code: `// NDVI from bands — (NIR - Red) / (NIR + Red) per pixel, written as a CSV
// check raster summary to outputs/ndvi_check.csv. Cargo bin (tiff crate).
//
// NOTE: the engine's /indices button already computes NDVI server-side
// into outputs/ — and it 400s unless it can find optical_nir.tif and
// optical_red.tif (data/raw, or the scene folder a fetch writes), so fetch
// the optical imagery first. This script is the from-scratch check against
// those same raw bands.
//
// Reads the last optical_nir.tif + optical_red.tif found under data/raw or
// outputs (the engine's canonical names, newest acquisition wins), falling
// back to any *_nir.tif / *_red.tif. Identical dimensions expected; first
// band each.
use std::fs::{self, File};
use std::io::{BufReader, Write};

use tiff::decoder::{Decoder, DecodingResult};

fn band_f32(path: &str) -> Result<Vec<f32>, String> {
    let file = File::open(path).map_err(|e| format!("cannot open {path}: {e}"))?;
    let mut decoder = Decoder::new(BufReader::new(file)).map_err(|e| format!("{path}: {e}"))?;
    let (w, h) = decoder.dimensions().map_err(|e| format!("{path}: {e}"))?;
    let image = decoder.read_image().map_err(|e| format!("decode {path}: {e}"))?;
    let values: Vec<f32> = match image {
        DecodingResult::F32(v) => v,
        DecodingResult::F64(v) => v.into_iter().map(|x| x as f32).collect(),
        DecodingResult::U8(v) => v.into_iter().map(f32::from).collect(),
        DecodingResult::U16(v) => v.into_iter().map(f32::from).collect(),
        other => return Err(format!("{path}: unsupported sample type {other:?}")),
    };
    if values.len() != (w as usize) * (h as usize) {
        return Err(format!("{path}: {} samples for {w}x{h}", values.len()));
    }
    Ok(values)
}

fn main() -> Result<(), String> {
    // The engine's /indices expects an optical_<band>.tif it can find in
    // data/raw or in the product folder a fetch writes
    // (data/raw/sentinel-2/2023-06-05/), so the search descends and the last
    // match — the newest scene — wins. Anything *<pattern>*.tif is a fallback.
    fn walk(dir: &std::path::Path, found: &mut Vec<String>) {
        let Ok(read) = fs::read_dir(dir) else { return };
        for item in read.filter_map(Result::ok) {
            let path = item.path();
            if path.is_dir() {
                walk(&path, found);
            } else if path.extension().and_then(|e| e.to_str()) == Some("tif") {
                found.push(path.to_string_lossy().replace(std::path::MAIN_SEPARATOR, "/"));
            }
        }
    }
    let mut paths: Vec<String> = Vec::new();
    for dir in ["data/raw", "outputs"] {
        walk(std::path::Path::new(dir), &mut paths);
    }
    let basename = |path: &String| path.rsplit('/').next().unwrap_or(path).to_string();
    let find_band = |canonical: &str, pattern: &str| -> Option<String> {
        if let Some(exact) = paths
            .iter()
            .filter(|path| basename(path) == canonical)
            .max()
        {
            return Some(exact.clone());
        }
        paths
            .iter()
            .filter(|path| {
                let name = basename(path);
                name.contains(pattern) && !(pattern == "red" && name.contains("nir"))
            })
            .max()
            .cloned()
    };
    let nir_path = find_band("optical_nir.tif", "nir")
        .ok_or("no optical_nir.tif (or *_nir.tif) in data/raw or outputs — fetch the optical composite first")?;
    let red_path = find_band("optical_red.tif", "red")
        .ok_or("no optical_red.tif (or *_red.tif) in data/raw or outputs — fetch the optical composite first")?;

    let nir = band_f32(&nir_path)?;
    let red = band_f32(&red_path)?;
    if nir.len() != red.len() {
        return Err(format!("band sizes differ: {nir_path} vs {red_path}"));
    }

    fs::create_dir_all("outputs").map_err(|e| e.to_string())?;
    let mut csv = String::from("pixel,nir,red,ndvi\\n");
    let mut sum = 0.0f64;
    let mut valid = 0usize;
    for (i, (&n, &r)) in nir.iter().zip(&red).enumerate() {
        let denom = n + r;
        let ndvi = if denom.abs() > f32::EPSILON { (n - r) / denom } else { f32::NAN };
        if ndvi.is_finite() {
            sum += f64::from(ndvi);
            valid += 1;
        }
        if i < 1000 {
            csv.push_str(&format!("{i},{n:.4},{r:.4},{ndvi:.4}\\n"));
        }
    }
    let out = "outputs/ndvi_check.csv";
    File::create(out).and_then(|mut f| f.write_all(csv.as_bytes())).map_err(|e| e.to_string())?;
    println!("ndvi over {} px ({} valid, mean {:.4}) -> {out}", nir.len(), valid, if valid > 0 { sum / valid as f64 } else { f64::NAN });
    Ok(())
}
`,
  },
  {
    name: "AOI reader",
    description:
      "Read aoi.geojson (the AOI the Sandbox publishes in the workspace root) and parse the ring with serde_json — a seeded Cargo dependency. Cargo bin only.",
    cargoOnly: true,
    code: `// AOI reader — the Sandbox writes the current area of interest to
// aoi.geojson in the workspace root (a GeoJSON Polygon, [lon, lat] ring).
// Scripts run with the workspace as cwd, so the file is at the root.
// Cargo bin: serde_json is a seeded dependency in scripts/Cargo.toml.
use std::fs;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let text = fs::read_to_string("aoi.geojson")
        .expect("no aoi.geojson — draw or set an AOI in the Sandbox first");
    let geo: serde_json::Value = serde_json::from_str(&text)?;

    let ring = geo
        .pointer("/coordinates/0")
        .and_then(|c| c.as_array())
        .ok_or("aoi.geojson is not a Polygon with a ring")?;
    println!("AOI ring: {} positions", ring.len());
    let mut min_lon = f64::INFINITY;
    let mut min_lat = f64::INFINITY;
    let mut max_lon = f64::NEG_INFINITY;
    let mut max_lat = f64::NEG_INFINITY;
    for position in ring {
        let lon = position[0].as_f64().ok_or("lon is not a number")?;
        let lat = position[1].as_f64().ok_or("lat is not a number")?;
        min_lon = min_lon.min(lon);
        max_lon = max_lon.max(lon);
        min_lat = min_lat.min(lat);
        max_lat = max_lat.max(lat);
        println!("  [{lon:.6}, {lat:.6}]");
    }
    println!("bbox: [{min_lon:.6}, {min_lat:.6}, {max_lon:.6}, {max_lat:.6}]");
    Ok(())
}
`,
  },
  {
    name: "Workspace listing",
    description:
      "List the workspace's data/raw inputs (product folders walked) and outputs results (std-only).",
    code: `// Workspace listing — what raw inputs and outputs the workspace holds.
// Scripts run with the workspace as cwd. std-only, so a bare rustc
// single-file script compiles this too. A fetch files its bands under
// data/raw/<product>/<acquisition>/, so the walk descends into folders.
use std::fs;
use std::path::Path;

fn list(path: &Path, depth: usize) {
    let pad = "  ".repeat(depth);
    match fs::read_dir(path) {
        Ok(entries) => {
            let mut items: Vec<(bool, String)> = entries
                .filter_map(Result::ok)
                .map(|e| (e.path().is_dir(), e.file_name().to_string_lossy().into_owned()))
                .collect();
            items.sort();
            if items.is_empty() {
                println!("{pad}(empty)");
            }
            for (is_dir, name) in items {
                if is_dir {
                    println!("{pad}{name}/");
                    list(&path.join(&name), depth + 1);
                } else {
                    println!("{pad}{name}");
                }
            }
        }
        Err(_) => println!("{pad}(missing — nothing fetched yet)"),
    }
}

fn main() {
    for dir in ["data/raw", "data/external", "outputs", "scripts/src/bin"] {
        println!("{dir}/");
        list(Path::new(dir), 1);
    }
}
`,
  },
];

/** Find a snippet by its menu name; undefined when no such snippet exists. */
export function snippetByName(name: string): Snippet | undefined {
  return SNIPPETS.find((snippet) => snippet.name === name);
}

/**
 * Whether a snippet may be pasted into the script at `scriptPath`: a
 * crate-dependent template only compiles as a Cargo bin, never as a bare
 * rustc single file.
 */
export function canUseSnippet(snippet: Snippet, scriptPath: string): boolean {
  return !snippet.cargoOnly || scriptKind(scriptPath) === "cargo";
}
