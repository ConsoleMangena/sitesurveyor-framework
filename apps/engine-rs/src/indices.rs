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
//!
//! A single overpass arrives with a scene classification beside the bands
//! (`optical_mask.tif`), and an index computed through cloud is a number about
//! the cloud. The job therefore masks before it computes, with the same
//! classification applied to both bands — a difference taken between a masked
//! band and an unmasked one is a number about the mask — and the log says how
//! many pixels it dropped, or that the index is unmasked and why. `"mask":
//! false` turns that off for an operator who wants every pixel.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Deserialize;

use crate::align::{self, Grid, Knob};
use crate::geo::AoiInfo;
use crate::jobs::{self, SharedJob};
use crate::raster::{self, Raster};
use crate::state::{AppState, WorkspaceState};
use crate::workspace;

/// The indices `POST /indices` accepts, in the order error messages list them.
pub const INDICES: [&str; 3] = ["ndvi", "ndwi", "ndbi"];

/// The `POST /indices` body: `{"index": "ndvi", "out"?: "ndvi_2024.tif"}`,
/// plus `"mask"?: false` to compute on every pixel.
#[derive(Debug, Deserialize, Clone)]
pub struct IndicesPayload {
    pub index: String,
    #[serde(default)]
    pub out: Option<String>,
    /// Apply the scene classification the workspace holds. Absent and `true`
    /// mean the same thing: masking is what the job does unless it is told
    /// otherwise, so a client that never heard of the field still gets an index
    /// the cloud did not reach.
    #[serde(default)]
    pub mask: Option<bool>,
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
    // The bands are looked for inside the product folders the engine writes
    // (`data/raw/sentinel-2/2023-06-05/optical_nir.tif`) as well as flat in
    // `data/raw`, and the newest acquisition wins — an index reads the scene
    // that was just fetched, not last season's.
    let found = |band: &str| crate::workspace::find(raw_dir, &band_file(band));
    let (a, b) = match index {
        "ndvi" => ("nir", "red"),
        "ndwi" => ("green", "nir"),
        "ndbi" => {
            if found("swir_1").is_some() {
                ("swir_1", "nir")
            } else {
                ("nir", "blue")
            }
        }
        other => return Err(canonical_index(other).expect_err("already rejected")),
    };
    let missing: Vec<String> = [a, b]
        .iter()
        .filter(|band| found(band).is_none())
        .map(|band| band_file(band))
        .collect();
    if !missing.is_empty() {
        return Err(format!(
            "missing {} under data/raw — fetch the optical imagery for this AOI first",
            missing.join(", ")
        ));
    }
    Ok((
        found(a).expect("checked above"),
        found(b).expect("checked above"),
    ))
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

/// The file the fetch writes the scene classification to.
const MASK_FILE: &str = "optical_mask.tif";

/// Whether an index run masks, and where the classification is when it does.
///
/// The answer is settled once, before a pixel is read, so the log can say what
/// the run did even when the answer is "nothing was masked": an unmasked index
/// is a fact about the number, not an implementation detail.
#[derive(Debug, PartialEq)]
enum SceneMask {
    /// `"mask": false` — the operator asked for every pixel, cloud included.
    Off,
    /// The request wants masking and the workspace holds no classification.
    Absent,
    /// The classification file to apply to both bands.
    Found(PathBuf),
}

/// What the request asked for, and what the workspace can offer.
fn scene_mask(raw_dir: &Path, wanted: bool) -> SceneMask {
    if !wanted {
        return SceneMask::Off;
    }
    match workspace::find(raw_dir, MASK_FILE) {
        Some(path) => SceneMask::Found(path),
        None => SceneMask::Absent,
    }
}

/// The (width, height) a TIFF declares, read without touching its pixels.
fn tiff_dimensions(path: &Path, label: &str) -> Result<(u32, u32), String> {
    let file = std::fs::File::open(path).map_err(|e| format!("cannot open {label}: {e}"))?;
    let mut decoder = tiff::decoder::Decoder::new(std::io::BufReader::new(file))
        .map_err(|e| format!("{label} is not a readable TIFF: {e}"))?;
    decoder
        .dimensions()
        .map_err(|e| format!("{label} has no raster dimensions: {e}"))
}

/// The scene classification, decoded over the band's own window when it can be.
///
/// The fetch writes `optical_mask.tif` beside the bands from the same request,
/// so a file of the same size sits on the same grid — and a large AOI is far
/// past the whole-file decode cap, which is exactly why the bands are read
/// windowed in the first place. A mask of another size (a coarser
/// classification, a file an operator dropped in) is decoded whole and placed
/// by its own georeferencing instead.
fn read_classes(
    path: &Path,
    label: &str,
    band_full: (u32, u32),
    window: (u32, u32, u32, u32),
    band: &Raster,
) -> Result<Raster, String> {
    if tiff_dimensions(path, label)? == band_full {
        let classes = raster::decode_window(path, window)?;
        // A same-size file that does not sit where the band sits is not this
        // scene's classification: fall through and place it by its own grid
        // rather than masking a window that means something else.
        if let (Ok(target), Ok(source)) = (Grid::from_raster(band), Grid::from_raster(&classes)) {
            if align::same_grid(&source, &target) {
                return Ok(classes);
            }
        }
    }
    raster::decode(path)
}

/// The classification on band A's grid.
///
/// A class is copied, never averaged, so a resample of a class raster is by
/// nearest and nothing else. When either raster carries no georeferencing there
/// is nothing to place the mask by, and the mask is handed over as decoded for
/// [`crate::mask::apply`] to refuse if the shapes do not line up.
fn put_on_band_grid(band: &Raster, classes: Raster) -> Result<Raster, String> {
    match (Grid::from_raster(band), Grid::from_raster(&classes)) {
        (Ok(target), Ok(source)) if !align::same_grid(&source, &target) => {
            align::resample(&classes, &target, Knob::Nearest)
        }
        _ => Ok(classes),
    }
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
    // Settled before any pixel is read, so the run states what it masked.
    let mask = scene_mask(&raw_dir, payload.mask.unwrap_or(true));
    let aoi = ws.aoi_info(state.config.cell_m);
    match compute_and_write(
        &ws.root, &aoi, &job, index, &out_name, &path_a, &path_b, &mask,
    ) {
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
///
/// The scene classification, when there is one to apply, reaches both bands
/// before a single index value is computed: a difference between a masked band
/// and an unmasked one would be a difference between two different scenes.
#[allow(clippy::too_many_arguments)] // one job context, passed whole
fn compute_and_write(
    root: &Path,
    aoi: &AoiInfo,
    job: &SharedJob,
    index: &str,
    out_name: &str,
    path_a: &Path,
    path_b: &Path,
    mask: &SceneMask,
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
    let dims = tiff_dimensions(path_a, &label_a)?;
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

    // Mask first, then compute. The same classification reaches both bands, so
    // neither side of the difference is a measurement the other never made.
    let (raster_a, raster_b) = match mask {
        SceneMask::Found(path) => {
            let label = workspace::relative(root, path);
            let classes = read_classes(path, &label, dims, window, &raster_a)?;
            let classes = put_on_band_grid(&raster_a, classes)?;
            let masked_a = crate::mask::apply(&raster_a, &classes)?;
            let masked_b = crate::mask::apply(&raster_b, &classes)?;
            // Pixels the mask actually took away: a pixel the band never
            // measured was already NaN and is not this mask's doing.
            let dropped = raster_a.bands[0]
                .iter()
                .zip(masked_a.bands[0].iter())
                .filter(|(before, after)| before.is_finite() && after.is_nan())
                .count();
            jobs::log(
                job,
                format!(
                    "[mask] cloud, shadow and snow removed by the scene classification: {dropped} of {} pixels dropped ({label})",
                    width as usize * height as usize
                ),
            );
            (masked_a, masked_b)
        }
        SceneMask::Off => {
            jobs::log(
                job,
                "[mask] \"mask\": false — the operator asked for every pixel, so cloud stays in the index",
            );
            (raster_a, raster_b)
        }
        SceneMask::Absent => {
            jobs::log(
                job,
                format!("[mask] no {MASK_FILE} in this workspace — the index is unmasked"),
            );
            (raster_a, raster_b)
        }
    };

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

    /// A single-band raster on `georef()` from row-major values.
    fn grid(width: u32, height: u32, values: &[f64], name: &str) -> Raster {
        assert_eq!(
            values.len(),
            (width * height) as usize,
            "the shape has to hold the values"
        );
        Raster {
            width,
            height,
            bands: vec![values.to_vec()],
            band_names: vec![name.to_string()],
            georef: Some(georef()),
        }
    }

    /// The lines the job has streamed so far, in order.
    fn log_lines(job: &SharedJob) -> Vec<String> {
        job.lock()
            .expect("job lock")
            .events
            .iter()
            .filter_map(|event| match event {
                jobs::JobEvent::Log(line) => Some(line.clone()),
                jobs::JobEvent::Status { .. } => None,
            })
            .collect()
    }

    /// The `[mask]` lines, which the run is allowed exactly one of.
    fn mask_lines(job: &SharedJob) -> Vec<String> {
        log_lines(job)
            .into_iter()
            .filter(|line| line.starts_with("[mask]"))
            .collect()
    }

    /// A 2x2 scene on `georef()` where every pixel is the same surface: an
    /// index value then only disappears when the mask takes the pixel away.
    fn scene(raw: &Path) {
        let g = georef();
        write_geotiff_f32(&raw.join("optical_red.tif"), 2, 2, &[0.2; 4], Some(&g)).expect("red");
        write_geotiff_f32(&raw.join("optical_nir.tif"), 2, 2, &[0.6; 4], Some(&g)).expect("nir");
    }

    /// The AOI that covers exactly the 2x2 grid `georef()` describes.
    fn whole_scene() -> AoiInfo {
        let g = georef();
        let mut aoi = crate::geo::Aoi::default().info(30.0);
        aoi.bbox_wgs84 = [
            g.origin_x,
            g.origin_y - 2.0 * g.scale_y,
            g.origin_x + 2.0 * g.scale_x,
            g.origin_y,
        ];
        aoi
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
            error.contains("fetch the optical imagery for this AOI first"),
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

    /// Fetched imagery is arranged by acquisition, so an index has to find its
    /// two bands inside the scene folder the engine wrote — and read the newest
    /// acquisition, not whichever file the filesystem hands back first.
    #[test]
    fn the_bands_are_found_inside_the_acquisition_folder_newest_first() {
        let root = scratch("bands-folder");
        let raw = root.join("data/raw");
        let older = raw.join("sentinel-2/2023-06-05");
        let newer = raw.join("sentinel-2/2024-08-11");
        std::fs::create_dir_all(&older).expect("older");
        std::fs::create_dir_all(&newer).expect("newer");
        for folder in [&older, &newer] {
            std::fs::write(folder.join("optical_nir.tif"), b"x").expect("nir");
            std::fs::write(folder.join("optical_red.tif"), b"x").expect("red");
        }
        // The older scene is touched last, so a search that sorted by mtime and
        // took the first would read it: the newest acquisition still wins.
        std::fs::write(older.join("optical_nir.tif"), b"y").expect("touch older");

        let (a, b) = resolve_band_files("ndvi", &raw).expect("ndvi inside folders");
        assert!(a.starts_with(&newer), "{}", a.display());
        assert!(b.starts_with(&newer), "{}", b.display());

        // A file an operator dropped flat is never shadowed by a folder.
        std::fs::write(raw.join("optical_nir.tif"), b"x").expect("flat nir");
        std::fs::write(raw.join("optical_red.tif"), b"x").expect("flat red");
        let (a, _b) = resolve_band_files("ndvi", &raw).expect("ndvi flat");
        assert_eq!(a, raw.join("optical_nir.tif"));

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
        let mask = scene_mask(&raw, true);
        let summary = compute_and_write(
            &root,
            &small,
            &job,
            "ndvi",
            "ndvi.tif",
            &raw.join("optical_nir.tif"),
            &raw.join("optical_red.tif"),
            &mask,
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

        // No classification in this workspace, so the run says so — once.
        let mask_lines = mask_lines(&job);
        assert_eq!(mask_lines.len(), 1, "one line, not one per pixel");
        assert!(mask_lines[0].contains("unmasked"), "{}", mask_lines[0]);

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn the_scene_mask_is_resolved_from_the_workspace_and_the_request() {
        let root = scratch("scene-mask-lookup");
        let raw = root.join("data/raw");
        assert_eq!(scene_mask(&raw, true), SceneMask::Absent);

        // A classification inside the acquisition folder is found too: the
        // fetch writes it beside the bands it belongs with.
        let scene_folder = raw.join("sentinel-2/2024-08-11");
        std::fs::create_dir_all(&scene_folder).expect("scene folder");
        std::fs::write(scene_folder.join(MASK_FILE), b"x").expect("mask");
        assert_eq!(
            scene_mask(&raw, true),
            SceneMask::Found(scene_folder.join(MASK_FILE))
        );

        // A file an operator dropped flat is never shadowed by a folder.
        std::fs::write(raw.join(MASK_FILE), b"y").expect("flat mask");
        assert_eq!(
            scene_mask(&raw, true),
            SceneMask::Found(raw.join(MASK_FILE))
        );

        // And the request overrules what is on disk.
        assert_eq!(scene_mask(&raw, false), SceneMask::Off);

        std::fs::remove_dir_all(root).ok();
    }

    /// The point of masking in the index path: a band pixel the classification
    /// calls cloud cannot reach the difference, whichever side of it it is on —
    /// so a pixel that is cloud on one band is NaN in the index, not a ratio
    /// between a masked value and an unmasked one.
    #[test]
    fn a_masked_band_pixel_cannot_reach_the_index() {
        let classes = grid(2, 2, &[1.0, 8.0, 1.0, 4.0], "mask");
        let nir = crate::mask::apply(&grid(2, 2, &[0.6; 4], "nir"), &classes).expect("masked nir");
        let red = crate::mask::apply(&grid(2, 2, &[0.2; 4], "red"), &classes).expect("masked red");

        let index: Vec<f32> = (0..4)
            .map(|pixel| index_value(nir.bands[0][pixel], red.bands[0][pixel]))
            .collect();
        assert!(nir.bands[0][1].is_nan() && red.bands[0][1].is_nan());
        assert!(index[1].is_nan(), "cloud on one side reaches the index");
        for pixel in [0, 2, 3] {
            assert!(
                index[pixel].is_finite(),
                "pixel {pixel} is ground and must stay measured"
            );
        }
    }

    #[test]
    fn the_index_is_masked_by_the_classification_beside_the_bands() {
        let root = scratch("scene-mask");
        let raw = root.join("data/raw");
        let g = georef();
        scene(&raw);
        // Clear, cloud, cloud shadow, vegetation: two pixels of ground.
        write_geotiff_f32(&raw.join(MASK_FILE), 2, 2, &[1.0, 8.0, 10.0, 4.0], Some(&g))
            .expect("mask");

        let store = crate::jobs::JobStore::default();
        let job = store.create("indices", "Compute NDVI", "default");
        let mask = scene_mask(&raw, true);
        let summary = compute_and_write(
            &root,
            &whole_scene(),
            &job,
            "ndvi",
            "ndvi.tif",
            &raw.join("optical_nir.tif"),
            &raw.join("optical_red.tif"),
            &mask,
        )
        .expect("index");

        assert_eq!(summary.valid, 2, "cloud and shadow are not measurements");
        let written = raster::decode(&root.join("outputs/ndvi.tif")).expect("read output");
        let expected = (0.6f64 - 0.2) / (0.6 + 0.2);
        assert!((written.bands[0][0] - expected).abs() < 1e-6);
        assert!(written.bands[0][1].is_nan(), "cloud stays out");
        assert!(written.bands[0][2].is_nan(), "so does cloud shadow");
        assert!((written.bands[0][3] - expected).abs() < 1e-6);

        let mask_lines = mask_lines(&job);
        assert_eq!(mask_lines.len(), 1, "one line, not one per pixel");
        assert!(
            mask_lines[0].contains("cloud, shadow and snow"),
            "{}",
            mask_lines[0]
        );
        assert!(
            mask_lines[0].contains("2 of 4 pixels dropped"),
            "{}",
            mask_lines[0]
        );

        std::fs::remove_dir_all(root).ok();
    }

    /// A classification on its own grid is placed by nearest before it masks:
    /// a class is copied, and a band pixel the classification does not cover is
    /// left with no class, which masks it.
    #[test]
    fn a_classification_on_another_grid_is_placed_by_nearest() {
        let root = scratch("scene-mask-shifted");
        let raw = root.join("data/raw");
        let g = georef();
        scene(&raw);
        // One pixel wider east, two cloud columns to the right: half this band
        // is outside the classification altogether.
        let shifted = GeoRef {
            origin_x: g.origin_x + g.scale_x,
            ..g.clone()
        };
        write_geotiff_f32(
            &raw.join(MASK_FILE),
            2,
            2,
            &[1.0, 8.0, 1.0, 8.0],
            Some(&shifted),
        )
        .expect("mask");

        let store = crate::jobs::JobStore::default();
        let job = store.create("indices", "Compute NDVI", "default");
        let mask = scene_mask(&raw, true);
        let summary = compute_and_write(
            &root,
            &whole_scene(),
            &job,
            "ndvi",
            "ndvi.tif",
            &raw.join("optical_nir.tif"),
            &raw.join("optical_red.tif"),
            &mask,
        )
        .expect("index");

        assert_eq!(summary.valid, 2, "the west column has no class to read");
        let written = raster::decode(&root.join("outputs/ndvi.tif")).expect("read output");
        assert!(written.bands[0][0].is_nan());
        assert!(written.bands[0][2].is_nan());
        assert!(written.bands[0][1].is_finite());
        assert!(written.bands[0][3].is_finite());
        let mask_lines = mask_lines(&job);
        assert!(
            mask_lines[0].contains("2 of 4 pixels dropped"),
            "{}",
            mask_lines[0]
        );

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn mask_false_computes_on_every_pixel_and_says_the_operator_asked() {
        let root = scratch("scene-mask-off");
        let raw = root.join("data/raw");
        let g = georef();
        scene(&raw);
        write_geotiff_f32(&raw.join(MASK_FILE), 2, 2, &[1.0, 8.0, 10.0, 4.0], Some(&g))
            .expect("mask");

        let store = crate::jobs::JobStore::default();
        let job = store.create("indices", "Compute NDVI", "default");
        let mask = scene_mask(&raw, false);
        let summary = compute_and_write(
            &root,
            &whole_scene(),
            &job,
            "ndvi",
            "ndvi.tif",
            &raw.join("optical_nir.tif"),
            &raw.join("optical_red.tif"),
            &mask,
        )
        .expect("index");

        assert_eq!(summary.valid, 4, "every pixel is in an unmasked index");
        let written = raster::decode(&root.join("outputs/ndvi.tif")).expect("read output");
        assert!(written.bands[0].iter().all(|value| value.is_finite()));

        let mask_lines = mask_lines(&job);
        assert_eq!(mask_lines.len(), 1);
        assert!(
            mask_lines[0].contains("\"mask\": false") && mask_lines[0].contains("operator"),
            "{}",
            mask_lines[0]
        );

        std::fs::remove_dir_all(root).ok();
    }
}
