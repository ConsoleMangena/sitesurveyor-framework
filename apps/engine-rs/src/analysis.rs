//! Weighted-overlay analyses over prepared suitability surfaces.
//!
//! Every category in the catalogue (water, minerals, soil, hazard) is the
//! same shape: named single-band GeoTIFFs normalised to [0, 1] on one grid,
//! combined with the category's calibrated weights. This module is that one
//! computation, driven by the catalogue's input list rather than a
//! per-category copy. What it does *not* do, and says in every result:
//! verify CRS, geotransform or NoData beyond what the first input carries —
//! the output copies that georeferencing, and identical dimensions are the
//! only alignment check a screening overlay can honestly claim.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;

use crate::catalogue;
use crate::raster::{self, Raster};
use crate::workspace;

#[derive(Debug, Serialize)]
pub struct OverlayResult {
    pub category: String,
    pub output: String,
    pub width: u32,
    pub height: u32,
    pub valid_pixels: u64,
    pub min: f64,
    pub mean: f64,
    pub max: f64,
    pub weights: BTreeMap<String, f64>,
    pub limitations: String,
}

/// The water result the web client first grew against; kept as the shape,
/// now with the category filled in per run.
#[allow(dead_code)]
pub type WaterRunResult = OverlayResult;

fn limitations_for(category: &str) -> String {
    if category == "water" {
        "Exploratory weighted overlay of user-prepared 0-1 suitability rasters. Input CRS, geotransform, NoData tags, and grid alignment are not verified beyond identical dimensions and any georeferencing copied from the first input; do not treat as a groundwater prediction.".to_string()
    } else {
        format!(
            "Exploratory weighted overlay of user-prepared 0-1 '{category}' suitability rasters over the catalogue inputs ({}). Input CRS, geotransform, NoData tags, and grid alignment are not verified beyond identical dimensions and any georeferencing copied from the first input; do not treat as a survey finding.",
            catalogue::category_inputs(category).join(", ")
        )
    }
}

/// Run one category's weighted overlay from prepared rasters under
/// `data/raw` or `data/external`.
pub fn run_overlay(
    category: &str,
    root: &Path,
    inputs: &BTreeMap<String, String>,
    weights: &BTreeMap<String, f64>,
) -> Result<OverlayResult, String> {
    if !catalogue::CATEGORIES.contains(&category) {
        return Err(format!(
            "'{category}' is not a survey category; choose from {}",
            catalogue::CATEGORIES.join(", ")
        ));
    }
    let required = catalogue::category_inputs(category);
    for name in &required {
        if !inputs.contains_key(name) {
            return Err(format!("missing {category} suitability input '{name}'"));
        }
        if !weights.contains_key(name) {
            return Err(format!("missing {category} suitability weight '{name}'"));
        }
    }
    for name in weights.keys() {
        if !required.contains(name) {
            return Err(format!(
                "'{name}' is not a {category} input; choose from {}",
                required.join(", ")
            ));
        }
    }
    let total: f64 = required.iter().map(|name| weights[name]).sum();
    if !total.is_finite() || (total - 1.0).abs() > 0.1 {
        return Err(format!(
            "{category} weights must sum to approximately 1 (received {total:.3})"
        ));
    }
    if required
        .iter()
        .any(|name| !weights[name].is_finite() || weights[name] < 0.0)
    {
        return Err(format!(
            "{category} weights must be finite and non-negative"
        ));
    }

    let mut rasters: Vec<(String, Raster)> = Vec::with_capacity(required.len());
    for name in &required {
        let relative = &inputs[name];
        let path = workspace::resolve(root, relative)?;
        let safe_relative = workspace::relative(root, &path);
        if !(safe_relative.starts_with("data/raw/") || safe_relative.starts_with("data/external/"))
        {
            return Err(format!(
                "input '{name}' must be stored under data/raw or data/external"
            ));
        }
        let raster = raster::decode(&path).map_err(|e| format!("input '{name}': {e}"))?;
        if raster.bands.len() != 1 {
            // Multi-band inputs score on their first band only if that is
            // what the caller named; a named suitability surface is one band.
            if raster.bands[0]
                .iter()
                .any(|v| v.is_finite() && !(0.0..=1.0).contains(v))
            {
                return Err(format!(
                    "input '{name}' first-band pixels must be in [0, 1]"
                ));
            }
        } else if raster.bands[0]
            .iter()
            .any(|v| v.is_finite() && !(0.0..=1.0).contains(v))
        {
            return Err(format!("input '{name}' pixels must be in [0, 1]"));
        }
        rasters.push((name.clone(), raster));
    }

    let (width, height, values) = weighted_overlay_named(category, &required, &rasters, weights)?;
    let finite: Vec<f64> = values
        .iter()
        .filter(|v| v.is_finite())
        .map(|v| *v as f64)
        .collect();
    if finite.is_empty() {
        return Err("the input rasters have no pixels that are valid in every layer".to_string());
    }
    let min = finite.iter().copied().fold(f64::INFINITY, f64::min);
    let max = finite.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let mean = finite.iter().sum::<f64>() / finite.len() as f64;

    let output_dir = root.join("outputs");
    std::fs::create_dir_all(&output_dir)
        .map_err(|e| format!("cannot create output directory: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let filename = format!("{category}-suitability-{stamp}.tif");
    let output_path = output_dir.join(&filename);
    // The first input's georeferencing is the overlay's: every input was
    // required onto the same grid, so its tags describe the result too.
    let georef = rasters.first().and_then(|(_, r)| r.georef.clone());
    raster::write_geotiff_f32(&output_path, width, height, &values, georef.as_ref())
        .map_err(|e| format!("cannot write output raster: {e}"))?;

    Ok(OverlayResult {
        category: category.to_string(),
        output: format!("outputs/{filename}"),
        width,
        height,
        valid_pixels: finite.len() as u64,
        min,
        mean,
        max,
        weights: weights.clone(),
        limitations: limitations_for(category),
    })
}

fn weighted_overlay_named(
    _category: &str,
    inputs: &[String],
    rasters: &[(String, Raster)],
    weights: &BTreeMap<String, f64>,
) -> Result<(u32, u32, Vec<f32>), String> {
    // The category-named wrapper exists so the dimension error and the
    // limitations text can name the category without threading it here.
    let first = rasters
        .first()
        .ok_or_else(|| "no suitability inputs supplied".to_string())?;
    let width = first.1.width;
    let height = first.1.height;
    if rasters
        .iter()
        .any(|(_, r)| r.width != width || r.height != height)
    {
        return Err(format!(
            "all suitability rasters must have identical dimensions and grid alignment (category {_category})"
        ));
    }
    let total: f64 = inputs
        .iter()
        .map(|n| weights.get(n).copied().unwrap_or(0.0))
        .sum();
    if !total.is_finite() || total <= 0.0 {
        return Err("suitability weights must have a positive finite total".to_string());
    }
    let mut output = Vec::with_capacity(first.1.bands[0].len());
    for pixel in 0..first.1.bands[0].len() {
        let mut score = 0.0;
        let mut valid = true;
        for (name, raster) in rasters {
            let value = raster.bands[0][pixel];
            if raster.is_nodata(value) {
                valid = false;
                break;
            }
            score += value * weights.get(name).copied().unwrap_or(0.0);
        }
        output.push(if valid {
            (score / total) as f32
        } else {
            f32::NAN
        });
    }
    Ok((width, height, output))
}

/// Backwards-compatible water entry point (the client's first analysis).
#[allow(dead_code)]
pub fn run_water(
    root: &Path,
    inputs: &BTreeMap<String, String>,
    weights: &BTreeMap<String, f64>,
) -> Result<WaterRunResult, String> {
    run_overlay("water", root, inputs, weights)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::{decode, write_geotiff_f32, GeoRef};

    fn raster(width: u32, height: u32, values: Vec<f64>) -> Raster {
        Raster {
            width,
            height,
            bands: vec![values],
            band_names: vec!["1".to_string()],
            georef: None,
        }
    }

    #[test]
    fn weighted_overlay_applies_weights_and_propagates_nodata() {
        let inputs: Vec<String> = catalogue::category_inputs("water");
        let rasters = inputs
            .iter()
            .enumerate()
            .map(|(index, name)| {
                let value = if index == 0 { 1.0 } else { 0.0 };
                (name.clone(), raster(2, 1, vec![value, f64::NAN]))
            })
            .collect::<Vec<_>>();
        let weights = inputs
            .iter()
            .map(|name| {
                (
                    name.clone(),
                    if name == "drainage_density" { 0.4 } else { 0.1 },
                )
            })
            .collect::<BTreeMap<_, _>>();
        let (width, height, output) =
            weighted_overlay_named("water", &inputs, &rasters, &weights).expect("overlay");
        assert_eq!((width, height), (2, 1));
        assert!((output[0] - 0.4).abs() < 1e-6);
        assert!(output[1].is_nan());
    }

    #[test]
    fn overlay_refuses_different_raster_dimensions() {
        let inputs: Vec<String> = catalogue::category_inputs("water");
        let rasters = inputs
            .iter()
            .enumerate()
            .map(|(index, name)| {
                (
                    name.clone(),
                    raster(if index == 0 { 2 } else { 1 }, 1, vec![0.5]),
                )
            })
            .collect::<Vec<_>>();
        let weights = inputs
            .iter()
            .map(|n| (n.clone(), 1.0 / 7.0))
            .collect::<BTreeMap<_, _>>();
        let error =
            weighted_overlay_named("water", &inputs, &rasters, &weights).expect_err("mismatched");
        assert!(error.contains("identical dimensions"), "{error}");
    }

    #[test]
    fn water_run_writes_a_readable_weighted_geotiff() {
        let root = std::env::temp_dir().join(format!(
            "engine-water-e2e-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let input_dir = root.join("data/raw");
        std::fs::create_dir_all(&input_dir).expect("input directory");
        let georef = GeoRef {
            epsg: 32735,
            origin_x: 500_000.0,
            origin_y: -2_000_000.0,
            scale_x: 30.0,
            scale_y: 30.0,
            nodata: Some(f64::NAN),
        };
        let mut inputs = BTreeMap::new();
        for name in catalogue::category_inputs("water") {
            let relative = format!("data/raw/{name}.tif");
            write_geotiff_f32(&root.join(&relative), 2, 1, &[0.25, 0.75], Some(&georef))
                .expect("write input");
            inputs.insert(name.to_string(), relative);
        }
        let weights = catalogue::category_inputs("water")
            .iter()
            .map(|name| (name.clone(), 1.0 / 7.0))
            .collect::<BTreeMap<_, _>>();
        let result = run_water(&root, &inputs, &weights).expect("water overlay");
        assert_eq!(result.category, "water");
        assert_eq!((result.width, result.height), (2, 1));
        assert_eq!(result.valid_pixels, 2);
        assert!((result.mean - 0.5).abs() < 1e-6);
        let output = decode(&root.join(&result.output)).expect("read output");
        assert!((output.bands[0][0] - 0.25).abs() < 1e-6);
        assert_eq!(output.georef.expect("georef copied").epsg, 32735);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_non_water_category_runs_from_the_same_catalogue() {
        let root = std::env::temp_dir().join(format!("engine-soil-e2e-{}", std::process::id()));
        let input_dir = root.join("data/raw");
        std::fs::create_dir_all(&input_dir).expect("input directory");
        let soil_inputs = catalogue::category_inputs("soil");
        let mut inputs = BTreeMap::new();
        for name in &soil_inputs {
            let relative = format!("data/raw/{name}.tif");
            write_geotiff_f32(&root.join(&relative), 1, 1, &[1.0], None).expect("write");
            inputs.insert(name.clone(), relative);
        }
        let weights = soil_inputs
            .iter()
            .map(|n| (n.clone(), 1.0 / soil_inputs.len() as f64))
            .collect::<BTreeMap<_, _>>();
        let result = run_overlay("soil", &root, &inputs, &weights).expect("soil overlay");
        assert_eq!(result.category, "soil");
        assert!(
            result.output.starts_with("outputs/soil-suitability-"),
            "{}",
            result.output
        );
        assert!(result.limitations.contains("soil"));
        std::fs::remove_dir_all(root).ok();
    }
}
