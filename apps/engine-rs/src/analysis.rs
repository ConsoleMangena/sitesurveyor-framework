//! Small, deterministic raster analyses over prepared suitability surfaces.
//!
//! Inputs are single-band GeoTIFFs with values in [0, 1]. The engine currently
//! does not read georeferencing or NoData tags, so callers must supply rasters
//! on the same grid and treat this as a screening result, not a survey finding.

use std::io::BufReader;
use std::path::Path;

use serde::Serialize;
use tiff::decoder::DecodingResult;
use tiff::encoder::{colortype, TiffEncoder};
use tiff::{decoder::Decoder, ColorType};

use crate::workspace;

const MAX_PIXELS: usize = 32_000_000;
pub const WATER_INPUTS: [&str; 7] = [
    "drainage_density",
    "landcover_infiltration",
    "lineament_density",
    "ndvi",
    "rainfall",
    "slope",
    "twi",
];

#[derive(Debug, Serialize)]
pub struct WaterRunResult {
    pub category: &'static str,
    pub output: String,
    pub width: u32,
    pub height: u32,
    pub valid_pixels: u64,
    pub min: f64,
    pub mean: f64,
    pub max: f64,
    pub weights: std::collections::BTreeMap<String, f64>,
    pub limitations: &'static str,
}

struct Raster {
    width: u32,
    height: u32,
    values: Vec<f64>,
}

fn samples(image: DecodingResult) -> Vec<f64> {
    match image {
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
    }
}

fn read_raster(path: &Path, label: &str) -> Result<Raster, String> {
    let file =
        std::fs::File::open(path).map_err(|error| format!("cannot open {label}: {error}"))?;
    let mut decoder = Decoder::new(BufReader::new(file))
        .map_err(|error| format!("{label} is not a readable TIFF: {error}"))?;
    if !matches!(decoder.colortype(), Ok(ColorType::Gray(_))) {
        return Err(format!("{label} must be a single-band grayscale GeoTIFF"));
    }
    let (width, height) = decoder
        .dimensions()
        .map_err(|error| format!("{label} has no raster dimensions: {error}"))?;
    let pixel_count = (width as usize)
        .checked_mul(height as usize)
        .ok_or_else(|| format!("{label} dimensions overflow"))?;
    if pixel_count == 0 || pixel_count > MAX_PIXELS {
        return Err(format!(
            "{label} has {pixel_count} pixels; accepted range is 1..={MAX_PIXELS}"
        ));
    }
    let values = samples(
        decoder
            .read_image()
            .map_err(|error| format!("cannot decode {label}: {error}"))?,
    );
    if values.len() != pixel_count {
        return Err(format!("{label} pixel count does not match its dimensions"));
    }
    for (index, value) in values.iter().enumerate() {
        if value.is_finite() && !(0.0..=1.0).contains(value) {
            return Err(format!(
                "{label} pixel {index} is {value}; suitability inputs must be in [0, 1]"
            ));
        }
    }
    Ok(Raster {
        width,
        height,
        values,
    })
}

fn weighted_overlay(
    rasters: &[(&str, Raster)],
    weights: &std::collections::BTreeMap<String, f64>,
) -> Result<(u32, u32, Vec<f32>), String> {
    let first = rasters
        .first()
        .ok_or_else(|| "no water suitability inputs supplied".to_string())?;
    let width = first.1.width;
    let height = first.1.height;
    if rasters
        .iter()
        .any(|(_, raster)| raster.width != width || raster.height != height)
    {
        return Err(
            "all water suitability rasters must have identical dimensions and grid alignment"
                .to_string(),
        );
    }
    let total: f64 = WATER_INPUTS
        .iter()
        .map(|name| weights.get(*name).copied().unwrap_or(0.0))
        .sum();
    if !total.is_finite() || total <= 0.0 {
        return Err("water suitability weights must have a positive finite total".to_string());
    }

    let mut output = Vec::with_capacity(first.1.values.len());
    for pixel in 0..first.1.values.len() {
        let mut score = 0.0;
        let mut valid = true;
        for (name, raster) in rasters {
            let value = raster.values[pixel];
            if !value.is_finite() {
                valid = false;
                break;
            }
            score += value * weights.get(*name).copied().unwrap_or(0.0);
        }
        output.push(if valid {
            (score / total) as f32
        } else {
            f32::NAN
        });
    }
    Ok((width, height, output))
}

/// Run the water weighted overlay using prepared suitability rasters.
pub fn run_water(
    root: &Path,
    inputs: &std::collections::BTreeMap<String, String>,
    weights: &std::collections::BTreeMap<String, f64>,
) -> Result<WaterRunResult, String> {
    for name in WATER_INPUTS {
        if !inputs.contains_key(name) {
            return Err(format!("missing water suitability input '{name}'"));
        }
        if !weights.contains_key(name) {
            return Err(format!("missing water suitability weight '{name}'"));
        }
    }

    let total: f64 = WATER_INPUTS.iter().map(|name| weights[*name]).sum();
    if !total.is_finite() || (total - 1.0).abs() > 0.1 {
        return Err(format!(
            "water weights must sum to approximately 1 (received {total:.3})"
        ));
    }
    if WATER_INPUTS
        .iter()
        .any(|name| !weights[*name].is_finite() || weights[*name] < 0.0)
    {
        return Err("water weights must be finite and non-negative".to_string());
    }

    let mut rasters = Vec::with_capacity(WATER_INPUTS.len());
    for name in WATER_INPUTS {
        let relative = &inputs[name];
        let path = workspace::resolve(root, relative)?;
        let safe_relative = workspace::relative(root, &path);
        if !(safe_relative.starts_with("data/raw/") || safe_relative.starts_with("data/external/"))
        {
            return Err(format!(
                "input '{name}' must be stored under data/raw or data/external"
            ));
        }
        rasters.push((name, read_raster(&path, name)?));
    }

    let (width, height, values) = weighted_overlay(&rasters, weights)?;
    let finite: Vec<f64> = values
        .iter()
        .filter(|value| value.is_finite())
        .map(|value| *value as f64)
        .collect();
    if finite.is_empty() {
        return Err("the input rasters have no pixels that are valid in every layer".to_string());
    }
    let min = finite.iter().copied().fold(f64::INFINITY, f64::min);
    let max = finite.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let mean = finite.iter().sum::<f64>() / finite.len() as f64;

    let output_dir = root.join("outputs");
    std::fs::create_dir_all(&output_dir)
        .map_err(|error| format!("cannot create output directory: {error}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| format!("system clock error: {error}"))?
        .as_millis();
    let filename = format!("water-suitability-{stamp}.tif");
    let output_path = output_dir.join(&filename);
    let file = std::fs::File::create(&output_path)
        .map_err(|error| format!("cannot create output raster: {error}"))?;
    TiffEncoder::new(file)
        .map_err(|error| format!("cannot encode output raster: {error}"))?
        .write_image::<colortype::Gray32Float>(width, height, &values)
        .map_err(|error| format!("cannot write output raster: {error}"))?;

    Ok(WaterRunResult {
        category: "water",
        output: format!("outputs/{filename}"),
        width,
        height,
        valid_pixels: finite.len() as u64,
        min,
        mean,
        max,
        weights: weights.clone(),
        limitations: "Exploratory weighted overlay of user-prepared 0-1 suitability rasters. Input CRS, geotransform, NoData tags, and grid alignment are not verified; do not treat as a groundwater prediction.",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn weighted_overlay_applies_weights_and_propagates_nodata() {
        let rasters = WATER_INPUTS
            .iter()
            .enumerate()
            .map(|(index, name)| {
                let value = if index == 0 { 1.0 } else { 0.0 };
                (
                    *name,
                    Raster {
                        width: 2,
                        height: 1,
                        values: vec![value, f64::NAN],
                    },
                )
            })
            .collect::<Vec<_>>();
        let weights = WATER_INPUTS
            .iter()
            .map(|name| {
                (
                    (*name).to_string(),
                    if *name == "drainage_density" {
                        0.4
                    } else {
                        0.1
                    },
                )
            })
            .collect::<std::collections::BTreeMap<_, _>>();
        let (width, height, output) = weighted_overlay(&rasters, &weights).expect("overlay");
        assert_eq!((width, height), (2, 1));
        assert!((output[0] - (0.4 / 1.0)).abs() < 1e-6);
        assert!(output[1].is_nan());
    }

    #[test]
    fn overlay_refuses_different_raster_dimensions() {
        let rasters = WATER_INPUTS
            .iter()
            .enumerate()
            .map(|(index, name)| {
                (
                    *name,
                    Raster {
                        width: if index == 0 { 2 } else { 1 },
                        height: 1,
                        values: vec![0.5],
                    },
                )
            })
            .collect::<Vec<_>>();
        let weights = WATER_INPUTS
            .iter()
            .map(|name| ((*name).to_string(), 1.0 / 7.0))
            .collect();
        let error = weighted_overlay(&rasters, &weights).expect_err("mismatched dimensions");
        assert!(error.contains("identical dimensions"));
    }

    #[test]
    fn water_run_writes_a_readable_weighted_geotiff() {
        use tiff::encoder::{colortype, TiffEncoder};

        let root = std::env::temp_dir().join(format!(
            "engine-water-e2e-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let input_dir = root.join("data/raw");
        std::fs::create_dir_all(&input_dir).expect("input directory");
        let mut inputs = std::collections::BTreeMap::new();
        for name in WATER_INPUTS {
            let relative = format!("data/raw/{name}.tif");
            let file = std::fs::File::create(root.join(&relative)).expect("input TIFF");
            TiffEncoder::new(file)
                .expect("input encoder")
                .write_image::<colortype::Gray32Float>(2, 1, &[0.25, 0.75])
                .expect("write input raster");
            inputs.insert(name.to_string(), relative);
        }
        let weights = WATER_INPUTS
            .iter()
            .map(|name| ((*name).to_string(), 1.0 / WATER_INPUTS.len() as f64))
            .collect::<std::collections::BTreeMap<_, _>>();

        let result = run_water(&root, &inputs, &weights).expect("water overlay");
        assert_eq!((result.width, result.height), (2, 1));
        assert_eq!(result.valid_pixels, 2);
        assert!((result.mean - 0.5).abs() < 1e-6);
        let output = read_raster(&root.join(&result.output), "output").expect("read output");
        assert!((output.values[0] - 0.25).abs() < 1e-6);
        assert!((output.values[1] - 0.75).abs() < 1e-6);
        std::fs::remove_dir_all(root).ok();
    }
}
