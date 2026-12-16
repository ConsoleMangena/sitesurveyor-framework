//! The layer index: the GeoTIFFs a workspace holds, and their statistics.
//!
//! A layer is a file, so the index is a walk of the workspace's three folders.
//! The header — and the GeoTIFF georeferencing tags — are read with a
//! pure-Rust TIFF decoder: the Python engine needed GDAL just to open a file,
//! which is what made the installer impossible. A layer with real tags
//! reports its own CRS and WGS84 bounds; one without falls back to the AOI
//! extent and says so (`georeferenced: false`) rather than inventing tags.

use std::io::BufReader;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tiff::decoder::DecodingResult;

use crate::workspace::{self, relative};

/// How deep the walk looks for layers inside one folder.
const MAX_DEPTH: usize = 4;
/// Samples a stats request will decode. A survey GeoTIFF is far smaller; this
/// stops an enormous mosaic from being decoded into a 200 MB allocation.
const MAX_SAMPLES: usize = 32_000_000;

/// One raster a client can draw.
#[derive(Debug, Clone, Serialize)]
pub struct LayerInfo {
    pub id: String,
    pub name: String,
    pub group: String,
    pub path: String,
    pub crs: String,
    pub bounds_wgs84: [f64; 4],
    pub width: u32,
    pub height: u32,
    pub count: u32,
    pub bands: Vec<String>,
    pub dtype: String,
    pub nodata: Option<f64>,
    pub suggested_cmap: String,
    /// True when the file's own GeoTIFF tags supplied the CRS and bounds.
    pub georeferenced: bool,
    pub size_bytes: u64,
    pub mtime: i64,
}

/// The histogram a client stretches to.
#[derive(Debug, Clone, Serialize)]
pub struct LayerStats {
    pub id: String,
    pub vmin: f64,
    pub vmax: f64,
    pub suggested_cmap: String,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub mean: Option<f64>,
    pub std: Option<f64>,
    pub count: u64,
    pub histogram: Vec<u64>,
    pub edges: Vec<f64>,
}

const HISTOGRAM_BINS: usize = 48;

/// A colormap that suits the file's name, which is how a survey names its
/// outputs (`ndvi`, `slope`, `elevation`, …).
pub fn suggested_cmap(name: &str) -> &'static str {
    let lowered = name.to_ascii_lowercase();
    if lowered.contains("ndvi") || lowered.contains("vegetation") {
        "RdYlGn"
    } else if lowered.contains("slope") || lowered.contains("elevation") || lowered.contains("dem")
    {
        "terrain"
    } else if lowered.contains("rain") || lowered.contains("water") || lowered.contains("twi") {
        "Blues"
    } else if lowered.contains("temperature") || lowered.contains("heat") {
        "turbo"
    } else if lowered.contains("hazard") || lowered.contains("risk") {
        "OrRd"
    } else {
        "viridis"
    }
}

/// Read a GeoTIFF's header: size, band count and sample type.
fn header(path: &Path) -> Option<(u32, u32, u32, String, Vec<String>)> {
    crate::raster::probe(path)
}

/// Walk one folder and collect its rasters.
fn walk(directory: &Path, depth: usize, found: &mut Vec<PathBuf>) {
    if depth > MAX_DEPTH {
        return;
    }
    let read = match std::fs::read_dir(directory) {
        Ok(read) => read,
        Err(_) => return,
    };
    for item in read.flatten() {
        let path = item.path();
        let name = item.file_name().to_string_lossy().to_ascii_lowercase();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            walk(&path, depth + 1, found);
        } else if name.ends_with(".tif") || name.ends_with(".tiff") {
            found.push(path);
        }
    }
}

fn mtime_of(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

/// Every layer in the workspace, grouped by the folder it came from.
pub fn scan(root: &Path, bounds: [f64; 4], epsg: u32) -> Vec<LayerInfo> {
    let mut layers = Vec::new();
    for (group, directory) in [
        ("raw", root.join("data").join("raw")),
        ("external", root.join("data").join("external")),
        ("output", root.join("outputs")),
    ] {
        let mut paths = Vec::new();
        walk(&directory, 0, &mut paths);
        paths.sort();

        for path in paths {
            let relative_path = relative(root, &path);
            let name = path
                .file_stem()
                .map(|stem| stem.to_string_lossy().to_string())
                .unwrap_or_else(|| relative_path.clone());
            let size_bytes = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
            let (width, height, count, dtype, bands) =
                header(&path).unwrap_or((0, 0, 1, "other".to_string(), vec!["1".to_string()]));

            // The file's own georeferencing wins; the AOI extent is only the
            // fallback for an untagged file, and the flag says which happened.
            let georef = crate::raster::read_georef(&path);
            let (crs, layer_bounds, georeferenced) = match &georef {
                Some(g) if crate::geo_conv::supported(g.epsg) => (
                    format!("EPSG:{}", g.epsg),
                    g.bounds_wgs84(width, height).unwrap_or(bounds),
                    true,
                ),
                _ => (format!("EPSG:{epsg}"), bounds, false),
            };

            layers.push(LayerInfo {
                id: relative_path.clone(),
                name,
                group: group.to_string(),
                path: relative_path.clone(),
                crs,
                bounds_wgs84: layer_bounds,
                width,
                height,
                count,
                bands,
                dtype,
                nodata: None,
                suggested_cmap: suggested_cmap(&relative_path).to_string(),
                georeferenced,
                size_bytes,
                mtime: mtime_of(&path),
            });
        }
    }
    layers
}

/// Min/max/mean/std and a histogram, over every finite sample in the file.
pub fn stats(
    root: &Path,
    id: &str,
    cmap: Option<String>,
    band: Option<String>,
) -> Result<LayerStats, String> {
    stats_with_aoi(root, id, cmap, band, None)
}

/// The same statistics, restricted to the pixels whose WGS84 centre falls
/// inside `aoi_bbox` — what `?aoi=true` on `/layers/:id/stats` asks for. The
/// pixel centres come from the file's own georeferencing; an untagged file
/// falls back to the AOI extent in the layer index, so all its pixels count
/// as inside and the bbox changes nothing.
pub fn stats_with_aoi(
    root: &Path,
    id: &str,
    cmap: Option<String>,
    band: Option<String>,
    aoi_bbox: Option<[f64; 4]>,
) -> Result<LayerStats, String> {
    let path = workspace::resolve(root, id)?;
    let suggested = cmap.unwrap_or_else(|| suggested_cmap(id).to_string());

    let file =
        std::fs::File::open(&path).map_err(|error| format!("cannot open '{id}': {error}"))?;
    let mut decoder = tiff::decoder::Decoder::new(BufReader::new(file))
        .map_err(|error| format!("'{id}' is not a readable TIFF: {error}"))?;
    // Multi-band files store one band per directory; honour the band the
    // layer tree asked for instead of always reading the first.
    if let Some(raw) = band {
        let parsed = raw.trim().parse::<usize>().ok().filter(|n| *n >= 1);
        let Some(band_number) = parsed else {
            return Err(format!("band '{raw}' is not a 1-based band number"));
        };
        decoder
            .seek_to_image(band_number - 1)
            .map_err(|error| format!("'{id}' has no band {band_number}: {error}"))?;
    }
    let (width, height) = decoder
        .dimensions()
        .map_err(|error| format!("'{id}' has no dimensions: {error}"))?;
    let georef = crate::raster::read_georef(&path);
    let nodata = georef.as_ref().and_then(|g| g.nodata);
    let windowed = aoi_bbox.is_some()
        && georef
            .as_ref()
            .is_some_and(|g| crate::geo_conv::supported(g.epsg))
        && (width as u64) * (height as u64) > MAX_SAMPLES as u64;
    if windowed {
        // Huge rasters are sampled over the AOI window only, never rejected:
        // only the window is decoded into memory.
        let g = georef.as_ref().expect("checked above");
        let window = crate::raster::aoi_pixel_window(g, width, height, aoi_bbox.unwrap());
        let raster = crate::raster::decode_window(&path, window)
            .map_err(|error| format!("cannot window '{id}': {error}"))?;
        let samples: Vec<f64> = raster.bands.into_iter().next().unwrap_or_default();
        let finite: Vec<f64> = samples
            .into_iter()
            .filter(|value| value.is_finite() && nodata != Some(*value))
            .collect();
        return Ok(build_stats(id, suggested, finite));
    }
    // Cap before decoding: the sample check below must not be what stands
    // between a huge file and the decode allocation.
    if (width as u64) * (height as u64) > MAX_SAMPLES as u64 {
        return Err(format!(
            "'{id}' holds {width}×{height} samples; statistics are capped at {MAX_SAMPLES}"
        ));
    }

    let image = match decoder.read_image() {
        Ok(image) => image,
        Err(error) => match crate::unpredict::decode_float_horizontal(&path) {
            // The file is the dialect the crate refuses (32-bit float with
            // horizontal prediction, which is what the providers send): hand its
            // samples to the same statistics as any other decode.
            Ok(Some((w, h, band))) if (w, h) == (width, height) => DecodingResult::F64(band),
            Ok(_) => return Err(format!("cannot decode '{id}': {error}")),
            Err(explained) => return Err(explained),
        },
    };

    let samples: Vec<f64> = match image {
        DecodingResult::U8(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::U16(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::U32(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::U64(values) => values.into_iter().map(|value| value as f64).collect(),
        DecodingResult::I8(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::I16(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::I32(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::I64(values) => values.into_iter().map(|value| value as f64).collect(),
        DecodingResult::F32(values) => values.into_iter().map(f64::from).collect(),
        DecodingResult::F64(values) => values,
    };

    if samples.len() > MAX_SAMPLES {
        return Err(format!(
            "'{id}' holds {} samples ({width}×{height}); statistics are capped at {MAX_SAMPLES}",
            samples.len()
        ));
    }

    let samples: Vec<f64> = match aoi_bbox {
        Some(bbox)
            if georef
                .as_ref()
                .is_some_and(|g| crate::geo_conv::supported(g.epsg)) =>
        {
            let g = georef.as_ref().expect("checked above");
            samples
                .into_iter()
                .enumerate()
                .filter_map(|(index, value)| {
                    let col = (index % width as usize) as f64;
                    let row = (index / width as usize) as f64;
                    let (x, y) = g.pixel_center(col, row);
                    let (lon, lat) = crate::geo_conv::to_lonlat(g.epsg, x, y).ok()?;
                    let inside =
                        (bbox[0]..=bbox[2]).contains(&lon) && (bbox[1]..=bbox[3]).contains(&lat);
                    inside.then_some(value)
                })
                .collect()
        }
        _ => samples,
    };
    let finite: Vec<f64> = samples
        .into_iter()
        .filter(|value| value.is_finite() && nodata != Some(*value))
        .collect();
    Ok(build_stats(id, suggested, finite))
}

/// Turn the finite samples of one band into the stats payload the layer tree
/// renders. Shared by the full-decode and the AOI-windowed paths.
fn build_stats(id: &str, suggested: String, finite: Vec<f64>) -> LayerStats {
    if finite.is_empty() {
        return LayerStats {
            id: id.to_string(),
            vmin: 0.0,
            vmax: 1.0,
            suggested_cmap: suggested,
            min: None,
            max: None,
            mean: None,
            std: None,
            count: 0,
            histogram: vec![0; HISTOGRAM_BINS],
            edges: (0..=HISTOGRAM_BINS).map(|bin| bin as f64).collect(),
        };
    }

    let count = finite.len() as u64;
    let mean = finite.iter().sum::<f64>() / count as f64;
    let variance = finite
        .iter()
        .map(|value| (value - mean).powi(2))
        .sum::<f64>()
        / count as f64;

    let mut sorted = finite.clone();
    sorted.sort_by(|left, right| left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal));
    let min = sorted[0];
    let max = sorted[sorted.len() - 1];
    let low = sorted[(sorted.len() as f64 * 0.02) as usize];
    let high = sorted[((sorted.len() as f64 * 0.98) as usize).min(sorted.len() - 1)];

    let (vmin, vmax) = if (high - low).abs() < f64::EPSILON {
        (min, max.max(min + 1.0))
    } else {
        (low, high)
    };

    let step = (vmax - vmin) / HISTOGRAM_BINS as f64;
    let mut histogram = vec![0u64; HISTOGRAM_BINS];
    for value in &finite {
        if *value < vmin || *value > vmax {
            continue;
        }
        let bin = (((value - vmin) / step) as usize).min(HISTOGRAM_BINS - 1);
        histogram[bin] += 1;
    }
    let edges = (0..=HISTOGRAM_BINS)
        .map(|bin| vmin + step * bin as f64)
        .collect();

    LayerStats {
        id: id.to_string(),
        vmin,
        vmax,
        suggested_cmap: suggested,
        min: Some(min),
        max: Some(max),
        mean: Some(mean),
        std: Some(variance.sqrt()),
        count,
        histogram,
        edges,
    }
}

/// Remove one layer file from the workspace's layer folders.
pub fn delete_layer(root: &Path, id: &str) -> Result<(), String> {
    let path = workspace::resolve(root, id)?;
    let relative = workspace::relative(root, &path);
    if !(relative.starts_with("data/raw/")
        || relative.starts_with("data/external/")
        || relative.starts_with("outputs/"))
    {
        return Err(format!("'{id}' is not a layer in this workspace"));
    }
    if !path.is_file() {
        return Err(format!("no layer '{id}'"));
    }
    std::fs::remove_file(&path).map_err(|e| format!("cannot delete '{id}': {e}"))
}

/// Store an uploaded raster under `data/raw`, validated as a readable TIFF.
pub fn store_upload(root: &Path, filename: &str, bytes: &[u8]) -> Result<String, String> {
    let name = Path::new(filename)
        .file_name()
        .map(|v| v.to_string_lossy().to_string())
        .unwrap_or_default();
    let lowered = name.to_ascii_lowercase();
    if name.is_empty() || !(lowered.ends_with(".tif") || lowered.ends_with(".tiff")) {
        return Err("a raster upload must be a .tif or .tiff file".to_string());
    }
    let target = root.join("data").join("raw").join(&name);
    if target.exists() {
        return Err(format!("'{name}' already exists in data/raw"));
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&target, bytes).map_err(|e| format!("cannot store '{name}': {e}"))?;
    if crate::raster::probe(&target).is_none() {
        let _ = std::fs::remove_file(&target);
        return Err(format!("'{name}' is not a readable GeoTIFF"));
    }
    Ok(workspace::relative(root, &target))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "engine-layers-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(root.join("outputs")).expect("workspace");
        root
    }

    #[test]
    fn a_name_picks_the_colormap_an_analyst_expects() {
        assert_eq!(suggested_cmap("outputs/ndvi_2023.tif"), "RdYlGn");
        assert_eq!(suggested_cmap("raw/slope_deg.tif"), "terrain");
        assert_eq!(suggested_cmap("raw/rainfall_mean.tif"), "Blues");
        assert_eq!(suggested_cmap("outputs/site_score.tif"), "viridis");
    }

    #[test]
    fn an_empty_workspace_has_no_layers() {
        let root = scratch("empty");
        let layers = scan(&root, [-0.1, -0.1, 0.1, 0.1], 32735);
        assert!(layers.is_empty());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn statistics_on_a_missing_layer_are_a_message() {
        let root = scratch("missing");
        let error = stats(&root, "outputs/nope.tif", None, None).expect_err("no such layer");
        assert!(error.contains("cannot open"), "{error}");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_written_geotiff_is_indexed_with_its_statistics() {
        use tiff::encoder::{colortype, TiffEncoder};

        let root = scratch("geotiff");
        let path = root.join("outputs").join("ndvi_2024.tif");
        {
            let file = std::fs::File::create(&path).expect("create");
            let mut encoder = TiffEncoder::new(file).expect("encoder");
            let pixels: Vec<u8> = (0..16u8).collect();
            encoder
                .write_image::<colortype::Gray8>(4, 4, &pixels)
                .expect("write");
        }

        let layers = scan(&root, [0.0, 0.0, 0.1, 0.1], 32631);
        assert_eq!(layers.len(), 1);
        assert_eq!(layers[0].name, "ndvi_2024");
        assert_eq!(layers[0].group, "output");
        assert_eq!(layers[0].width, 4);
        assert_eq!(layers[0].dtype, "uint8");
        assert_eq!(layers[0].suggested_cmap, "RdYlGn");

        let statistics = stats(&root, &layers[0].id, None, None).expect("stats");
        assert_eq!(statistics.count, 16);
        assert_eq!(statistics.min, Some(0.0));
        assert_eq!(statistics.max, Some(15.0));
        assert_eq!(statistics.histogram.len(), HISTOGRAM_BINS);

        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_path_outside_the_workspace_is_refused() {
        let root = scratch("outside");
        let error = stats(&root, "../../etc/passwd", None, None).expect_err("outside");
        assert!(error.contains("leaves the workspace"), "{error}");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn aoi_stats_restrict_the_samples_to_the_bbox() {
        use crate::raster::{write_geotiff_f32, GeoRef};

        let root = scratch("aoi");
        let georef = GeoRef {
            epsg: 4326,
            origin_x: 0.0,
            origin_y: 0.0,
            scale_x: 0.1,
            scale_y: 0.1,
            nodata: None,
        };
        // 4x4 grid: centres at lon 0.05..0.35, lat -0.05..-0.35.
        let values: Vec<f32> = (0..16).map(|i| i as f32).collect();
        write_geotiff_f32(&root.join("outputs/grid.tif"), 4, 4, &values, Some(&georef))
            .expect("write");

        let all = stats(&root, "outputs/grid.tif", None, None).expect("stats");
        assert_eq!(all.count, 16);

        // The western-southern quarter: cols 0..2, rows 0..2 -> pixels 0,1,4,5.
        let aoi = stats_with_aoi(
            &root,
            "outputs/grid.tif",
            None,
            None,
            Some([0.0, -0.2, 0.2, 0.0]),
        )
        .expect("aoi stats");
        assert_eq!(aoi.count, 4);
        assert_eq!(aoi.min, Some(0.0));
        assert_eq!(aoi.max, Some(5.0));

        std::fs::remove_dir_all(root).ok();
    }
}
