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
//!
//! [`run_overlay`] scores surfaces an operator prepared by hand. [`run_method`]
//! is the same arithmetic one step earlier: a ready-made method's criteria are
//! *derived* from the layers the workspace holds (slope from a DEM, NDVI from an
//! optical index), weighted by the method's own calibration, and then cut by its
//! constraints, writing the surface and a sidecar that says exactly how it was
//! made. Both write one float32 GeoTIFF under `outputs/` and neither verifies a
//! CRS.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;
use serde_json::json;

use crate::align::{self, Grid, Knob};
use crate::api::layers::{self, LayerInfo};
use crate::catalogue;
use crate::criteria::{self, CriterionSpec};
use crate::methods::{self, Method};
use crate::raster::{self, Raster};
use crate::state;
use crate::uncertainty;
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

/// The scene classification fetched beside an optical band, when it is there.
fn cloud_mask_beside(root: &Path, relative: &str) -> Option<std::path::PathBuf> {
    let path = root.join(relative);
    let candidate = path.parent()?.join("optical_mask.tif");
    candidate.is_file().then_some(candidate)
}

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

/// What one criterion had to say about the ground that survived the
/// constraints: the weight it carried, and the surface it contributed.
#[derive(Debug, Serialize)]
pub struct CriterionSummary {
    pub key: String,
    pub function: String,
    pub params: BTreeMap<String, f64>,
    pub weight: f64,
    pub min: f64,
    pub mean: f64,
    pub max: f64,
}

/// The score surface, in numbers: `scored` pixels survived, `excluded` were cut
/// by a constraint, and `absent` had a hole in at least one criterion, so they
/// carry no score at all. The three always add up to the grid, which is what
/// makes an unpainted patch of the map visible instead of merely missing.
#[derive(Debug, Serialize)]
pub struct ScoreSummary {
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    pub scored: usize,
    pub excluded: usize,
    pub absent: usize,
}

/// How far the score moved across the fixed family of weight perturbations: the
/// band's own min, max and mean over the pixels that carry one, and how many
/// weight sets it was computed over (2n+2 for an n-criterion method).
///
/// This is not a confidence interval and has no probability behind it — see
/// [`run_method_with_spread`] for what it does and does not say.
#[derive(Debug, Serialize)]
pub struct SpreadSummary {
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    pub perturbed: usize,
}

/// One method run: the files it wrote and what it computed, so a caller can log
/// the provenance without opening the sidecar.
#[derive(Debug, Serialize)]
pub struct MethodResult {
    pub output: String,
    pub method_id: String,
    pub method_version: String,
    pub sidecar: String,
    pub scores: ScoreSummary,
    pub criteria: Vec<CriterionSummary>,
    pub constraints: Vec<String>,
    pub limitations: String,
    /// The weights-sensitivity band written beside the surface, when the run was
    /// asked for one. `None` is the ordinary run, and means no file was written.
    pub spread_output: Option<String>,
    pub spread: Option<SpreadSummary>,
}

/// Run one ready-made method over the workspace's layers.
///
/// Each criterion is derived from the layer for it (`inputs[key]`, or — when the
/// caller named none — the same filename-level lookup `methods::plan` promised),
/// the derived surfaces are weighted, and a pixel survives only if every
/// constraint keeps it. NoData is contagion, not zero: a pixel missing from any
/// criterion scores nothing at all, because a partly-evidenced score is a claim.
///
/// Writes `outputs/<domain>-<slug>-<stamp>.tif` plus the sibling `.json` sidecar
/// naming the method, its version, the cell size, the weights, the per-criterion
/// summaries, the constraints applied, the limitations and the score summary.
///
/// This is the spread-off entry point: [`run_method_with_spread`] with
/// `want_spread` false, which is what an ordinary run is. Same signature, same
/// files, same sidecar as before the band existed.
pub fn run_method(
    method: &Method,
    root: &Path,
    inputs: &BTreeMap<String, String>,
    cell_m: f64,
) -> Result<MethodResult, String> {
    run_method_with_spread(method, root, inputs, cell_m, false)
}

/// [`run_method`], with the option of a weights-sensitivity band beside the
/// score surface.
///
/// The surface is computed exactly as `run_method` computes it; `want_spread`
/// only adds a second file. The band is the population standard deviation, per
/// pixel, of the weighted mean across a fixed family of weight perturbations —
/// each criterion's weight ×1.1 then ×0.9 in turn, every weight ×1.05 then
/// ×0.95, fourteen sets for a six-criterion method (see
/// [`crate::uncertainty`]) — written to `outputs/<stem>_spread.tif` on the same
/// grid and with the same georeferencing as the score.
///
/// What the band says, plainly: how far the answer moves when the calibration is
/// nudged. It is not a confidence interval, carries no probability, and does not
/// know whether the weights were right — a method whose weights are wrong in a
/// way no tenth-nudge reaches still has a narrow band. The constraints are
/// deliberately not applied to it: it describes the weights, so an excluded
/// pixel still has an answer to "how far would this calibration move me", where
/// its score is blank. A pixel with no evidence in any criterion is NaN there
/// too, because a spread over missing evidence is not a spread.
pub fn run_method_with_spread(
    method: &Method,
    root: &Path,
    inputs: &BTreeMap<String, String>,
    cell_m: f64,
    want_spread: bool,
) -> Result<MethodResult, String> {
    let mut cache: BTreeMap<String, Raster> = BTreeMap::new();
    let mut index: Option<Vec<LayerInfo>> = None;

    // 1. Derive every criterion. Decoding is cached by path, so a method that
    //    reads one DEM three ways (hazard does) reads the file once.
    let mut derived: Vec<(&CriterionSpec, Raster)> = Vec::with_capacity(method.criteria.len());
    // Which criteria a scene mask thinned out, for the sidecar: a score over
    // half a scene should say so.
    let mut masked: Vec<String> = Vec::new();
    // The provenance the sidecar can actually stand behind: which file each
    // criterion and each mask was read from, as the request named it.
    let mut read: BTreeMap<String, String> = BTreeMap::new();
    for spec in &method.criteria {
        let relative = input_for(method, spec, "criterion", inputs, root, &mut index)?;
        let source = cached(&mut cache, root, &spec.key, &relative)?;
        let mut criterion = criteria::derive(spec, source, cell_m)?;
        // An optical criterion was fetched beside the scene's own classification
        // band: cloud, cloud shadow and snow are not measurements of the ground,
        // so the pixels they cover become NaN here rather than boosting a score.
        if let Some(mask_path) = cloud_mask_beside(root, &relative) {
            let classes = raster::decode(&mask_path)?;
            let classes = match (Grid::from_raster(&criterion), Grid::from_raster(&classes)) {
                (Ok(target), Ok(source)) if !align::same_grid(&source, &target) => {
                    align::resample(&classes, &target, Knob::Nearest)?
                }
                _ => classes,
            };
            criterion = crate::mask::apply(&criterion, &classes)?;
            masked.push(spec.key.clone());
        }
        derived.push((spec, criterion));
        read.insert(spec.key.clone(), relative);
    }
    // A fetch brings back what each coverage publishes at — Sentinel-2 and
    // WorldCover at 10 m, Copernicus DEM at 30 m — so the criteria rarely share
    // a grid. The first criterion that carries one is the grid the surface is
    // computed on, and the others are resampled onto it: bilinear, because a
    // criterion is a continuous score. A raster with no georeferencing has no
    // grid to resample from, and falls back to the dimension check below.
    let target: Option<Grid> = derived
        .iter()
        .find_map(|(_, raster)| Grid::from_raster(raster).ok());
    let mut resampled: Vec<String> = Vec::new();
    // Masks are listed apart: they are placed by nearest, and a reader who
    // wants to know whether a class was blended should not have to guess which
    // list a key came from.
    let mut resampled_masks: Vec<String> = Vec::new();
    if let Some(grid) = target.as_ref() {
        for (spec, raster) in derived.iter_mut() {
            let source = match Grid::from_raster(raster) {
                Ok(source) => source,
                Err(_) => continue,
            };
            if align::same_grid(&source, grid) {
                continue;
            }
            *raster = align::resample(raster, grid, Knob::Bilinear)
                .map_err(|error| format!("criterion '{}': {error}", spec.key))?;
            resampled.push(spec.key.clone());
        }
    }
    let Some(first) = derived.first() else {
        return Err(format!("{} has no criteria to run", method.id));
    };
    let (width, height) = (first.1.width, first.1.height);
    let first_key = first.0.key.clone();
    for (spec, raster) in &derived {
        // A raster the engine could not resample is still refused by name: two
        // different shapes cannot be added, and guessing one is worse.
        if raster.width != width || raster.height != height {
            return Err(format!(
                "criterion '{first_key}' is {width}×{height} but criterion '{}' is {}×{}: every criterion must be derived on the same grid (one of them carries no georeferencing, so it cannot be resampled)",
                spec.key, raster.width, raster.height
            ));
        }
    }

    // 2. Weighted sum, strict on missing evidence.
    let total: f64 = method.weights.values().sum();
    if !total.is_finite() || total <= 0.0 {
        return Err(format!(
            "{}: weights must have a positive finite total",
            method.id
        ));
    }
    let mut weights: Vec<f64> = Vec::with_capacity(derived.len());
    for (spec, _) in &derived {
        let weight = method.weights.get(&spec.key).copied().ok_or_else(|| {
            format!(
                "{}: criterion '{}' carries no weight; the method is not calibrated for it",
                method.id, spec.key
            )
        })?;
        weights.push(weight);
    }
    let pixels = width as usize * height as usize;
    let mut scores: Vec<f64> = Vec::with_capacity(pixels);
    for pixel in 0..pixels {
        let mut score = 0.0;
        let mut evidenced = true;
        for ((_, raster), weight) in derived.iter().zip(&weights) {
            let value = raster.bands[0][pixel];
            if !value.is_finite() {
                evidenced = false;
                break;
            }
            score += value * weight;
        }
        scores.push(if evidenced { score / total } else { f64::NAN });
    }

    // 3. Constraints: a pixel survives only if all of them keep it.
    let mut keep = vec![true; pixels];
    let mut applied: Vec<String> = Vec::with_capacity(method.constraints.len());
    for spec in &method.constraints {
        let relative = input_for(method, spec, "constraint", inputs, root, &mut index)?;
        let source_mask = cached(&mut cache, root, &spec.key, &relative)?;
        read.insert(spec.key.clone(), relative);
        // A mask is categorical: land-cover class 30 is not class 29.5, so it is
        // put on the score's grid by nearest and never blended.
        let mut aligned_mask: Option<Raster> = None;
        if let Some(grid) = target.as_ref() {
            if let Ok(source) = Grid::from_raster(source_mask) {
                if !align::same_grid(&source, grid) {
                    aligned_mask = Some(
                        align::resample(source_mask, grid, Knob::Nearest)
                            .map_err(|error| format!("constraint '{}': {error}", spec.key))?,
                    );
                    resampled_masks.push(spec.key.clone());
                }
            }
        }
        let mask_raster: &Raster = aligned_mask.as_ref().unwrap_or(source_mask);
        if mask_raster.width != width || mask_raster.height != height {
            return Err(format!(
                "constraint '{}' is {}×{} but the criteria are {width}×{height}: a mask must be on the same grid as the score",
                spec.key, mask_raster.width, mask_raster.height
            ));
        }
        let mask = criteria::keep_mask(spec, mask_raster)?;
        for (kept, keep_pixel) in keep.iter_mut().zip(&mask) {
            *kept = *kept && *keep_pixel;
        }
        applied.push(spec.key.clone());
    }

    let mut values = vec![f32::NAN; pixels];
    let mut scored = 0usize;
    let mut excluded = 0usize;
    for (pixel, score) in scores.iter().enumerate() {
        if !score.is_finite() {
            continue;
        }
        if !keep[pixel] {
            excluded += 1;
            continue;
        }
        values[pixel] = *score as f32;
        scored += 1;
    }
    if scored == 0 {
        return Err(format!(
            "{} scores no pixels: every pixel is either absent from a criterion or excluded by {}",
            method.id,
            if applied.is_empty() {
                "no evidence".to_string()
            } else {
                applied.join(", ")
            }
        ));
    }
    let (min, mean, max) = summary(
        values
            .iter()
            .map(|value| f64::from(*value))
            .filter(|value| value.is_finite()),
    );
    let scores_summary = ScoreSummary {
        min,
        max,
        mean,
        scored,
        excluded,
        absent: pixels - scored - excluded,
    };

    // What each criterion said about the ground that survived, not about the
    // whole AOI: the latter would credit a criterion for places it never scored.
    let mut criteria_summaries: Vec<CriterionSummary> = Vec::with_capacity(derived.len());
    for ((spec, raster), weight) in derived.iter().zip(&weights) {
        let statistics = summary(raster.bands[0].iter().enumerate().filter_map(
            |(pixel, value)| {
                if values[pixel].is_finite() && value.is_finite() {
                    Some(*value)
                } else {
                    None
                }
            },
        ));
        criteria_summaries.push(CriterionSummary {
            key: spec.key.clone(),
            function: spec.function.clone(),
            params: spec.params.clone(),
            weight: *weight,
            min: statistics.0,
            mean: statistics.1,
            max: statistics.2,
        });
    }

    // The first criterion's georeferencing is the result's: every criterion was
    // required onto that grid, and that is the only alignment claim made here.
    // Captured before the band, because taking the bands below leaves these
    // rasters as empty shells whose georeferencing still stands.
    let georef = derived
        .first()
        .and_then(|(_, raster)| raster.georef.clone());

    // 4. The band, when it was asked for: the same derived criteria and the same
    //    calibration the score used, so the two files describe one computation.
    //    The constraints are left out on purpose — they say where a survey may
    //    go, not how far the weights move a number — which keeps the band a
    //    statement about the calibration alone.
    let mut spread_band: Option<Vec<f32>> = None;
    let mut spread_summary: Option<SpreadSummary> = None;
    if want_spread {
        let criteria_values = take_criteria_values(&mut derived);
        let criteria_count = criteria_values.len();
        let band = uncertainty::spread(&criteria_values, &weights, total);
        // A band on the wrong grid would be drawn as if it belonged to this
        // surface; the run refuses instead of letting it happen.
        if band.len() != pixels {
            return Err(format!(
                "{}: the weights spread is not defined on this grid ({pixels} pixels); the criteria and the score disagree in length",
                method.id
            ));
        }
        let (min, mean, max) = summary(band.iter().copied().filter(|value| value.is_finite()));
        spread_band = Some(band.iter().map(|value| *value as f32).collect());
        spread_summary = Some(SpreadSummary {
            min,
            max,
            mean,
            perturbed: uncertainty::weight_set_count(criteria_count),
        });
    }

    // 5. The surface, and the note that says how it was made.
    let output_dir = root.join("outputs");
    std::fs::create_dir_all(&output_dir)
        .map_err(|error| format!("cannot create output directory: {error}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0);
    let stem = format!("{}-{stamp}", file_stem(method));
    let filename = format!("{stem}.tif");
    let output = format!("outputs/{filename}");
    raster::write_geotiff_f32(
        &output_dir.join(&filename),
        width,
        height,
        &values,
        georef.as_ref(),
    )
    .map_err(|error| format!("cannot write output raster: {error}"))?;

    // The band sits beside the surface under a name that says which run it
    // belongs to, on the same grid and with the same georeferencing: two files
    // that can be drawn on top of each other are the point of writing it at all.
    let spread_output = match spread_band.as_ref() {
        Some(band) => {
            let spread_filename = format!("{stem}_spread.tif");
            raster::write_geotiff_f32(
                &output_dir.join(&spread_filename),
                width,
                height,
                band,
                georef.as_ref(),
            )
            .map_err(|error| format!("cannot write the spread raster: {error}"))?;
            Some(format!("outputs/{spread_filename}"))
        }
        None => None,
    };

    let sidecar = format!("outputs/{stem}.json");
    // What a run cannot promise, said where the surface is read rather than
    // only in the method file: nothing here checked the inputs against each
    // other beyond their dimensions.
    let alignment = if resampled.is_empty() && resampled_masks.is_empty() {
        "Every input arrived on the same grid as the first criterion; nothing was resampled."
            .to_string()
    } else {
        format!(
            "Placed on the first criterion's grid: criteria by bilinear ({}) and masks by nearest ({}). A resample is an interpolation between source pixels, not a measurement of them; nearest placement is what keeps a land-cover class from being averaged into a class that does not exist.",
            if resampled.is_empty() {
                "none".to_string()
            } else {
                resampled.join(", ")
            },
            if resampled_masks.is_empty() {
                "none".to_string()
            } else {
                resampled_masks.join(", ")
            }
        )
    };
    let masking = if masked.is_empty() {
        String::new()
    } else {
        format!(
            " Cloud, cloud shadow and snow were removed by the scene's own classification before scoring ({}); a pixel masked out is not a low score, it is no measurement.",
            masked.join(", ")
        )
    };
    let limitations = format!(
        "{} {} The cell size used for the terrain maths is the engine's configuration ({cell_m} m), not the file's own.{}{}",
        method.limitations.trim_end(),
        alignment,
        masking,
        spread_note(&spread_output, &spread_summary)
    );
    let mut note = json!({
        "method": {
            "id": method.id,
            "version": method.version,
            "domain": method.domain,
            "title": method.title,
        },
        "created": chrono::Utc::now().to_rfc3339(),
        "output": output,
        "grid": { "width": width, "height": height, "cell_m": cell_m },
        // Re-deriving the surface needs the inputs, not just the method: a
        // sidecar that cannot name them documents a number nobody can reproduce.
        "inputs": read,
        "weights": method.weights,
        "criteria": criteria_summaries
            .iter()
            .map(|criterion| json!({
                "key": criterion.key,
                "fn": criterion.function,
                "params": criterion.params,
                "weight": criterion.weight,
                "min": criterion.min,
                "mean": criterion.mean,
                "max": criterion.max,
            }))
            .collect::<Vec<_>>(),
        "constraints": applied,
        "resampled": resampled,
        "resampled_masks": resampled_masks,
        "masked": masked,
        "scores": {
            "min": scores_summary.min,
            "max": scores_summary.max,
            "mean": scores_summary.mean,
            "scored": scores_summary.scored,
            "excluded": scores_summary.excluded,
            "absent": scores_summary.absent,
        },
        "needs": method.needs,
        "limitations": limitations,
        "review": method.review,
    });
    // Only a run that wrote a band says it wrote one: the ordinary run's sidecar
    // keeps the keys it always had, so nothing downstream has to learn `null`.
    if let (Some(band), Some(spread)) = (&spread_output, &spread_summary) {
        if let Some(object) = note.as_object_mut() {
            object.insert("spread_output".to_string(), json!(band));
            object.insert(
                "spread".to_string(),
                json!({
                    "kind": "weights_sensitivity",
                    "note": "How far this pixel's weighted mean moves when the calibration is nudged: the population standard deviation across the fixed weight sets (each criterion's weight x1.1 then x0.9 in turn, every weight x1.05 then x0.95), each divided by its own sum. A weights-sensitivity band, not a confidence interval, and no probability behind it. NaN where a criterion has no evidence; the constraints are not applied.",
                    "perturbed": spread.perturbed,
                    "min": spread.min,
                    "max": spread.max,
                    "mean": spread.mean,
                }),
            );
        }
    }
    state::write_json(&root.join(&sidecar), &note)
        .map_err(|error| format!("cannot write the sidecar: {error}"))?;

    Ok(MethodResult {
        output,
        method_id: method.id.clone(),
        method_version: method.version.clone(),
        sidecar,
        scores: scores_summary,
        criteria: criteria_summaries,
        constraints: applied,
        limitations,
        spread_output,
        spread: spread_summary,
    })
}

/// The criteria's pixel arrays, taken out of the derived rasters instead of
/// copied.
///
/// [`uncertainty::spread`] takes owned arrays, and at the pixel cap a
/// six-criterion method already carries about 1.5 GB of them: a copy is the
/// difference between a run and an allocation abort. Taking is free because the
/// caller is done with these bands — their summaries are computed, and the
/// georeferencing that outlives them is a field of its own.
fn take_criteria_values(derived: &mut [(&CriterionSpec, Raster)]) -> Vec<Vec<f64>> {
    derived
        .iter_mut()
        .map(|(_, raster)| std::mem::take(&mut raster.bands[0]))
        .collect()
}

/// The sentence a run that wrote a band appends to its limitations, and an empty
/// string for a run that did not — so the ordinary run's wording is untouched.
///
/// It says the plain thing first ("not a confidence interval") because the name
/// invites the mistake: a surveyor who reads this file as an error bar will size
/// a decision on a number that only ever described the weights.
fn spread_note(output: &Option<String>, spread: &Option<SpreadSummary>) -> String {
    match (output, spread) {
        (Some(output), Some(spread)) => format!(
            " The band written beside the surface ({output}) is a weights-sensitivity band, not a confidence interval: it is the population standard deviation of this pixel's weighted mean across {} fixed perturbations of the calibration — each criterion's weight raised by a tenth in turn, then lowered by a tenth in turn, then every weight raised and lowered by a twentieth — with every set divided by its own sum. It moves with the calibration, not with the ground, carries no probability, and applies none of the constraints; where a criterion has no evidence the band is NaN.",
            spread.perturbed
        ),
        _ => String::new(),
    }
}

/// The output stem: `<domain>-<slug>`, the slug being the method id with its dots
/// turned into dashes. A shipped id already begins with its domain, so the
/// prefix is only added when it does not — the file is never
/// `minerals-minerals-…`.
fn file_stem(method: &Method) -> String {
    let slug = method.id.replace('.', "-");
    if slug.starts_with(&format!("{}-", method.domain)) {
        slug
    } else {
        format!("{}-{slug}", method.domain)
    }
}

/// min/mean/max of the values a caller offers, or NaN for an empty surface.
fn summary(values: impl Iterator<Item = f64>) -> (f64, f64, f64) {
    let mut min = f64::INFINITY;
    let mut max = f64::NEG_INFINITY;
    let mut sum = 0.0;
    let mut count = 0usize;
    for value in values {
        min = min.min(value);
        max = max.max(value);
        sum += value;
        count += 1;
    }
    if count == 0 {
        return (f64::NAN, f64::NAN, f64::NAN);
    }
    (min, sum / count as f64, max)
}

/// The workspace path of one criterion's or constraint's layer.
///
/// A caller that named the input wins. One that did not gets the same
/// filename-level lookup `methods::plan` promised — the two must not disagree
/// about which file is the DEM — and an input nobody can find is a refusal that
/// names it, never a run on a substituted layer.
fn input_for(
    method: &Method,
    spec: &CriterionSpec,
    kind: &str,
    inputs: &BTreeMap<String, String>,
    root: &Path,
    index: &mut Option<Vec<LayerInfo>>,
) -> Result<String, String> {
    if let Some(relative) = inputs.get(&spec.key) {
        return Ok(relative.clone());
    }
    let scanned = index.get_or_insert_with(|| {
        // Filenames only: the AOI bounds and CRS the index reports are not read
        // here, and nothing in this module claims they describe the layers.
        layers::scan(root, [0.0, 0.0, 0.0, 0.0], 4326)
    });
    methods::find_layer(scanned, spec).ok_or_else(|| {
        format!(
            "{}: no {kind} input '{}' ({}); name one in the request or put a layer for it in data/raw or data/external",
            method.id, spec.key, spec.source
        )
    })
}

/// Decode a workspace raster once, under the same containment rule as
/// `run_overlay`: inputs live in `data/raw` or `data/external`, and nowhere else.
fn cached<'a>(
    cache: &'a mut BTreeMap<String, Raster>,
    root: &Path,
    key: &str,
    relative: &str,
) -> Result<&'a Raster, String> {
    if !cache.contains_key(relative) {
        let path = workspace::resolve(root, relative)?;
        let safe = workspace::relative(root, &path);
        if !(safe.starts_with("data/raw/") || safe.starts_with("data/external/")) {
            return Err(format!(
                "input '{key}' must be stored under data/raw or data/external"
            ));
        }
        let decoded = raster::decode(&path).map_err(|error| format!("input '{key}': {error}"))?;
        cache.insert(relative.to_string(), decoded);
    }
    Ok(&cache[relative])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    use crate::criteria::Direction;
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

    fn scratch(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "engine-method-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&root).expect("workspace");
        root
    }

    fn params(pairs: &[(&str, f64)]) -> BTreeMap<String, f64> {
        pairs
            .iter()
            .map(|(name, value)| (name.to_string(), *value))
            .collect()
    }

    fn criterion(
        key: &str,
        source: &str,
        function: &str,
        params: BTreeMap<String, f64>,
        classes: Vec<i64>,
    ) -> CriterionSpec {
        CriterionSpec {
            key: key.to_string(),
            source: source.to_string(),
            function: function.to_string(),
            direction: Direction::Benefit,
            params,
            classes,
            excludes: Vec::new(),
            match_key: false,
        }
    }

    /// Two optical criteria on one grid and one land-cover mask: the smallest
    /// method that still exercises weighting, NoData and exclusion.
    fn test_method() -> Method {
        Method {
            id: "minerals.orogenic-gold".to_string(),
            version: "1.0.0".to_string(),
            domain: "minerals".to_string(),
            title: "Test method".to_string(),
            summary: "Two criteria, one mask.".to_string(),
            criteria: vec![
                criterion(
                    "iron_oxide",
                    "optical",
                    "linear",
                    params(&[("min", 0.0), ("max", 1.0)]),
                    Vec::new(),
                ),
                criterion(
                    "ferrous_mafic",
                    "optical",
                    "linear",
                    params(&[("min", 0.0), ("max", 1.0)]),
                    Vec::new(),
                ),
            ],
            // `keep_mask` keeps what it names, so an exclusion lists the
            // classes that survive it: 10 (tree cover) yes, 80 (water) no.
            constraints: vec![criterion(
                "open_water",
                "landcover",
                "class",
                BTreeMap::new(),
                vec![10],
            )],
            weights: BTreeMap::from([
                ("iron_oxide".to_string(), 0.75),
                ("ferrous_mafic".to_string(), 0.25),
            ]),
            needs: json!({}),
            limitations: "Scores the test grid and nothing else.".to_string(),
            review: "field_verification_required".to_string(),
        }
    }

    /// A 3×3 AOI where one criterion is missing a pixel and one corner is open
    /// water, written the way a workspace holds its layers.
    fn write_method_inputs(root: &Path) {
        std::fs::create_dir_all(root.join("data/raw")).expect("input directory");
        let alpha = [1.0, 1.0, 0.5, 0.5, 0.25, 0.75, 0.0, 1.0, 0.5];
        let beta = [1.0, 0.5, f64::NAN, 0.5, 0.75, 0.25, 1.0, 0.0, 0.5];
        let cover = [80.0, 10.0, 10.0, 10.0, 10.0, 10.0, 10.0, 10.0, 10.0];
        for (name, values) in [
            ("s2_iron_oxide", alpha),
            ("s2_ferrous_mafic", beta),
            ("landcover", cover),
        ] {
            let values: Vec<f32> = values.iter().map(|value| *value as f32).collect();
            write_geotiff_f32(
                &root.join(format!("data/raw/{name}.tif")),
                3,
                3,
                &values,
                None,
            )
            .expect("write input");
        }
    }

    fn named_inputs() -> BTreeMap<String, String> {
        BTreeMap::from([
            (
                "iron_oxide".to_string(),
                "data/raw/s2_iron_oxide.tif".to_string(),
            ),
            (
                "ferrous_mafic".to_string(),
                "data/raw/s2_ferrous_mafic.tif".to_string(),
            ),
            (
                "open_water".to_string(),
                "data/raw/landcover.tif".to_string(),
            ),
        ])
    }

    #[test]
    fn a_method_run_is_the_weighted_sum_of_its_criteria() {
        let root = scratch("run");
        write_method_inputs(&root);
        let method = test_method();
        let result = run_method(&method, &root, &named_inputs(), 30.0).expect("method run");

        let output = decode(&root.join(&result.output)).expect("read output");
        let scored = &output.bands[0];
        assert_eq!(scored.len(), 9);
        // 0.75 · iron_oxide + 0.25 · ferrous_mafic, pixel for pixel.
        assert!((scored[1] - 0.875).abs() < 1e-6, "{}", scored[1]);
        assert!((scored[4] - 0.375).abs() < 1e-6, "{}", scored[4]);
        assert!((scored[7] - 0.75).abs() < 1e-6, "{}", scored[7]);
        assert!((scored[8] - 0.5).abs() < 1e-6, "{}", scored[8]);

        assert_eq!(result.scores.scored, 7);
        assert_eq!(result.scores.excluded, 1);
        assert!((result.scores.min - 0.25).abs() < 1e-6);
        assert!((result.scores.max - 0.875).abs() < 1e-6);
        assert!((result.scores.mean - 3.875 / 7.0).abs() < 1e-6);
        assert_eq!(result.constraints, vec!["open_water".to_string()]);
        assert_eq!(result.criteria.len(), 2);
        assert_eq!(result.criteria[0].key, "iron_oxide");
        assert!((result.criteria[0].weight - 0.75).abs() < 1e-9);
        // What that criterion said about the ground that survived.
        assert!((result.criteria[0].min - 0.0).abs() < 1e-9);
        assert!((result.criteria[0].max - 1.0).abs() < 1e-9);
        assert!((result.criteria[0].mean - 4.0 / 7.0).abs() < 1e-6);

        // The same inputs score the same numbers every time.
        let again = run_method(&method, &root, &named_inputs(), 30.0).expect("second run");
        assert_eq!(again.scores.scored, result.scores.scored);
        assert_eq!(again.scores.excluded, result.scores.excluded);
        assert!((again.scores.mean - result.scores.mean).abs() < 1e-12);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_pixel_missing_from_one_criterion_is_absent_not_zero() {
        let root = scratch("nodata");
        write_method_inputs(&root);
        let result = run_method(&test_method(), &root, &named_inputs(), 30.0).expect("method run");
        let output = decode(&root.join(&result.output)).expect("read output");
        // The mask keeps this pixel; the criterion has no evidence for it, so
        // the score says nothing rather than calling it a poor site.
        assert!(output.bands[0][2].is_nan());
        assert_eq!(result.scores.scored, 7);
        assert_eq!(result.scores.excluded, 1);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_constraint_excludes_ground_even_where_it_scores_best() {
        let root = scratch("constraint");
        write_method_inputs(&root);
        let mut unmasked = test_method();
        unmasked.constraints.clear();
        let open = run_method(&unmasked, &root, &named_inputs(), 30.0).expect("unmasked run");
        let surface = decode(&root.join(&open.output)).expect("read unmasked output");
        // The corner is the best ground in the AOI — until the mask cuts it.
        assert!((surface.bands[0][0] - 1.0).abs() < 1e-6);
        assert_eq!(open.scores.excluded, 0);
        assert_eq!(open.scores.scored, 8);

        let masked = run_method(&test_method(), &root, &named_inputs(), 30.0).expect("masked run");
        let surface = decode(&root.join(&masked.output)).expect("read masked output");
        assert!(surface.bands[0][0].is_nan());
        assert_eq!(masked.scores.excluded, 1);
        assert_eq!(masked.scores.scored, 7);
        std::fs::remove_dir_all(root).ok();
    }

    /// The whole reason the resampler exists: a fetch brings the DEM back at
    /// 30 m and the land cover at 10 m, and the run used to refuse. Now the
    /// criteria land on the first criterion's grid and the mask follows by
    /// nearest, and the sidecar says so.
    #[test]
    fn criteria_from_different_grids_are_resampled_onto_one() {
        let root = scratch("mixed-grid");
        std::fs::create_dir_all(root.join("data/raw")).expect("input directory");
        let geo = |scale: f64| crate::raster::GeoRef {
            epsg: 4326,
            origin_x: 29.8,
            origin_y: -19.4,
            scale_x: scale,
            scale_y: scale,
            nodata: Some(f64::NAN),
        };
        // 3x3 at 0.0003°: the grid the surface keeps.
        let alpha = [1.0f32, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2];
        write_geotiff_f32(
            &root.join("data/raw/s2_iron_oxide.tif"),
            3,
            3,
            &alpha,
            Some(&geo(0.0003)),
        )
        .expect("alpha");
        // 9x9 at 0.0001°: three times finer, over the same square.
        let beta: Vec<f32> = (0..81).map(|pixel| pixel as f32 / 81.0).collect();
        write_geotiff_f32(
            &root.join("data/raw/s2_ferrous_mafic.tif"),
            9,
            9,
            &beta,
            Some(&geo(0.0001)),
        )
        .expect("beta");
        // 6x6 at 0.00015°: the mask, also not on the criteria's grid.
        let cover: Vec<f32> = (0..36)
            .map(|pixel| if pixel == 0 { 80.0 } else { 10.0 })
            .collect();
        write_geotiff_f32(
            &root.join("data/raw/landcover.tif"),
            6,
            6,
            &cover,
            Some(&geo(0.00015)),
        )
        .expect("cover");

        let result = run_method(&test_method(), &root, &named_inputs(), 30.0)
            .expect("a mixed-grid run is resampled, not refused");
        let output = decode(&root.join(&result.output)).expect("read output");
        assert_eq!((output.width, output.height), (3, 3));
        assert_eq!(
            result.scores.scored + result.scores.excluded + result.scores.absent,
            9
        );

        let note: Value = serde_json::from_str(
            &std::fs::read_to_string(root.join(&result.sidecar)).expect("read sidecar"),
        )
        .expect("sidecar json");
        let resampled: Vec<String> = note["resampled"]
            .as_array()
            .expect("the sidecar lists what it resampled")
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        assert!(
            resampled.contains(&"ferrous_mafic".to_string()),
            "{resampled:?}"
        );
        let masks: Vec<&str> = note["resampled_masks"]
            .as_array()
            .expect("the sidecar lists the masks it moved")
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(masks.contains(&"open_water"), "{masks:?}");
        assert!(
            note["limitations"]
                .as_str()
                .expect("limitations")
                .contains("nearest placement"),
            "the sidecar must say how a mask was placed"
        );
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_method_run_writes_a_sidecar_naming_the_method_and_its_weights() {
        let root = scratch("sidecar");
        write_method_inputs(&root);
        // No inputs named: the run resolves the same files the plan promises.
        let result = run_method(&test_method(), &root, &BTreeMap::new(), 30.0).expect("method run");
        assert!(
            result.output.starts_with("outputs/minerals-orogenic-gold-"),
            "{}",
            result.output
        );
        assert!(result.output.ends_with(".tif"));
        assert_eq!(
            result.sidecar,
            format!("{}.json", result.output.trim_end_matches(".tif"))
        );
        assert_eq!(result.method_id, "minerals.orogenic-gold");
        assert_eq!(result.method_version, "1.0.0");

        let text = std::fs::read_to_string(root.join(&result.sidecar)).expect("read sidecar");
        let note: Value = serde_json::from_str(&text).expect("sidecar is JSON");
        assert_eq!(note["method"]["id"], json!("minerals.orogenic-gold"));
        assert_eq!(note["method"]["version"], json!("1.0.0"));
        assert_eq!(note["grid"]["cell_m"], json!(30.0));
        assert_eq!(note["weights"]["iron_oxide"], json!(0.75));
        assert_eq!(note["constraints"], json!(["open_water"]));
        assert_eq!(note["scores"]["scored"], json!(7));
        assert_eq!(note["scores"]["excluded"], json!(1));
        assert_eq!(note["scores"]["absent"], json!(1));
        // The three classes account for the whole 3x3 grid: no pixel vanishes
        // from the arithmetic, which is the point of reporting `absent` at all.
        let counted: u64 = ["scored", "excluded", "absent"]
            .iter()
            .map(|field| note["scores"][*field].as_u64().expect("count"))
            .sum();
        assert_eq!(counted, 9);
        // Provenance: the sidecar names the file behind each criterion and how
        // it was turned into a surface.
        assert_eq!(
            note["inputs"]["iron_oxide"],
            json!("data/raw/s2_iron_oxide.tif")
        );
        assert!(note["created"].as_str().expect("timestamp").contains('T'));
        assert_eq!(note["criteria"][0]["key"], json!("iron_oxide"));
        let spec = &test_method().criteria[0];
        assert_eq!(note["criteria"][0]["fn"], json!(spec.function));
        assert_eq!(note["criteria"][0]["params"], json!(spec.params));
        // The note repeats the method's own limitations and then adds the one
        // thing the engine cannot certify: that the inputs line up on the ground.
        let limitations = note["limitations"].as_str().expect("limitations text");
        assert!(limitations.starts_with(test_method().limitations.trim_end()));
        // The engine now resamples instead of refusing, so what it admits is the
        // interpolation itself and the configured cell size, not an unchecked grid.
        assert!(limitations.contains("nothing was resampled"));
        assert!(limitations.contains("(30 m)"));
        assert_eq!(
            result.limitations, limitations,
            "the sidecar and the response must say the same thing"
        );
        // A run without a named input still reported the score the plan
        // implied: 0.875 in the north-east pixel.
        assert!(note["scores"]["max"].as_f64().unwrap_or(0.0) > 0.87);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_method_run_names_both_criteria_when_the_grids_disagree() {
        let root = scratch("grid");
        std::fs::create_dir_all(root.join("data/raw")).expect("input directory");
        write_geotiff_f32(
            &root.join("data/raw/s2_iron_oxide.tif"),
            3,
            3,
            &[0.5; 9],
            None,
        )
        .expect("write");
        write_geotiff_f32(
            &root.join("data/raw/s2_ferrous_mafic.tif"),
            2,
            2,
            &[0.5; 4],
            None,
        )
        .expect("write");
        write_geotiff_f32(&root.join("data/raw/landcover.tif"), 3, 3, &[10.0; 9], None)
            .expect("write");
        let error = run_method(&test_method(), &root, &BTreeMap::new(), 30.0)
            .expect_err("mismatched grids");
        assert!(error.contains("iron_oxide"), "{error}");
        assert!(error.contains("ferrous_mafic"), "{error}");
        assert!(error.contains("same grid"), "{error}");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_method_run_without_its_layers_says_which_one_is_missing() {
        let root = scratch("empty");
        let error = run_method(&test_method(), &root, &BTreeMap::new(), 30.0)
            .expect_err("no layers at all");
        assert!(error.contains("iron_oxide"), "{error}");
        assert!(error.contains("data/raw or data/external"), "{error}");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn every_shipped_method_runs_over_synthetic_layers() {
        // The roster is data, so this is the test that keeps it runnable: each
        // shipped criterion is derived by the real `criteria::derive`, on a
        // grid where a DEM has relief, land cover has a class the mask keeps,
        // and every optical index is a 0-1 surface named for its criterion.
        let cover = [10.0, 20.0, 30.0, 40.0, 60.0, 70.0, 95.0, 10.0, 20.0];
        let elevation = [100.0, 110.0, 125.0, 98.0, 112.0, 140.0, 96.0, 105.0, 130.0];
        let index = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
        let as_f32 = |values: &[f64]| {
            values
                .iter()
                .map(|value| *value as f32)
                .collect::<Vec<f32>>()
        };
        for method in methods::all().expect("the shipped roster loads") {
            let root = scratch(&format!("shipped-{}", method.id.replace('.', "-")));
            std::fs::create_dir_all(root.join("data/raw")).expect("input directory");
            for (name, values) in [("dem", elevation), ("landcover", cover)] {
                write_geotiff_f32(
                    &root.join(format!("data/raw/{name}.tif")),
                    3,
                    3,
                    &as_f32(&values),
                    None,
                )
                .expect("write input");
            }
            for criterion in &method.criteria {
                if criterion.source != "optical" {
                    continue;
                }
                let relative = format!("data/raw/s2_{}.tif", criterion.key);
                write_geotiff_f32(&root.join(&relative), 3, 3, &as_f32(&index), None)
                    .expect("write index");
            }
            let result = run_method(&method, &root, &BTreeMap::new(), 30.0)
                .unwrap_or_else(|error| panic!("{} cannot run: {error}", method.id));
            assert!(result.scores.scored > 0, "{} scored nothing", method.id);
            assert_eq!(result.method_id, method.id);
            assert_eq!(result.method_version, method.version);
            assert!(
                result
                    .output
                    .starts_with(&format!("outputs/{}-", method.domain)),
                "{}",
                result.output
            );
            assert_eq!(result.criteria.len(), method.criteria.len());
            assert_eq!(
                result.constraints,
                method
                    .constraints
                    .iter()
                    .map(|c| c.key.clone())
                    .collect::<Vec<_>>()
            );
            assert!(
                root.join(&result.sidecar).is_file(),
                "{}/{}",
                method.id,
                result.sidecar
            );
            std::fs::remove_dir_all(root).ok();
        }
    }

    #[test]
    fn a_method_input_outside_the_workspace_folders_is_refused() {
        let root = scratch("outside");
        write_method_inputs(&root);
        let mut inputs = named_inputs();
        inputs.insert(
            "iron_oxide".to_string(),
            "outputs/iron_oxide.tif".to_string(),
        );
        let error = run_method(&test_method(), &root, &inputs, 30.0)
            .expect_err("an output is not an input");
        assert!(error.contains("data/raw or data/external"), "{error}");
        std::fs::remove_dir_all(root).ok();
    }

    /// The band and the surface describe one computation, so the accounted-for
    /// pixels are the same place in both: `alpha`/`beta` here give two criteria
    /// that disagree (a band), agree (no band) and are missing (NaN).
    #[test]
    fn a_spread_run_writes_a_weights_sensitivity_band_beside_the_surface() {
        let root = scratch("spread");
        write_method_inputs(&root);
        let result = run_method_with_spread(&test_method(), &root, &named_inputs(), 30.0, true)
            .expect("spread run");

        let band_path = result.spread_output.clone().expect("a band path");
        let stem = result.output.trim_end_matches(".tif");
        assert_eq!(band_path, format!("{stem}_spread.tif"));
        assert!(
            band_path.starts_with("outputs/minerals-orogenic-gold-"),
            "{band_path}"
        );
        let band = decode(&root.join(&band_path)).expect("read the band");
        assert_eq!((band.width, band.height), (3, 3), "same grid as the score");
        assert_eq!(band.bands[0].len(), 9);

        // Two criteria, 0.75/0.25: six sets, and the band per pixel is what
        // nudging either weight a tenth moves this pixel's mean.
        let values = &band.bands[0];
        for (pixel, expected) in [
            (0, 0.0),
            (1, 0.007689147),
            (3, 0.0),
            (4, 0.007689147),
            (5, 0.007689147),
            (6, 0.015378294),
            (7, 0.015378294),
            (8, 0.0),
        ] {
            assert!(
                (values[pixel] - expected).abs() < 1e-6,
                "pixel {pixel}: {} != {expected}",
                values[pixel]
            );
        }
        // The criterion with no evidence leaves no band either, and the water
        // corner keeps one: the constraints say where a survey may go, not how
        // far the calibration moves a number.
        assert!(values[2].is_nan());
        let surface = decode(&root.join(&result.output)).expect("read the surface");
        assert!(surface.bands[0][0].is_nan(), "the corner is excluded");
        assert!(values[0].is_finite(), "but it still has a band");

        let spread = result.spread.as_ref().expect("a spread summary");
        assert_eq!(spread.perturbed, 6);
        assert_eq!(spread.min, 0.0);
        assert!((spread.max - 0.015378294).abs() < 1e-6, "{}", spread.max);
        // Eight pixels carry a band; the mean is over those, not over the grid.
        assert!((spread.mean - 0.006728004).abs() < 1e-6, "{}", spread.mean);

        let text = std::fs::read_to_string(root.join(&result.sidecar)).expect("read sidecar");
        let note: Value = serde_json::from_str(&text).expect("sidecar is JSON");
        assert_eq!(note["spread_output"], json!(band_path));
        assert_eq!(note["spread"]["kind"], json!("weights_sensitivity"));
        assert_eq!(note["spread"]["perturbed"], json!(6));
        // Two keys more than a plain run, and no others: the band is additive.
        assert_eq!(
            note.as_object().expect("sidecar object").len(),
            17,
            "spread adds exactly two sidecar keys"
        );
        assert_eq!(note["spread"]["min"], json!(spread.min));
        assert!((note["spread"]["max"].as_f64().expect("max") - spread.max).abs() < 1e-12);
        // The wording is the point: a file called `spread` invites being read as
        // an error bar, so both the sidecar and the result say what it is.
        let block = note["spread"]["note"].as_str().expect("the band's note");
        assert!(block.contains("not a confidence interval"), "{block}");
        let limitations = note["limitations"].as_str().expect("limitations");
        assert!(
            limitations.contains("weights-sensitivity band"),
            "{limitations}"
        );
        assert!(limitations.contains("not a confidence interval"));
        assert!(limitations.contains("6 fixed perturbations"));
        assert_eq!(result.limitations, limitations);

        // Asking for the band must not change the surface it describes. Compared
        // as bit patterns, because both files carry NaN where a criterion had no
        // evidence and NaN is not equal to itself.
        let plain = run_method(&test_method(), &root, &named_inputs(), 30.0).expect("plain run");
        let plain_surface = decode(&root.join(&plain.output)).expect("read plain surface");
        let bits = |raster: &Raster| {
            raster.bands[0]
                .iter()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>()
        };
        assert_eq!(bits(&plain_surface), bits(&surface));

        // Same inputs, same numbers: the family is fixed, not sampled.
        let again = run_method_with_spread(&test_method(), &root, &named_inputs(), 30.0, true)
            .expect("second spread run");
        let again_band = decode(&root.join(again.spread_output.expect("band"))).expect("read");
        assert_eq!(bits(&again_band), bits(&band));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn the_band_carries_the_surface_georeferencing() {
        // A band that cannot be drawn over the surface it describes is a file
        // nobody can use, so the two are checked to carry one georeferencing:
        // the first criterion's, which the constraints were placed onto as well.
        let root = scratch("spread-georef");
        std::fs::create_dir_all(root.join("data/raw")).expect("input directory");
        let georef = GeoRef {
            epsg: 4326,
            origin_x: 29.8,
            origin_y: -19.4,
            scale_x: 0.001,
            scale_y: 0.001,
            nodata: None,
        };
        for (name, values) in [
            ("s2_iron_oxide", [0.2, 0.9, 0.4, 0.7]),
            ("s2_ferrous_mafic", [0.8, 0.1, 0.6, 0.3]),
        ] {
            let values: Vec<f32> = values.iter().map(|value| *value as f32).collect();
            write_geotiff_f32(
                &root.join(format!("data/raw/{name}.tif")),
                2,
                2,
                &values,
                Some(&georef),
            )
            .expect("write input");
        }
        let mut method = test_method();
        method.constraints.clear();
        let result = run_method_with_spread(&method, &root, &named_inputs(), 30.0, true)
            .expect("spread run");
        let surface = decode(&root.join(&result.output)).expect("read the surface");
        let band =
            decode(&root.join(result.spread_output.expect("a band path"))).expect("read the band");
        let surface_ref = surface.georef.as_ref().expect("surface georeferencing");
        let band_ref = band.georef.as_ref().expect("band georeferencing");
        // Field by field: both files tag NaN as NoData, and NaN is not equal to
        // itself, so comparing the structs would fail on two equal files.
        assert_eq!(
            (
                band_ref.epsg,
                band_ref.origin_x,
                band_ref.origin_y,
                band_ref.scale_x,
                band_ref.scale_y,
            ),
            (
                surface_ref.epsg,
                surface_ref.origin_x,
                surface_ref.origin_y,
                surface_ref.scale_x,
                surface_ref.scale_y,
            ),
            "one grid, one georeferencing"
        );
        assert_eq!(band_ref.nodata.is_some(), surface_ref.nodata.is_some());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_plain_run_keeps_the_spread_out_of_the_result() {
        let root = scratch("no-spread");
        write_method_inputs(&root);
        let result = run_method(&test_method(), &root, &named_inputs(), 30.0).expect("method run");
        assert!(result.spread_output.is_none());
        assert!(result.spread.is_none());
        // Not merely absent from the result: the sidecar keeps the shape it
        // always had, and no second raster is written.
        let text = std::fs::read_to_string(root.join(&result.sidecar)).expect("read sidecar");
        let note: Value = serde_json::from_str(&text).expect("sidecar is JSON");
        assert!(note.get("spread").is_none(), "{note}");
        assert!(note.get("spread_output").is_none(), "{note}");
        // The key set itself is the guarantee: a spread-off run writes the same
        // sidecar it wrote before the band existed, not one with `null` holes.
        let mut keys: Vec<&str> = note
            .as_object()
            .expect("sidecar object")
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            [
                "constraints",
                "created",
                "criteria",
                "grid",
                "inputs",
                "limitations",
                "masked",
                "method",
                "needs",
                "output",
                "resampled",
                "resampled_masks",
                "review",
                "scores",
                "weights",
            ]
        );
        assert!(!note["limitations"]
            .as_str()
            .expect("limitations")
            .contains("weights-sensitivity"));
        let written: Vec<String> = std::fs::read_dir(root.join("outputs"))
            .expect("outputs")
            .filter_map(|entry| Some(entry.ok()?.file_name().to_string_lossy().to_string()))
            .collect();
        assert_eq!(written.len(), 2, "{written:?}");
        assert!(
            !written.iter().any(|name| name.contains("_spread")),
            "{written:?}"
        );
        std::fs::remove_dir_all(root).ok();
    }
}
