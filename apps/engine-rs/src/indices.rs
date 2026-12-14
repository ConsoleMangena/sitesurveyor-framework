//! Spectral indices over the fetched optical composite (`POST /indices`).
//!
//! The fetch job stores each Sentinel-2 band as `data/raw/optical_<band>.tif`
//! (`blue`, `green`, `red`, `nir`, `swir_1`, `swir_2`). An index is the same
//! per-pixel ratio for every pixel of the AOI window: NDVI = (nir − red) /
//! (nir + red), NDWI = (green − nir) / (green + nir), NDBI = (swir − nir) /
//! (swir + nir). A zero denominator is NaN — the NoData the GeoTIFF writer
//! tags — never ±inf, so a dark pixel cannot stretch the colour ramp.
//!
//! NDBI falls back to (nir − blue) / (nir + blue) when no SWIR band was
//! fetched, which keeps a built-up vs. vegetation/water contrast on
//! composites that lack SWIR; the job log says which pair was used. The
//! output reuses the red band's georeferencing (the first band's when red
//! was not fetched) and is written with the engine's own single-band
//! float32 writer, so `outputs/` — and the layer scan's "output" group —
//! picks it up like any other product.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Deserialize;

use crate::geo::AoiInfo;
use crate::jobs::{self, SharedJob};
use crate::raster;
use crate::state::{AppState, WorkspaceState};
use crate::workspace;

/// The indices `POST /indices` accepts, in the order error messages list them.
pub const INDICES: [&str; 3] = ["ndvi", "ndwi", "ndbi"];

/// The `POST /indices` body: `{"index": "ndvi", "out"?: "ndvi_2024.tif"}`.
#[derive(Debug, Deserialize, Clone)]
pub struct IndicesPayload {
    pub index: String,
    #[serde(default)]
    pub out: Option<String>,
}

/// The canonical index name for a request, or the 400 message listing the
/// choices.
pub fn canonical_index(name: &str) -> Result<&'static str, String> {
    let wanted = name.trim().to_ascii_lowercase();
    INDICES
        .iter()
        .copied()
        .find(|index| *index == wanted)
        .ok_or_else(|| {
            format!(
                "'{name}' is not a supported index; choose from {}",
                INDICES.join(", ")
            )
        })
}

/// The `data/raw` file a band key lives in.
pub fn band_file(band: &str) -> String {
    format!("optical_{band}.tif")
}

/// The two band files an index needs, as (a, b) for (a − b)/(a + b), or the
/// message naming what is missing. NDVI needs nir+red, NDWI green+nir, NDBI
/// swir+nir with the nir+blue fallback documented above.
pub fn resolve_band_files(index: &str, raw_dir: &Path) -> Result<(PathBuf, PathBuf), String> {
    let (a, b) = match index {
        "ndvi" => ("nir", "red"),
        "ndwi" => ("green", "nir"),
        "ndbi" => {
            if raw_dir.join(band_file("swir_1")).is_file() {
                ("swir_1", "nir")
            } else {
                ("nir", "blue")
            }
        }
        other => return Err(canonical_index(other).expect_err("already rejected")),
    };
    let missing: Vec<String> = [a, b]
        .iter()
        .filter(|band| !raw_dir.join(band_file(band)).is_file())
        .map(|band| band_file(band))
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "missing {} in data/raw — fetch the optical composite first",
            missing.join(", ")
        ));
    }
    Ok((raw_dir.join(band_file(a)), raw_dir.join(band_file(b))))
}

/// One index pixel, (a − b) / (a + b) in float32. A zero denominator and
/// non-finite inputs are NaN, never ±inf.
pub fn index_value(a: f64, b: f64) -> f32 {
    if !a.is_finite() || !b.is_finite() {
        return f32::NAN;
    }
    let denominator = a + b;
    if denominator == 0.0 {
        f32::NAN
    } else {
        ((a - b) / denominator) as f32
    }
}

/// The file name an index output lands at: `out` when given, else the index
/// name — always a plain `<name>.tif` inside `outputs/`.
pub fn output_file_name(index: &str, out: Option<&str>) -> Result<String, String> {
    let name = out
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(index);
    if name.contains('/') || name.contains('\\') || name.contains("..") || name.starts_with('.') {
        return Err(format!("'{name}' is not a plain output file name"));
    }
    let lowered = name.to_ascii_lowercase();
    if lowered.ends_with(".tif") || lowered.ends_with(".tiff") {
        Ok(name.to_string())
    } else {
        Ok(format!("{name}.tif"))
    }
}

/// What the job computed and wrote, for the closing log line.
struct IndexSummary {
    out_rel: String,
    width: u32,
    height: u32,
    valid: u64,
    min: f64,
    max: f64,
    mean: f64,
}

/// `POST /indices` as a job: validate, spawn, and the spawned task runs this.
pub async fn run_indices_job(
    state: Arc<AppState>,
    ws: Arc<WorkspaceState>,
    job: SharedJob,
    payload: IndicesPayload,
) {
    let index = match canonical_index(&payload.index) {
        Ok(index) => index,
        Err(message) => {
            jobs::finish(&job, Err(message));
            return;
        }
    };
    let out_name = match output_file_name(index, payload.out.as_deref()) {
        Ok(name) => name,
        Err(message) => {
            jobs::finish(&job, Err(message));
            return;
        }
    };
    let raw_dir = ws.raw_dir();
    let (path_a, path_b) = match resolve_band_files(index, &raw_dir) {
        Ok(paths) => paths,
        Err(message) => {
            jobs::log(&job, format!("!! {message}"));
            jobs::finish(&job, Err(message));
            return;
        }
    };
    let aoi = ws.aoi_info(state.config.cell_m);
    match compute_and_write(&ws.root, &aoi, &job, index, &out_name, &path_a, &path_b) {
        Ok(summary) => {
            jobs::log(
                &job,
                format!(
                    "{index}: {} valid pixels, min {:.4}, max {:.4}, mean {:.4} -> {} ({}x{})",
                    summary.valid,
                    summary.min,
                    summary.max,
                    summary.mean,
                    summary.out_rel,
                    summary.width,
                    summary.height
                ),
            );
            jobs::finish(&job, Ok(()));
        }
        Err(message) => {
            jobs::log(&job, format!("!! {message}"));
            jobs::finish(&job, Err(message));
        }
    }
}

/// Decode the two bands, compute the index over the AOI window, write
/// `outputs/<out_name>` with the red band's georeferencing, and report the
/// result. Kept separate from the async plumbing so a test can drive it.
fn compute_and_write(
    root: &Path,
    aoi: &AoiInfo,
    job: &SharedJob,
    index: &str,
    out_name: &str,
    path_a: &Path,
    path_b: &Path,
) -> Result<IndexSummary, String> {
    let label_a = workspace::relative(root, path_a);
    let label_b = workspace::relative(root, path_b);
    jobs::log(
        job,
        format!("{index} = (a - b)/(a + b) from {label_a} and {label_b}"),
    );

    // Window first, decode second: the optical composite tiles are far larger
    // than the full-decode cap, so only the AOI window is ever kept in memory.
    let raw_dir = root.join("data").join("raw");
    let georef = match raster::read_georef(&raw_dir.join(band_file("red"))) {
        Some(g) => {
            jobs::log(job, "georeferencing reused from optical_red.tif");
            Some(g)
        }
        None => {
            jobs::log(
                job,
                format!("no red band georeferencing; probing {label_a}"),
            );
            raster::read_georef(path_a)
        }
    };
    let dims = {
        let file =
            std::fs::File::open(path_a).map_err(|e| format!("cannot open {label_a}: {e}"))?;
        let mut decoder = tiff::decoder::Decoder::new(std::io::BufReader::new(file))
            .map_err(|e| format!("{label_a} is not a readable TIFF: {e}"))?;
        decoder
            .dimensions()
            .map_err(|e| format!("{label_a} has no raster dimensions: {e}"))?
    };
    let (full_width, full_height) = dims;
    let window = match &georef {
        Some(g) => raster::aoi_pixel_window(g, full_width, full_height, aoi.bbox_wgs84),
        None => {
            jobs::log(
                job,
                "!! input has no georeferencing; computing over the full raster",
            );
            (0, 0, full_width, full_height)
        }
    };
    let (col0, row0, col1, row1) = window;
    jobs::log(
        job,
        format!(
            "AOI bbox [{:.5}, {:.5}, {:.5}, {:.5}] -> pixel window cols {col0}..{col1}, rows {row0}..{row1} of {full_width}x{full_height}",
            aoi.bbox_wgs84[0], aoi.bbox_wgs84[1], aoi.bbox_wgs84[2], aoi.bbox_wgs84[3]
        ),
    );

    let raster_a = raster::decode_window(path_a, window).map_err(|e| format!("band a: {e}"))?;
    let raster_b = raster::decode_window(path_b, window).map_err(|e| format!("band b: {e}"))?;
    if raster_a.bands.len() != 1 || raster_b.bands.len() != 1 {
        return Err("index bands must be single-band rasters".to_string());
    }
    if raster_a.width != raster_b.width || raster_a.height != raster_b.height {
        return Err(format!(
            "band rasters differ in size ({}x{} vs {}x{}); they must share one grid",
            raster_a.width, raster_a.height, raster_b.width, raster_b.height
        ));
    }
    let (width, height) = (raster_a.width, raster_a.height);
    let georef = raster_a.georef.clone();

    let band_a = &raster_a.bands[0];
    let band_b = &raster_b.bands[0];
    let mut values = vec![f32::NAN; width as usize * height as usize];
    for pixel in 0..width as usize * height as usize {
        let a = band_a[pixel];
        let b = band_b[pixel];
        values[pixel] = if raster_a.is_nodata(a) || raster_b.is_nodata(b) {
            f32::NAN
        } else {
            index_value(a, b)
        };
    }

    let finite: Vec<f64> = values
        .iter()
        .filter(|value| value.is_finite())
        .map(|value| f64::from(*value))
        .collect();
    if finite.is_empty() {
        return Err("no valid pixels inside the AOI window".to_string());
    }
    let valid = finite.len() as u64;
    let min = finite.iter().copied().fold(f64::INFINITY, f64::min);
    let max = finite.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let mean = finite.iter().sum::<f64>() / finite.len() as f64;

    let out_dir = root.join("outputs");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("cannot create outputs: {e}"))?;
    let out_path = out_dir.join(out_name);
    raster::write_geotiff_f32(&out_path, width, height, &values, georef.as_ref())
        .map_err(|e| format!("cannot write {out_name}: {e}"))?;
    let out_rel = format!("outputs/{out_name}");
    // The layer scan groups everything under outputs/ as "output"; say so.
    let found = crate::api::layers::scan(root, aoi.bbox_wgs84, aoi.epsg);
    match found.iter().find(|layer| layer.id == out_rel) {
        Some(layer) => jobs::log(
            job,
            format!(
                "written to {out_rel} ({}x{}, group \"{}\", {}) — registered as a layer",
                layer.width, layer.height, layer.group, layer.crs
            ),
        ),
        None => jobs::log(job, format!("written to {out_rel}")),
    }

    Ok(IndexSummary {
        out_rel,
        width,
        height,
        valid,
        min,
        max,
        mean,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::{write_geotiff_f32, GeoRef};

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "engine-indices-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("data/raw")).expect("raw");
        std::fs::create_dir_all(root.join("outputs")).expect("outputs");
        root
    }

    fn georef() -> GeoRef {
        GeoRef {
            epsg: 4326,
            origin_x: 29.7,
            origin_y: -19.3,
            scale_x: 0.01,
            scale_y: 0.01,
            nodata: Some(f64::NAN),
        }
    }

    #[test]
    fn the_index_name_is_canonicalised_or_listed() {
        assert_eq!(canonical_index("NDVI").expect("ndvi"), "ndvi");
        assert_eq!(canonical_index(" ndwi ").expect("ndwi"), "ndwi");
        let error = canonical_index("evi").expect_err("rejected");
        assert!(error.contains("ndvi, ndwi, ndbi"), "{error}");
    }

    #[test]
    fn the_index_formula_is_a_ratio_with_nan_on_zero_division() {
        assert!((index_value(0.6, 0.2) - (0.4 / 0.8) as f32).abs() < 1e-6);
        assert!(index_value(0.0, 0.0).is_nan());
        assert!(index_value(1.0, -1.0).is_nan());
        assert!(index_value(f64::NAN, 0.5).is_nan());
        assert!(!index_value(1.0, 0.0).is_infinite());
    }

    #[test]
    fn the_required_bands_are_resolved_against_the_raw_folder() {
        let root = scratch("bands");
        let raw = root.join("data/raw");
        let error = resolve_band_files("ndvi", &raw).expect_err("nothing fetched");
        assert!(error.contains("optical_red.tif"), "{error}");
        assert!(error.contains("optical_nir.tif"), "{error}");
        assert!(
            error.contains("fetch the optical composite first"),
            "{error}"
        );

        std::fs::write(raw.join("optical_red.tif"), b"x").expect("red");
        std::fs::write(raw.join("optical_nir.tif"), b"x").expect("nir");
        let (a, b) = resolve_band_files("ndvi", &raw).expect("ndvi");
        assert!(a.ends_with("optical_nir.tif"));
        assert!(b.ends_with("optical_red.tif"));

        // NDBI prefers SWIR, falls back to nir+blue.
        let error = resolve_band_files("ndbi", &raw).expect_err("no swir, no blue");
        assert!(error.contains("optical_blue.tif"), "{error}");
        std::fs::write(raw.join("optical_blue.tif"), b"x").expect("blue");
        let (a, b) = resolve_band_files("ndbi", &raw).expect("fallback");
        assert!(a.ends_with("optical_nir.tif"));
        assert!(b.ends_with("optical_blue.tif"));
        std::fs::write(raw.join("optical_swir_1.tif"), b"x").expect("swir");
        let (a, _b) = resolve_band_files("ndbi", &raw).expect("swir");
        assert!(a.ends_with("optical_swir_1.tif"));

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn the_output_name_is_a_plain_tif_under_outputs() {
        assert_eq!(output_file_name("ndvi", None).expect("default"), "ndvi.tif");
        assert_eq!(
            output_file_name("ndvi", Some("ndvi_2024")).expect("custom"),
            "ndvi_2024.tif"
        );
        assert_eq!(
            output_file_name("ndwi", Some("clip.TIF")).expect("kept"),
            "clip.TIF"
        );
        assert!(output_file_name("ndvi", Some("a/b.tif")).is_err());
        assert!(output_file_name("ndvi", Some("..")).is_err());
        assert!(output_file_name("ndvi", Some(".hidden")).is_err());
    }

    #[test]
    fn an_index_job_writes_a_georeferenced_raster_over_the_aoi_window() {
        let root = scratch("e2e");
        let raw = root.join("data/raw");
        let g = georef();
        // 4x4 grid, red 0.2..0.5, nir 0.5..0.8: ndvi = (nir-red)/(nir+red) > 0.
        let red: Vec<f32> = (0..16).map(|i| 0.2 + i as f32 * 0.02).collect();
        let nir: Vec<f32> = (0..16).map(|i| 0.5 + i as f32 * 0.02).collect();
        write_geotiff_f32(&raw.join("optical_red.tif"), 4, 4, &red, Some(&g)).expect("red");
        write_geotiff_f32(&raw.join("optical_nir.tif"), 4, 4, &nir, Some(&g)).expect("nir");

        let aoi = crate::geo::Aoi::default().info(30.0);
        // A small AOI inside the raster: pixel window cols 1..3, rows 1..3.
        let mut small = aoi.clone();
        small.bbox_wgs84 = [29.715, -19.326, 29.726, -19.315];

        let store = crate::jobs::JobStore::default();
        let job = store.create("indices", "Compute NDVI", "default");
        let summary = compute_and_write(
            &root,
            &small,
            &job,
            "ndvi",
            "ndvi.tif",
            &raw.join("optical_nir.tif"),
            &raw.join("optical_red.tif"),
        )
        .expect("index");
        assert_eq!(summary.out_rel, "outputs/ndvi.tif");
        // The output is the AOI window itself, not a full-grid raster with NaN
        // margins — huge composite tiles must never be held whole in memory.
        assert_eq!((summary.width, summary.height), (2, 2));
        assert_eq!(summary.valid, 4, "the 2x2 window holds four pixels");

        let written = raster::decode(&root.join("outputs/ndvi.tif")).expect("read output");
        assert_eq!((written.width, written.height), (2, 2));
        let out_georef = written.georef.expect("georef copied");
        assert_eq!(out_georef.epsg, 4326);
        // The georeferencing is shifted to the window origin (col 1, row 1).
        assert!((out_georef.origin_x - 29.71).abs() < 1e-9);
        assert!((out_georef.origin_y - -19.29).abs() < 1e-9);
        // Output pixel (1, 1) = source pixel (col 2, row 2) = index 10:
        // red 0.40, nir 0.70 -> 0.30/1.10.
        let expected = (0.70f64 - 0.40) / (0.70 + 0.40);
        assert!((written.bands[0][3] - expected).abs() < 1e-6);

        std::fs::remove_dir_all(root).ok();
    }
}
