//! Criterion derivation: the step between a real layer and the 0-1 surface a
//! method's weights multiply.
//!
//! A survey method names its criteria — `lineament_density`, `iron_oxide`,
//! `flood_inundation` — and each of those is a *statement about a layer*: "this
//! DEM, seen as slope, costing access", "this landcover, kept only where it is
//! wetland". This module is the vocabulary for that statement and the arithmetic
//! behind it, and it knows nothing about where the layers came from: it takes a
//! decoded raster and returns scores.
//!
//! Two rules hold everywhere here. NoData stays NoData — a scored 0 would be a
//! claim, an absent pixel is not one. And every function returns 0-1 before the
//! direction is applied, so `cost` is always `1 - score` and never a special
//! case inside the math.

use std::collections::BTreeMap;
use std::collections::VecDeque;

use serde_json::{json, Value};

use crate::raster::Raster;

/// Whether a larger real value makes a place more or less suitable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Benefit,
    Cost,
}

impl Direction {
    fn parse(raw: Option<&Value>) -> Result<Self, String> {
        match raw.and_then(Value::as_str).unwrap_or("benefit") {
            "benefit" => Ok(Self::Benefit),
            "cost" => Ok(Self::Cost),
            other => Err(format!("direction '{other}' is not 'benefit' or 'cost'")),
        }
    }

    fn apply(self, score: f64) -> f64 {
        match self {
            Self::Benefit => score,
            Self::Cost => 1.0 - score,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Benefit => "benefit",
            Self::Cost => "cost",
        }
    }
}

/// The functions a method may name. A method is data, so an unknown name has to
/// be a loading error rather than a silent no-op.
pub const FUNCTIONS: [&str; 10] = [
    "minmax",
    "percentile",
    "linear",
    "sigmoid",
    "trapezoid",
    "class",
    "density",
    "relief",
    "slope",
    "distance",
];

/// One criterion (or one constraint) written as data.
#[derive(Debug, Clone)]
pub struct CriterionSpec {
    /// The key a method's weights use, e.g. `lineament_density`.
    pub key: String,
    /// Which catalogue source the layer comes from: `dem`, `landcover`, `optical`.
    pub source: String,
    pub function: String,
    pub direction: Direction,
    /// Scalar parameters, already number-checked at load time.
    pub params: BTreeMap<String, f64>,
    /// The class values a `class` criterion keeps.
    pub classes: Vec<i64>,
    /// Whether the input layer must name this criterion to count. An index the
    /// engine does not compute cannot be substituted by any layer of the same
    /// source: blue is not iron oxide, and a token match would say it is.
    pub match_key: bool,
    /// The class values it cuts. A constraint is written this way: naming what
    /// is excluded means a class the file never heard of survives, which is the
    /// safe direction — a whitelist silently drops new classes.
    pub excludes: Vec<i64>,
}

impl CriterionSpec {
    /// Read a criterion out of a method file. Everything that can be wrong about
    /// a method's arithmetic is wrong here, at load, not halfway through a run.
    pub fn from_json(value: &Value) -> Result<Self, String> {
        let object = value
            .as_object()
            .ok_or_else(|| "a criterion must be an object".to_string())?;
        let key = object
            .get("key")
            .and_then(Value::as_str)
            .ok_or_else(|| "a criterion needs a 'key'".to_string())?
            .to_string();
        let source = object
            .get("source")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("criterion '{key}' needs a 'source'"))?
            .to_string();
        let function = object
            .get("fn")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("criterion '{key}' needs an 'fn'"))?
            .to_string();
        if !FUNCTIONS.contains(&function.as_str()) {
            return Err(format!(
                "criterion '{key}' names function '{function}', which is not one of {}",
                FUNCTIONS.join(", ")
            ));
        }
        let direction = Direction::parse(object.get("direction"))
            .map_err(|error| format!("criterion '{key}': {error}"))?;

        let mut params = BTreeMap::new();
        if let Some(raw) = object.get("params") {
            let map = raw
                .as_object()
                .ok_or_else(|| format!("criterion '{key}': 'params' must be an object"))?;
            for (name, value) in map {
                let number = value.as_f64().ok_or_else(|| {
                    format!("criterion '{key}': parameter '{name}' must be a number")
                })?;
                params.insert(name.clone(), number);
            }
        }

        let mut classes = Vec::new();
        if let Some(raw) = object.get("keep").or_else(|| object.get("classes")) {
            let list = raw
                .as_array()
                .ok_or_else(|| format!("criterion '{key}': 'keep' must be an array"))?;
            for value in list {
                let class = value
                    .as_i64()
                    .ok_or_else(|| format!("criterion '{key}': 'keep' values must be integers"))?;
                classes.push(class);
            }
        }

        // "match": "key" means only a layer naming the criterion will do.
        let match_key = match object.get("match").and_then(Value::as_str) {
            None | Some("source") => false,
            Some("key") => true,
            Some(other) => {
                return Err(format!(
                    "criterion '{key}': 'match' is '{other}', but it is only 'key' or 'source'"
                ));
            }
        };
        let mut excludes = Vec::new();
        if let Some(raw) = object.get("exclude") {
            let list = raw
                .as_array()
                .ok_or_else(|| format!("criterion '{key}': 'exclude' must be an array"))?;
            for value in list {
                let class = value.as_i64().ok_or_else(|| {
                    format!("criterion '{key}': 'exclude' values must be integers")
                })?;
                excludes.push(class);
            }
        }
        if !classes.is_empty() && !excludes.is_empty() {
            return Err(format!(
                "criterion '{key}' cannot both keep and exclude classes; say one"
            ));
        }

        Ok(Self {
            key,
            source,
            function,
            direction,
            params,
            classes,
            excludes,
            match_key,
        })
    }

    fn param(&self, name: &str) -> Option<f64> {
        self.params.get(name).copied()
    }

    /// The same criterion as a method file would write it — used by `/methods`.
    pub fn to_json(&self) -> Value {
        json!({
            "key": self.key,
            "source": self.source,
            "fn": self.function,
            "direction": self.direction.as_str(),
            "params": self.params,
            "keep": self.classes,
            "exclude": self.excludes,
            "match": if self.match_key { "key" } else { "source" },
        })
    }
}

/// The radius a windowed function walks, in pixels, from its `radius_m`.
///
/// Capped: a method that asks for a 10 km kernel on a 10 m grid would cost a
/// billion comparisons, and the honest answer to that is a smaller window, not a
/// stalled engine.
fn radius_px(spec: &CriterionSpec, cell_m: f64) -> Result<i64, String> {
    let metres = spec
        .param("radius_m")
        .ok_or_else(|| format!("criterion '{}' needs 'radius_m'", spec.key))?;
    if !metres.is_finite() || metres <= 0.0 {
        return Err(format!(
            "criterion '{}': 'radius_m' must be positive",
            spec.key
        ));
    }
    let cell = if cell_m.is_finite() && cell_m > 0.0 {
        cell_m
    } else {
        1.0
    };
    Ok(((metres / cell).round() as i64).clamp(1, 64))
}

/// Derive one criterion's 0-1 surface from a decoded raster.
///
/// The first band is the criterion's own band; a multi-band input names the band
/// it means by putting the layer under a key of its own.
pub fn derive(spec: &CriterionSpec, raster: &Raster, cell_m: f64) -> Result<Raster, String> {
    let band = raster
        .band(0)
        .ok_or_else(|| format!("criterion '{}': the input has no bands", spec.key))?;
    if band.is_empty() {
        return Err(format!(
            "criterion '{}': the input raster has no pixels",
            spec.key
        ));
    }

    let raw: Vec<f64> = band
        .iter()
        .map(|value| {
            if raster.is_nodata(*value) {
                f64::NAN
            } else {
                *value
            }
        })
        .collect();

    let scored = match spec.function.as_str() {
        "minmax" => Ok(stretch(&raw)),
        "percentile" => {
            let low = spec.param("low").unwrap_or(2.0);
            let high = spec.param("high").unwrap_or(98.0);
            stretch_percentile(&raw, low, high)
        }
        "linear" => {
            let min = spec
                .param("min")
                .ok_or_else(|| format!("criterion '{}' needs 'min'", spec.key))?;
            let max = spec
                .param("max")
                .ok_or_else(|| format!("criterion '{}' needs 'max'", spec.key))?;
            linear(&raw, min, max)
        }
        "sigmoid" => {
            let midpoint = spec
                .param("midpoint")
                .ok_or_else(|| format!("criterion '{}' needs 'midpoint'", spec.key))?;
            let steepness = spec.param("steepness").unwrap_or(1.0);
            sigmoid(&raw, midpoint, steepness)
        }
        "trapezoid" => {
            let a = spec
                .param("a")
                .ok_or_else(|| format!("criterion '{}' needs 'a'", spec.key))?;
            let b = spec
                .param("b")
                .ok_or_else(|| format!("criterion '{}' needs 'b'", spec.key))?;
            let c = spec
                .param("c")
                .ok_or_else(|| format!("criterion '{}' needs 'c'", spec.key))?;
            let d = spec
                .param("d")
                .ok_or_else(|| format!("criterion '{}' needs 'd'", spec.key))?;
            Ok(trapezoid(&raw, a, b, c, d)?)
        }
        "class" => {
            if spec.classes.is_empty() && spec.excludes.is_empty() {
                return Err(format!(
                    "criterion '{}': a class criterion needs 'keep' or 'exclude' values",
                    spec.key
                ));
            }
            Ok(membership(&raw, &spec.classes, &spec.excludes))
        }
        "density" => Ok(density(&raw, raster, radius_px(spec, cell_m)?)),
        "relief" => Ok(stretch(&relief(&raw, raster, radius_px(spec, cell_m)?))),
        "slope" => {
            let max_degrees = spec.param("max_degrees").unwrap_or(30.0);
            if !(max_degrees.is_finite() && max_degrees > 0.0) {
                return Err(format!(
                    "criterion '{}': 'max_degrees' must be positive",
                    spec.key
                ));
            }
            let degrees = slope_degrees(&raw, raster, cell_m);
            Ok(degrees
                .iter()
                .map(|value| {
                    if value.is_nan() {
                        f64::NAN
                    } else {
                        (value / max_degrees).clamp(0.0, 1.0)
                    }
                })
                .collect())
        }
        "distance" => {
            let max_m = spec
                .param("max_m")
                .ok_or_else(|| format!("criterion '{}' needs 'max_m'", spec.key))?;
            if !(max_m.is_finite() && max_m > 0.0) {
                return Err(format!(
                    "criterion '{}': 'max_m' must be positive",
                    spec.key
                ));
            }
            let cell = if cell_m.is_finite() && cell_m > 0.0 {
                cell_m
            } else {
                1.0
            };
            let metres = distance_metres(&raw, raster, cell);
            Ok(metres
                .iter()
                .map(|value| (1.0 - (value / max_m)).clamp(0.0, 1.0))
                .collect())
        }
        other => Err(format!(
            "criterion '{}' names function '{other}', which is not one of {}",
            spec.key,
            FUNCTIONS.join(", ")
        )),
    }?;

    let directed: Vec<f64> = scored
        .iter()
        .map(|value| {
            if value.is_nan() {
                f64::NAN
            } else {
                spec.direction.apply(value.clamp(0.0, 1.0))
            }
        })
        .collect();

    Ok(Raster {
        width: raster.width,
        height: raster.height,
        bands: vec![directed],
        band_names: vec![spec.key.clone()],
        georef: raster.georef.clone(),
    })
}

/// The pixels a constraint keeps: `class` membership, or a value range.
///
/// A mask is boolean because a constraint is a yes-or-no, not a weight: excluded
/// ground must be NoData in the result, never merely low-scoring.
pub fn keep_mask(spec: &CriterionSpec, raster: &Raster) -> Result<Vec<bool>, String> {
    let band = raster
        .band(0)
        .ok_or_else(|| format!("constraint '{}': the input has no bands", spec.key))?;
    let values: Vec<f64> = band
        .iter()
        .map(|value| {
            if raster.is_nodata(*value) {
                f64::NAN
            } else {
                *value
            }
        })
        .collect();

    match spec.function.as_str() {
        "class" => {
            if spec.classes.is_empty() && spec.excludes.is_empty() {
                return Err(format!(
                    "constraint '{}': a class constraint needs 'keep' or 'exclude' values",
                    spec.key
                ));
            }
            Ok(values.iter().map(|value| keeps(value, spec)).collect())
        }
        "range" | "linear" | "minmax" => {
            let min = spec.param("min").unwrap_or(f64::NEG_INFINITY);
            let max = spec.param("max").unwrap_or(f64::INFINITY);
            Ok(values
                .iter()
                .map(|value| !value.is_nan() && *value >= min && *value <= max)
                .collect())
        }
        other => Err(format!(
            "constraint '{}': '{other}' cannot be a mask; use 'class' or 'range'",
            spec.key
        )),
    }
}

/// One raster's worth of numbers, without its NoData.
fn finite(values: &[f64]) -> Vec<f64> {
    let mut kept: Vec<f64> = values
        .iter()
        .copied()
        .filter(|value| value.is_finite())
        .collect();
    kept.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    kept
}

fn stretch(values: &[f64]) -> Vec<f64> {
    let sorted = finite(values);
    let Some(low) = sorted.first().copied() else {
        return values.iter().map(|_| f64::NAN).collect();
    };
    let high = sorted[sorted.len() - 1];
    if (high - low).abs() < f64::EPSILON {
        // A flat input says nothing about where it is better: 0, not a
        // division by zero and not a false 1.
        return values
            .iter()
            .map(|value| if value.is_nan() { f64::NAN } else { 0.0 })
            .collect();
    }
    values
        .iter()
        .map(|value| {
            if value.is_nan() {
                f64::NAN
            } else {
                (value - low) / (high - low)
            }
        })
        .collect()
}

fn stretch_percentile(values: &[f64], low: f64, high: f64) -> Result<Vec<f64>, String> {
    if !(0.0..=100.0).contains(&low) || !(0.0..=100.0).contains(&high) || low >= high {
        return Err(format!(
            "percentile bounds must be 0 <= low < high <= 100 (received {low}, {high})"
        ));
    }
    let sorted = finite(values);
    if sorted.is_empty() {
        return Ok(values.iter().map(|_| f64::NAN).collect());
    }
    let pick = |share: f64| -> f64 {
        let index = ((sorted.len() - 1) as f64 * share / 100.0).round() as usize;
        sorted[index.min(sorted.len() - 1)]
    };
    let low_value = pick(low);
    let high_value = pick(high);
    if (high_value - low_value).abs() < f64::EPSILON {
        return Ok(values
            .iter()
            .map(|value| if value.is_nan() { f64::NAN } else { 0.0 })
            .collect());
    }
    Ok(values
        .iter()
        .map(|value| {
            if value.is_nan() {
                f64::NAN
            } else {
                ((value - low_value) / (high_value - low_value)).clamp(0.0, 1.0)
            }
        })
        .collect())
}

fn linear(values: &[f64], min: f64, max: f64) -> Result<Vec<f64>, String> {
    if !(min.is_finite() && max.is_finite()) || max <= min {
        return Err(format!(
            "linear bounds must be finite with min < max (received {min}, {max})"
        ));
    }
    Ok(values
        .iter()
        .map(|value| {
            if value.is_nan() {
                f64::NAN
            } else {
                ((value - min) / (max - min)).clamp(0.0, 1.0)
            }
        })
        .collect())
}

fn sigmoid(values: &[f64], midpoint: f64, steepness: f64) -> Result<Vec<f64>, String> {
    if !midpoint.is_finite() {
        return Err("sigmoid 'midpoint' must be finite".to_string());
    }
    if !steepness.is_finite() || steepness <= 0.0 {
        return Err("sigmoid 'steepness' must be positive".to_string());
    }
    Ok(values
        .iter()
        .map(|value| {
            if value.is_nan() {
                f64::NAN
            } else {
                1.0 / (1.0 + (-steepness * (value - midpoint)).exp())
            }
        })
        .collect())
}

fn trapezoid(values: &[f64], a: f64, b: f64, c: f64, d: f64) -> Result<Vec<f64>, String> {
    if !(a < b && b <= c && c < d) {
        return Err(format!(
            "trapezoid corners must satisfy a < b <= c < d (received {a}, {b}, {c}, {d})"
        ));
    }
    Ok(values
        .iter()
        .map(|value| {
            if value.is_nan() {
                f64::NAN
            } else if *value <= a || *value >= d {
                0.0
            } else if *value < b {
                (value - a) / (b - a)
            } else if *value <= c {
                1.0
            } else {
                (d - value) / (d - c)
            }
        })
        .collect())
}

fn membership(values: &[f64], classes: &[i64], excludes: &[i64]) -> Vec<f64> {
    let spec = spec_of(classes, excludes);
    values
        .iter()
        .map(|value| {
            if value.is_nan() {
                f64::NAN
            } else if keeps(value, &spec) {
                1.0
            } else {
                0.0
            }
        })
        .collect()
}

/// A throwaway spec, so the two membership readers share one rule.
fn spec_of(classes: &[i64], excludes: &[i64]) -> CriterionSpec {
    CriterionSpec {
        key: String::new(),
        source: String::new(),
        function: "class".to_string(),
        direction: Direction::Benefit,
        params: BTreeMap::new(),
        classes: classes.to_vec(),
        excludes: excludes.to_vec(),
        match_key: false,
    }
}

/// The one rule: a named class is cut, an unnamed class is kept.
fn keeps(value: &f64, spec: &CriterionSpec) -> bool {
    if value.is_nan() {
        return false;
    }
    let named = |class: &i64| (*class as f64 - value).abs() < 0.5;
    if !spec.excludes.is_empty() {
        return !spec.excludes.iter().any(named);
    }
    spec.classes.iter().any(named)
}

/// Share of non-zero neighbours in a square kernel: lineament and drainage
/// density, as a method means them.
fn density(values: &[f64], raster: &Raster, radius: i64) -> Vec<f64> {
    let width = raster.width as i64;
    let height = raster.height as i64;
    let mut output = vec![f64::NAN; values.len()];
    let side = radius * 2 + 1;
    let cells = (side * side) as f64;
    for row in 0..height {
        for col in 0..width {
            let index = (row * width + col) as usize;
            if values[index].is_nan() {
                continue;
            }
            let mut hits = 0.0;
            for dy in -radius..=radius {
                for dx in -radius..=radius {
                    let y = row + dy;
                    let x = col + dx;
                    if x < 0 || y < 0 || x >= width || y >= height {
                        continue;
                    }
                    let sample = values[(y * width + x) as usize];
                    if !sample.is_nan() && sample > 0.0 {
                        hits += 1.0;
                    }
                }
            }
            output[index] = hits / cells;
        }
    }
    // Density rarely reaches 1, and a surface that never does is a criterion
    // nobody can weight: stretch what this AOI actually holds.
    stretch(&output)
}

/// Local max-min in a square kernel: relative relief, the access-cost proxy.
fn relief(values: &[f64], raster: &Raster, radius: i64) -> Vec<f64> {
    let width = raster.width as i64;
    let height = raster.height as i64;
    let mut output = vec![f64::NAN; values.len()];
    for row in 0..height {
        for col in 0..width {
            let index = (row * width + col) as usize;
            if values[index].is_nan() {
                continue;
            }
            let mut low = f64::INFINITY;
            let mut high = f64::NEG_INFINITY;
            for dy in -radius..=radius {
                for dx in -radius..=radius {
                    let y = row + dy;
                    let x = col + dx;
                    if x < 0 || y < 0 || x >= width || y >= height {
                        continue;
                    }
                    let sample = values[(y * width + x) as usize];
                    if sample.is_nan() {
                        continue;
                    }
                    low = low.min(sample);
                    high = high.max(sample);
                }
            }
            output[index] = if low.is_finite() {
                high - low
            } else {
                f64::NAN
            };
        }
    }
    output
}

/// Slope in degrees from a DEM read as metres.
fn slope_degrees(values: &[f64], raster: &Raster, cell_m: f64) -> Vec<f64> {
    let width = raster.width as i64;
    let height = raster.height as i64;
    let cell = if cell_m.is_finite() && cell_m > 0.0 {
        cell_m
    } else {
        1.0
    };
    let mut output = vec![f64::NAN; values.len()];
    for row in 0..height {
        for col in 0..width {
            let index = (row * width + col) as usize;
            if values[index].is_nan() {
                continue;
            }
            let mut dz_dx = f64::NAN;
            let mut dz_dy = f64::NAN;
            if col > 0 && col + 1 < width {
                let left = values[index - 1];
                let right = values[index + 1];
                if !left.is_nan() && !right.is_nan() {
                    dz_dx = (right - left) / (2.0 * cell);
                }
            }
            if row > 0 && row + 1 < height {
                let up = values[(index as i64 - width) as usize];
                let down = values[(index as i64 + width) as usize];
                if !up.is_nan() && !down.is_nan() {
                    dz_dy = (down - up) / (2.0 * cell);
                }
            }
            if dz_dx.is_nan() || dz_dy.is_nan() {
                continue;
            }
            output[index] = dz_dx.hypot(dz_dy).atan().to_degrees();
        }
    }
    output
}

/// Distance in metres to the nearest non-zero pixel, by breadth-first search:
/// presence of a feature decays with distance from it.
fn distance_metres(values: &[f64], raster: &Raster, cell_m: f64) -> Vec<f64> {
    let width = raster.width as i64;
    let height = raster.height as i64;
    let mut distances = vec![f64::NAN; values.len()];
    let mut queue: VecDeque<(i64, i64)> = VecDeque::new();
    for row in 0..height {
        for col in 0..width {
            let index = (row * width + col) as usize;
            if values[index].is_nan() {
                continue;
            }
            if values[index] > 0.0 {
                distances[index] = 0.0;
                queue.push_back((row, col));
            }
        }
    }
    while let Some((row, col)) = queue.pop_front() {
        let index = (row * width + col) as usize;
        let here = distances[index];
        for (dy, dx) in [(0_i64, 1_i64), (0, -1), (1, 0), (-1, 0)] {
            let y = row + dy;
            let x = col + dx;
            if x < 0 || y < 0 || x >= width || y >= height {
                continue;
            }
            let next = (y * width + x) as usize;
            let step = here + cell_m;
            if distances[next].is_nan() || distances[next] > step {
                distances[next] = step;
                queue.push_back((y, x));
            }
        }
    }
    distances
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(function: &str, direction: Direction, params: &[(&str, f64)]) -> CriterionSpec {
        CriterionSpec {
            key: "criterion".to_string(),
            source: "dem".to_string(),
            function: function.to_string(),
            direction,
            params: params
                .iter()
                .map(|(name, value)| (name.to_string(), *value))
                .collect(),
            classes: Vec::new(),
            excludes: Vec::new(),
            match_key: false,
        }
    }

    /// A 3x3 raster of one band, with no georeferencing.
    fn grid(values: [f64; 9]) -> Raster {
        Raster {
            width: 3,
            height: 3,
            bands: vec![values.to_vec()],
            band_names: vec!["band".to_string()],
            georef: None,
        }
    }

    fn band(raster: &Raster) -> Vec<f64> {
        raster.band(0).unwrap().to_vec()
    }

    #[test]
    fn minmax_stretches_the_range_it_is_given() {
        let raster = grid([1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0]);
        let derived = derive(&spec("minmax", Direction::Benefit, &[]), &raster, 10.0).unwrap();
        assert_eq!(band(&derived)[0], 0.0);
        assert_eq!(band(&derived)[8], 1.0);
        assert!((band(&derived)[4] - 0.5).abs() < 1e-9);
    }

    #[test]
    fn a_cost_criterion_is_the_inverse_of_the_same_benefit() {
        let raster = grid([1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0]);
        let benefit = derive(&spec("minmax", Direction::Benefit, &[]), &raster, 10.0).unwrap();
        let cost = derive(&spec("minmax", Direction::Cost, &[]), &raster, 10.0).unwrap();
        assert_eq!(band(&cost)[0], 1.0);
        assert_eq!(band(&cost)[8], 0.0);
        assert!((band(&cost)[4] + band(&benefit)[4] - 1.0).abs() < 1e-9);
    }

    #[test]
    fn nodata_stays_nodata_and_is_never_scored() {
        let raster = grid([1.0, f64::NAN, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0]);
        let derived = derive(&spec("minmax", Direction::Benefit, &[]), &raster, 10.0).unwrap();
        assert!(band(&derived)[1].is_nan());
    }

    #[test]
    fn a_flat_input_scores_zero_rather_than_dividing_by_zero() {
        let raster = grid([7.0; 9]);
        let derived = derive(&spec("minmax", Direction::Benefit, &[]), &raster, 10.0).unwrap();
        assert_eq!(band(&derived)[4], 0.0);
    }

    #[test]
    fn linear_clamps_outside_its_bounds() {
        let raster = grid([0.0, 5.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0]);
        let derived = derive(
            &spec(
                "linear",
                Direction::Benefit,
                &[("min", 10.0), ("max", 40.0)],
            ),
            &raster,
            10.0,
        )
        .unwrap();
        assert_eq!(band(&derived)[0], 0.0);
        assert_eq!(band(&derived)[2], 0.0);
        assert!((band(&derived)[4] - (20.0 / 30.0)).abs() < 1e-9);
        assert_eq!(band(&derived)[8], 1.0);
    }

    #[test]
    fn a_sigmoid_is_half_at_its_midpoint_and_rises_with_steepness() {
        let raster = grid([0.0, 0.0, 0.0, 0.0, 10.0, 0.0, 0.0, 0.0, 20.0]);
        let gentle = derive(
            &spec(
                "sigmoid",
                Direction::Benefit,
                &[("midpoint", 10.0), ("steepness", 0.1)],
            ),
            &raster,
            10.0,
        )
        .unwrap();
        let steep = derive(
            &spec(
                "sigmoid",
                Direction::Benefit,
                &[("midpoint", 10.0), ("steepness", 1.0)],
            ),
            &raster,
            10.0,
        )
        .unwrap();
        assert!((band(&gentle)[4] - 0.5).abs() < 1e-9);
        assert!((band(&steep)[4] - 0.5).abs() < 1e-9);
        assert!(band(&steep)[8] > band(&gentle)[8]);
    }

    #[test]
    fn a_trapezoid_has_a_plateau_and_zero_outside() {
        let raster = grid([0.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 11.0]);
        let derived = derive(
            &spec(
                "trapezoid",
                Direction::Benefit,
                &[("a", 4.0), ("b", 6.0), ("c", 8.0), ("d", 10.0)],
            ),
            &raster,
            10.0,
        )
        .unwrap();
        let scored = band(&derived);
        assert_eq!(scored[0], 0.0);
        assert_eq!(scored[3], 1.0);
        assert_eq!(scored[5], 1.0);
        assert_eq!(scored[7], 0.0);
        assert!((scored[1] - 0.0).abs() < 1e-9);
        assert!(scored[2] > 0.0 && scored[2] < 1.0);
    }

    #[test]
    fn class_membership_keeps_the_named_classes() {
        let raster = grid([1.0, 2.0, 3.0, 1.0, 2.0, 3.0, 1.0, 2.0, 3.0]);
        let mut criterion = spec("class", Direction::Benefit, &[]);
        criterion.classes = vec![2];
        let derived = derive(&criterion, &raster, 10.0).unwrap();
        assert_eq!(band(&derived)[1], 1.0);
        assert_eq!(band(&derived)[0], 0.0);
    }

    #[test]
    fn a_constraint_excludes_what_it_does_not_keep() {
        let raster = grid([1.0, 2.0, 3.0, 1.0, 2.0, 3.0, 1.0, 2.0, 3.0]);
        let mut constraint = spec("class", Direction::Benefit, &[]);
        constraint.classes = vec![1, 3];
        let kept = keep_mask(&constraint, &raster).unwrap();
        assert_eq!(
            kept,
            vec![true, false, true, true, false, true, true, false, true]
        );
    }

    #[test]
    fn a_range_constraint_keeps_a_band_of_values() {
        let raster = grid([0.0, 5.0, 10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0]);
        let constraint = spec("range", Direction::Benefit, &[("min", 20.0), ("max", 50.0)]);
        let kept = keep_mask(&constraint, &raster).unwrap();
        assert_eq!(
            kept,
            vec![false, false, false, true, true, true, true, false, false]
        );
    }

    #[test]
    fn density_is_highest_where_the_feature_is_densest() {
        // One edge of the grid carries the feature, the middle carries none.
        let raster = grid([1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        let derived = derive(
            &spec("density", Direction::Benefit, &[("radius_m", 10.0)]),
            &raster,
            10.0,
        )
        .unwrap();
        let scored = band(&derived);
        // The centre's kernel covers all three features, a corner's covers two.
        assert!(scored[4] > scored[0]);
    }

    #[test]
    fn relief_is_flat_where_the_ground_is_flat() {
        let raster = grid([5.0; 9]);
        let derived = derive(
            &spec("relief", Direction::Benefit, &[("radius_m", 10.0)]),
            &raster,
            10.0,
        )
        .unwrap();
        assert_eq!(band(&derived)[4], 0.0);
    }

    #[test]
    fn slope_reads_a_ramp_as_a_gradient() {
        // 10 m cells, height rising 10 m per cell eastwards: 45 degrees.
        let raster = grid([0.0, 10.0, 20.0, 0.0, 10.0, 20.0, 0.0, 10.0, 20.0]);
        let degrees = slope_degrees(raster.band(0).unwrap(), &raster, 10.0);
        assert!((degrees[4] - 45.0).abs() < 1e-6);
        // The edges cannot be differenced in both directions.
        assert!(degrees[0].is_nan());
    }

    #[test]
    fn distance_decays_away_from_the_feature() {
        let raster = grid([1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);
        let derived = derive(
            &spec("distance", Direction::Benefit, &[("max_m", 100.0)]),
            &raster,
            10.0,
        )
        .unwrap();
        let scored = band(&derived);
        // On the feature scores highest, then one cell away, then two.
        assert_eq!(scored[0], 1.0);
        assert!(scored[1] > scored[2]);
        // Every cell in the right column is the same distance from the column
        // of features, and the score says so.
        assert!((scored[2] - scored[8]).abs() < 1e-9);
    }

    #[test]
    fn a_criterion_naming_an_unknown_function_is_a_load_error() {
        let raw = json!({ "key": "x", "source": "dem", "fn": "magic" });
        assert!(CriterionSpec::from_json(&raw).is_err());
    }

    #[test]
    fn a_criterion_with_a_non_numeric_parameter_is_a_load_error() {
        let raw = json!({
            "key": "x", "source": "dem", "fn": "linear",
            "params": { "min": "low", "max": 10 }
        });
        assert!(CriterionSpec::from_json(&raw).is_err());
    }

    #[test]
    fn a_spec_round_trips_through_json() {
        let raw = json!({
            "key": "slope", "source": "dem", "fn": "linear",
            "direction": "cost", "params": { "min": 0, "max": 30 }, "keep": [1, 2]
        });
        let parsed = CriterionSpec::from_json(&raw).unwrap();
        let again = CriterionSpec::from_json(&parsed.to_json()).unwrap();
        assert_eq!(again.key, parsed.key);
        assert_eq!(again.direction, parsed.direction);
        assert_eq!(again.classes, vec![1, 2]);
    }
}
