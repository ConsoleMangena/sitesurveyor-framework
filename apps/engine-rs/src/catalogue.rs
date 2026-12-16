//! The engine's catalogue: what it can fetch, and the weights a survey uses.
//!
//! The data is `data/catalogue.json`, carried in the binary. It is the same
//! calibration the Python pipeline published — the DE Africa coverage list, the
//! composite windows, the fixed inputs, the per-category AHP weights and the
//! named presets over them — so a survey scored by this engine means what the
//! previous one meant. Editing weights is a workspace setting (`/weights`), not
//! an edit to this file.

use std::sync::OnceLock;

use serde_json::{json, Map, Value};

use crate::state::as_object;

const CATALOGUE: &str = include_str!("../data/catalogue.json");

fn raw() -> &'static Value {
    static PARSED: OnceLock<Value> = OnceLock::new();
    PARSED.get_or_init(|| {
        serde_json::from_str(CATALOGUE).expect("data/catalogue.json is part of the build")
    })
}

fn section(key: &str) -> Value {
    raw().get(key).cloned().unwrap_or(Value::Null)
}

/// The four survey categories, in the order the console lists them.
pub const CATEGORIES: [&str; 4] = ["water", "minerals", "soil", "hazard"];

/// `WATER_WEIGHTS` and its three siblings as `{category: {input: weight}}`.
pub fn default_weights() -> Value {
    let mut sets = Map::new();
    for category in CATEGORIES {
        sets.insert(category.to_string(), section(weight_key(category)));
    }
    Value::Object(sets)
}

/// The catalogue key carrying a category's weights. These are not the plural of
/// the category name — `minerals` reads `MINERAL_WEIGHTS` — so the mapping is
/// written out rather than built from the category string.
fn weight_key(category: &str) -> &'static str {
    match category {
        "water" => "WATER_WEIGHTS",
        "minerals" => "MINERAL_WEIGHTS",
        "soil" => "SOIL_WEIGHTS",
        _ => "HAZARD_WEIGHTS",
    }
}

/// Every input a category's model reads, in weight order.
pub fn category_inputs(category: &str) -> Vec<String> {
    as_object(&default_weights()[category])
        .keys()
        .cloned()
        .collect()
}

/// `/sources` — the coverage menus and what is pinned.
pub fn sources() -> Value {
    let data_sources = section("DATA_SOURCES");
    let active_sources = as_object(&data_sources)
        .iter()
        .map(|(key, value)| {
            let default = value.get("default").and_then(Value::as_str).unwrap_or("");
            (key.clone(), Value::String(default.to_string()))
        })
        .collect::<Map<_, _>>();

    let optical = as_object(&section("OPTICAL_PRODUCTS"))
        .into_iter()
        .map(|(id, product)| {
            let range = product
                .get("years")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let first = range.first().and_then(Value::as_i64).unwrap_or(0);
            let last = range.get(1).and_then(Value::as_i64).unwrap_or(first);
            let years = (first..=last).collect::<Vec<_>>();
            (
                id,
                json!({
                    "label": product.get("label").cloned().unwrap_or(Value::Null),
                    "years": years,
                    "years_range": [first, last],
                    "windows": product.get("windows").cloned().unwrap_or_else(|| json!([])),
                    "credit": product.get("credit").cloned().unwrap_or(Value::Null),
                    "family": product.get("family").cloned().unwrap_or(Value::Null),
                }),
            )
        })
        .collect::<Map<_, _>>();

    json!({
        "data_sources": data_sources,
        "optical_products": optical,
        "composite_windows": section("COMPOSITE_WINDOWS"),
        "active": {
            "sources": active_sources,
            "composite": section("DEFAULT_COMPOSITE"),
        },
        "fixed": section("FIXED_SOURCES"),
    })
}

/// `/presets` — the named weight sets, resolved to absolute weights.
///
/// A preset is stored as multipliers over the calibrated defaults; a run
/// records the numbers it used, so each category is resolved and normalised to
/// sum to one here, once.
pub fn presets() -> Value {
    let defaults = default_weights();
    let presets = as_object(&section("WEIGHT_PRESETS"));
    Value::Array(
        presets
            .into_iter()
            .map(|(name, preset)| {
                let multipliers = as_object(&preset["multipliers"]);
                let mut weights = Map::new();
                for category in CATEGORIES {
                    let base = as_object(&defaults[category]);
                    let overrides = as_object(multipliers.get(category).unwrap_or(&Value::Null));
                    let mut resolved = Map::new();
                    for (input, weight) in &base {
                        let factor = overrides.get(input).and_then(Value::as_f64).unwrap_or(1.0);
                        let value = weight.as_f64().unwrap_or(0.0) * factor;
                        resolved.insert(input.clone(), json!(value));
                    }
                    let total: f64 = resolved.values().filter_map(Value::as_f64).sum();
                    for value in resolved.values_mut() {
                        let scaled = value.as_f64().unwrap_or(0.0) / total;
                        *value = json!((scaled * 10_000.0).round() / 10_000.0);
                    }
                    weights.insert(category.to_string(), Value::Object(resolved));
                }
                json!({
                    "name": name,
                    "label": preset.get("label").cloned().unwrap_or(Value::Null),
                    "description": preset.get("description").cloned().unwrap_or(Value::Null),
                    "weights": Value::Object(weights),
                })
            })
            .collect(),
    )
}

/// `/constraints` — the exclusion switches each category accepts.
pub fn constraints() -> Value {
    section("CONSTRAINT_OPTIONS")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_category_has_weights_that_sum_to_one() {
        let weights = default_weights();
        for category in CATEGORIES {
            let inputs = category_inputs(category);
            assert!(!inputs.is_empty(), "{category} has no inputs");
            let total: f64 = as_object(&weights[category])
                .values()
                .filter_map(Value::as_f64)
                .sum();
            assert!((total - 1.0).abs() < 0.01, "{category} sums to {total}");
        }
    }

    #[test]
    fn a_preset_resolves_to_normalised_weights() {
        let presets = presets();
        let structure = presets
            .as_array()
            .expect("a list")
            .iter()
            .find(|preset| preset["name"] == "structure_first")
            .expect("structure_first is a preset");
        let water = as_object(&structure["weights"]["water"]);
        let total: f64 = water.values().filter_map(Value::as_f64).sum();
        assert!((total - 1.0).abs() < 0.01, "water sums to {total}");
        // The preset promotes lineaments over the calibrated default of 0.26.
        let lineaments = water["lineament_density"].as_f64().expect("a weight");
        assert!(lineaments > 0.26, "{lineaments}");
    }

    #[test]
    fn the_sources_menu_is_the_coverage_table() {
        let sources = sources();
        // The default is the imagery itself: one Sentinel-2 overpass, not a
        // median someone else already composited.
        assert_eq!(
            sources["data_sources"]["optical"]["default"],
            json!("s2_l2a")
        );
        let products = as_object(&sources["optical_products"]);
        assert!(products.contains_key("s2_l2a"));
        // A composite stays on the menu for the operator who wants one.
        assert!(products.contains_key("gm_s2_annual"));
        assert!(products.contains_key("gm_ls5_ls7_annual"));
        assert_eq!(sources["active"]["composite"]["year"], json!(2023));
        // The engine fetches imagery, not thematic products: a source it cannot
        // fetch must not be advertised, or the menu promises data no job brings.
        assert_eq!(
            as_object(&sources["fixed"]).len(),
            0,
            "{}",
            sources["fixed"]
        );
        for absent in ["alos", "crop_mask", "fc_ls", "rainfall", "wofs"] {
            assert!(
                !as_object(&sources["fixed"]).contains_key(absent),
                "{absent} is not fetched"
            );
        }
    }

    #[test]
    fn constraints_match_the_categories() {
        let constraints = as_object(&constraints());
        assert_eq!(constraints.len(), CATEGORIES.len());
        assert!(constraints["hazard"]
            .as_array()
            .expect("a list")
            .iter()
            .any(|name| name == "floodway"));
    }
}
