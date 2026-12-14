//! Clip a layer to the current AOI (`POST /layers/clip`).
//!
//! The clip is a window of the source raster, not a resample: the output keeps
//! the input's dimensions and georeferencing, and every pixel outside the
//! AOI is NaN (the NoData the GeoTIFF writer tags). When the AOI was drawn as
//! a polygon, pixels inside the window are additionally masked with a
//! point-in-ring test on their WGS84 centres — the job log says which of the
//! two was used. The result lands in `outputs/<stem>_aoi.tif`, so the layer
//! scan's "output" group registers it like any other product.
//!
//! Only band 1 is carried: the engine's GeoTIFF writer is single-band, and
//! the fetched coverages (optical bands, DEM, suitability) are single-band
//! files. A multi-band input is clipped on its first band and the job log
//! says so rather than silently dropping the rest.

use std::path::Path;
use std::sync::Arc;

use serde::Deserialize;

use crate::geo::AoiInfo;
use crate::jobs::{self, SharedJob};
use crate::raster::{self, Raster};
use crate::state::{AppState, WorkspaceState};
use crate::workspace;

/// The `POST /layers/clip` body: `{"id": "data/raw/dem.tif", "out"?: "dem_aoi.tif"}`.
#[derive(Debug, Deserialize, Clone)]
pub struct ClipPayload {
    pub id: String,
    #[serde(default)]
    pub out: Option<String>,
}

/// The file name a clip lands at: `out` when given, else `<stem>_aoi.tif` —
/// always a plain `<name>.tif` inside `outputs/`.
pub fn output_name(id: &str, out: Option<&str>) -> Result<String, String> {
    let stem = Path::new(id)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("layer");
    let default = format!("{stem}_aoi");
    let name = out
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&default);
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

/// Ray-casting point-in-ring for a WGS84 ring of `[lon, lat]` corners (open or
/// closed). Fewer than 3 corners is not a ring and contains nothing.
pub fn point_in_ring(lon: f64, lat: f64, ring: &[[f64; 2]]) -> bool {
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = (ring[i][0], ring[i][1]);
        let (xj, yj) = (ring[j][0], ring[j][1]);
        if (yi > lat) != (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Band 1 of `raster` restricted to the pixel window, NaN outside it — and,
/// when a polygon ring is given and the raster is georeferenced, NaN at pixels
/// whose WGS84 centre is outside the ring. The full grid is returned, so the
/// output keeps the input's dimensions and georeferencing.
pub fn clip_band(
    raster: &Raster,
    window: (u32, u32, u32, u32),
    polygon: Option<&[[f64; 2]]>,
) -> Vec<f32> {
    let (col0, row0, col1, row1) = window;
    let mut out = vec![f32::NAN; raster.bands[0].len()];
    for row in row0..row1 {
        for col in col0..col1 {
            let pixel = row as usize * raster.width as usize + col as usize;
            let value = raster.bands[0][pixel];
            if raster.is_nodata(value) {
                continue;
            }
            if let (Some(ring), Some(georef)) = (polygon, &raster.georef) {
                let (x, y) = georef.pixel_center(col as f64, row as f64);
                if let Ok((lon, lat)) = crate::geo_conv::to_lonlat(georef.epsg, x, y) {
                    if !point_in_ring(lon, lat, ring) {
                        continue;
                    }
                }
            }
            out[pixel] = value as f32;
        }
    }
    out
}

/// `POST /layers/clip` as a job: validate, spawn, and the spawned task runs this.
pub async fn run_clip_job(
    state: Arc<AppState>,
    ws: Arc<WorkspaceState>,
    job: SharedJob,
    payload: ClipPayload,
) {
    let out_name = match output_name(&payload.id, payload.out.as_deref()) {
        Ok(name) => name,
        Err(message) => {
            jobs::finish(&job, Err(message));
            return;
        }
    };
    let path = match workspace::resolve(&ws.root, &payload.id) {
        Ok(path) => path,
        Err(message) => {
            jobs::finish(&job, Err(message));
            return;
        }
    };
    let aoi = ws.aoi_info(state.config.cell_m);
    match compute_and_write(&ws.root, &aoi, &job, &payload.id, &out_name, &path) {
        Ok(out_rel) => {
            jobs::log(&job, format!("clipped layer written to {out_rel}"));
            jobs::finish(&job, Ok(()));
        }
        Err(message) => {
            jobs::log(&job, format!("!! {message}"));
            jobs::finish(&job, Err(message));
        }
    }
}

/// Decode the layer, clip it to the AOI (polygon mask when the AOI is drawn),
/// and write `outputs/<out_name>`. Kept separate from the async plumbing so a
/// test can drive it.
fn compute_and_write(
    root: &Path,
    aoi: &AoiInfo,
    job: &SharedJob,
    id: &str,
    out_name: &str,
    path: &Path,
) -> Result<String, String> {
    if !path.is_file() {
        return Err(format!("no layer '{id}'"));
    }
    // Window first, decode second: huge tiles are clipped without ever holding
    // the full grid in memory.
    let (full_width, full_height) = {
        let file = std::fs::File::open(path).map_err(|e| format!("cannot open '{id}': {e}"))?;
        let mut decoder = tiff::decoder::Decoder::new(std::io::BufReader::new(file))
            .map_err(|e| format!("'{id}' is not a readable TIFF: {e}"))?;
        decoder
            .dimensions()
            .map_err(|e| format!("'{id}' has no raster dimensions: {e}"))?
    };
    let source_georef = raster::read_georef(path);
    let window = match &source_georef {
        Some(g) => raster::aoi_pixel_window(g, full_width, full_height, aoi.bbox_wgs84),
        None => {
            jobs::log(
                job,
                "!! the layer has no georeferencing; copying it unclipped",
            );
            (0, 0, full_width, full_height)
        }
    };
    let source =
        raster::decode_window(path, window).map_err(|e| format!("cannot decode '{id}': {e}"))?;
    let (width, height) = (source.width, source.height);
    // The decoded raster is the window itself; clip in window-relative coords.
    let window = (0, 0, width, height);
    let polygon = aoi
        .polygon
        .as_ref()
        .filter(|ring| ring.len() >= 3 && source.georef.is_some());
    let values = match polygon {
        Some(ring) => {
            jobs::log(
                job,
                format!(
                    "masking to the drawn polygon ({} vertices) inside cols {col0}..{col1}, rows {row0}..{row1}",
                    ring.len(),
                    col0 = window.0,
                    col1 = window.2,
                    row0 = window.1,
                    row1 = window.3,
                ),
            );
            clip_band(&source, window, Some(ring))
        }
        None => {
            jobs::log(
                job,
                format!(
                    "clipping to the AOI bbox: cols {col0}..{col1}, rows {row0}..{row1} of {width}x{height}",
                    col0 = window.0,
                    col1 = window.2,
                    row0 = window.1,
                    row1 = window.3,
                ),
            );
            clip_band(&source, window, None)
        }
    };
    if source.bands.len() > 1 {
        jobs::log(
            job,
            format!(
                "[warn] '{id}' has {} bands; the output carries band 1 (the writer is single-band)",
                source.bands.len()
            ),
        );
    }

    let out_dir = root.join("outputs");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("cannot create outputs: {e}"))?;
    let out_path = out_dir.join(out_name);
    raster::write_geotiff_f32(&out_path, width, height, &values, source.georef.as_ref())
        .map_err(|e| format!("cannot write {out_name}: {e}"))?;
    let out_rel = format!("outputs/{out_name}");
    let found = crate::api::layers::scan(root, aoi.bbox_wgs84, aoi.epsg);
    match found.iter().find(|layer| layer.id == out_rel) {
        Some(layer) => jobs::log(
            job,
            format!(
                "{out_rel} ({}x{}, group \"{}\", {}) — registered as a layer",
                layer.width, layer.height, layer.group, layer.crs
            ),
        ),
        None => jobs::log(job, format!("written to {out_rel}")),
    }
    Ok(out_rel)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::{write_geotiff_f32, GeoRef};
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "engine-clip-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("data/raw")).expect("raw");
        std::fs::create_dir_all(root.join("outputs")).expect("outputs");
        root
    }

    #[test]
    fn the_clip_output_name_defaults_to_the_stem_plus_aoi() {
        assert_eq!(
            output_name("data/raw/dem.tif", None).expect("default"),
            "dem_aoi.tif"
        );
        assert_eq!(
            output_name("outputs/ndvi.tif", Some("small")).expect("custom"),
            "small.tif"
        );
        assert_eq!(
            output_name("data/raw/dem.tif", Some("crop.TIFF")).expect("kept"),
            "crop.TIFF"
        );
        assert!(output_name("data/raw/dem.tif", Some("a/b.tif")).is_err());
        assert!(output_name("data/raw/dem.tif", Some("../x")).is_err());
    }

    #[test]
    fn a_point_is_inside_its_ring_only() {
        let ring = vec![[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]];
        assert!(point_in_ring(1.0, 1.0, &ring));
        assert!(!point_in_ring(3.0, 1.0, &ring));
        assert!(!point_in_ring(1.0, -1.0, &ring));
        assert!(
            !point_in_ring(1.0, 1.0, &ring[..2]),
            "two corners are no ring"
        );
    }

    #[test]
    fn a_clip_keeps_the_grid_and_nans_the_pixels_outside_the_aoi() {
        let root = scratch("e2e");
        let georef = GeoRef {
            epsg: 4326,
            origin_x: 29.7,
            origin_y: -19.3,
            scale_x: 0.01,
            scale_y: 0.01,
            nodata: Some(f64::NAN),
        };
        let values: Vec<f32> = (0..16).map(|i| i as f32).collect();
        let layer = root.join("data/raw/dem.tif");
        write_geotiff_f32(&layer, 4, 4, &values, Some(&georef)).expect("write layer");

        let source = raster::decode(&layer).expect("decode");
        // Window cols 1..3, rows 1..3: four pixels kept, the rest NaN.
        let clipped = clip_band(&source, (1, 1, 3, 3), None);
        assert_eq!(clipped.len(), 16);
        assert_eq!(clipped[5], 5.0);
        assert_eq!(clipped[10], 10.0);
        assert!(clipped[0].is_nan());
        assert!(clipped[15].is_nan());

        let mut aoi = crate::geo::Aoi::default().info(30.0);
        // An AOI bbox that covers the whole 4x4 test raster.
        aoi.bbox_wgs84 = [29.7, -19.34, 29.74, -19.3];
        let store = crate::jobs::JobStore::default();
        let job = store.create("clip", "Clip layer to AOI", "default");
        let out_rel =
            compute_and_write(&root, &aoi, &job, "data/raw/dem.tif", "dem_aoi.tif", &layer)
                .expect("clip");
        assert_eq!(out_rel, "outputs/dem_aoi.tif");
        let written = raster::decode(&root.join(&out_rel)).expect("read clip");
        assert_eq!((written.width, written.height), (4, 4));
        assert_eq!(written.georef.expect("georef kept").origin_x, 29.7);
        // The AOI bbox covers the whole 4x4 test raster, so nothing is NaN.
        assert!(written.bands[0][15].is_finite());

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_polygon_aoi_masks_pixels_outside_the_ring() {
        let root = scratch("polygon");
        let georef = GeoRef {
            epsg: 4326,
            origin_x: 0.0,
            origin_y: 0.0,
            scale_x: 0.1,
            scale_y: 0.1,
            nodata: None,
        };
        let values: Vec<f32> = (0..16).map(|i| i as f32).collect();
        write_geotiff_f32(&root.join("data/raw/x.tif"), 4, 4, &values, Some(&georef))
            .expect("write");
        let source = raster::decode(&root.join("data/raw/x.tif")).expect("decode");
        // A diamond over the middle four pixels: centres (0.15,-0.15) etc.
        let ring = vec![[0.2, 0.0], [0.3, -0.2], [0.2, -0.4], [0.1, -0.2]];
        let clipped = clip_band(&source, (0, 0, 4, 4), Some(&ring));
        let kept: Vec<usize> = clipped
            .iter()
            .enumerate()
            .filter_map(|(i, v)| v.is_finite().then_some(i))
            .collect();
        assert_eq!(kept, vec![5, 6, 9, 10], "the diamond covers the centre 2x2");

        std::fs::remove_dir_all(root).ok();
    }
}
