//! The catalogue of ready-made survey methods: named, versioned analyses the
//! engine provides, written as data.
//!
//! `analysis::run_overlay` scores rasters an operator prepared by hand — honest
//! but hollow, because every input had to be made outside the app. This module
//! ships the other half: four calibrated methods, one per catalogue domain,
//! each declaring its criteria, weights, exclusions, requirements and
//! limitations, so choosing an analysis is picking a named thing rather than
//! authoring rasters.
//!
//! Three rules hold the roster honest, and loading enforces all of them:
//!
//! * A criterion names a function `criteria` really implements and a source the
//!   workspace really holds — `dem`, `landcover`, `optical`, the catalogue's
//!   three `DATA_SOURCES`. Evidence the engine cannot derive (lineaments,
//!   rainfall, a regulatory floodway) belongs in `needs.requires`, where the
//!   plan reports it as unsatisfied: a criterion invented for it would be a
//!   score with nothing behind it.
//! * A criterion's key is a key of the catalogue's weight table for that
//!   domain, so a method never grows a vocabulary of its own.
//! * A method's own weights cover exactly its criteria and sum to 1: they are
//!   the method's calibration, not the category default.
//! * A constraint writes the classes that **survive** it. `criteria::keep_mask`
//!   keeps what it is given, so `open_water` — an exclusion — lists every
//!   WorldCover class but 80. Writing `keep: [80]` there would keep only the
//!   water: a mask is a whitelist, and the roster is written accordingly.
//!
//! The data is `data/methods.json`, carried in the binary and parsed once.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde_json::{json, Map, Value};

use crate::api::layers::LayerInfo;
use crate::catalogue;
use crate::criteria::{CriterionSpec, Direction};

const METHODS: &str = include_str!("../data/methods.json");

/// The sources a criterion or constraint may read: the catalogue's
/// `DATA_SOURCES`, and nothing else. A source is a promise about what the
/// workspace holds, so it cannot be invented per method.
pub const SOURCES: [&str; 3] = ["dem", "landcover", "optical"];

/// The filename tokens that plausibly carry a source. A layer called
/// `dem_cop30.tif` is a DEM; `s2_ndvi_2023.tif` is optical. This is a naming
/// convention, not a claim the engine can verify (see [`plan`]).
fn source_tokens(source: &str) -> &'static [&'static str] {
    match source {
        "dem" => &["dem"],
        "landcover" => &["landcover"],
        _ => &["s2", "sentinel", "optical", "band"],
    }
}

/// The words of a filename or of a requirement key, lowercased and split on
/// everything that is not alphanumeric: `rain_mean.tif` is `rain`, `mean`;
/// `lineament_density` is `lineament`, `density`.
fn words(text: &str) -> Vec<String> {
    text.to_ascii_lowercase()
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect()
}

/// Whether one word answers another: the same word, or the shorter one as the
/// first four characters of the longer. Four is what makes `rain` answer
/// `rainfall` and `lineaments` answer `lineament_density` — the abbreviations
/// geospatial filenames carry — while staying long enough that unrelated files
/// do not answer every key.
fn word_answers(key: &str, file: &str) -> bool {
    const SHORTEST: usize = 4;
    if key == file {
        return true;
    }
    key.len().min(file.len()) >= SHORTEST && (key.starts_with(file) || file.starts_with(key))
}

/// The `data/external` layer that answers one `needs.requires` key, if any.
///
/// This is the same kind of promise [`find_layer`] makes about sources — a
/// filename says a file is there, not that it is on the run's grid — but it is
/// what turns "prepare it before running" from a permanent warning into a
/// statement the engine can retract once the operator has prepared it.
fn requirement_layer<'a>(key: &str, layers: &'a [LayerInfo]) -> Option<&'a str> {
    let wanted = words(key);
    if wanted.is_empty() {
        return None;
    }
    let mut best: Option<(usize, &LayerInfo)> = None;
    for layer in layers.iter().filter(|layer| layer.group == "external") {
        let held = words(&layer.name);
        let answered = wanted
            .iter()
            .filter(|want| {
                held.iter()
                    .any(|have| word_answers(want.as_str(), have.as_str()))
            })
            .count();
        if answered == 0 {
            continue;
        }
        let better = match best {
            None => true,
            Some((score, _)) => answered > score,
        };
        if better {
            best = Some((answered, layer));
        }
    }
    best.map(|(_, layer)| layer.path.as_str())
}

/// One ready-made analysis, as the workspace should read it.
#[derive(Debug, Clone)]
pub struct Method {
    /// `<domain>.<slug>`, e.g. `minerals.orogenic-gold`.
    pub id: String,
    pub version: String,
    pub domain: String,
    pub title: String,
    pub summary: String,
    pub criteria: Vec<CriterionSpec>,
    pub constraints: Vec<CriterionSpec>,
    pub weights: BTreeMap<String, f64>,
    /// The layer requirements and the external inputs, verbatim: what the
    /// method needs and what the engine cannot supply.
    pub needs: Value,
    pub limitations: String,
    pub review: String,
}

/// The whole file: its version, and the methods in the order they are listed.
#[derive(Debug)]
struct Roster {
    version: String,
    methods: Vec<Method>,
}

/// Parse the shipped roster once, keeping the failure if it has one: a method
/// file that does not load must be a message, never an empty menu.
fn roster() -> &'static Result<Roster, String> {
    static PARSED: OnceLock<Result<Roster, String>> = OnceLock::new();
    PARSED.get_or_init(|| {
        serde_json::from_str::<Value>(METHODS)
            .map_err(|error| format!("data/methods.json is not valid JSON: {error}"))
            .and_then(|document| parse(&document))
    })
}

/// Every method the engine ships.
pub fn all() -> Result<Vec<Method>, String> {
    match roster() {
        Ok(roster) => Ok(roster.methods.clone()),
        Err(error) => Err(error.clone()),
    }
}

/// One method by id, or the list of ids there are.
pub fn get(id: &str) -> Result<Method, String> {
    let methods = all()?;
    let wanted = id.trim();
    match methods.iter().find(|method| method.id == wanted) {
        Some(method) => Ok(method.clone()),
        None => Err(format!(
            "no survey method '{wanted}'; this engine ships {}",
            methods
                .iter()
                .map(|method| method.id.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

/// `GET /methods` — the roster, grouped by domain in catalogue order.
pub fn list_json() -> Result<Value, String> {
    let roster = match roster() {
        Ok(roster) => roster,
        Err(error) => return Err(error.clone()),
    };
    let domains = catalogue::CATEGORIES
        .iter()
        .map(|domain| {
            let methods = roster
                .methods
                .iter()
                .filter(|method| method.domain == *domain)
                .map(|method| {
                    json!({
                        "id": method.id,
                        "version": method.version,
                        "title": method.title,
                        "summary": method.summary,
                        "needs": method.needs,
                        "limitations": method.limitations,
                        "criterionCount": method.criteria.len(),
                    })
                })
                .collect::<Vec<_>>();
            json!({
                "domain": domain,
                "label": domain_label(domain),
                "methods": methods,
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({ "version": roster.version, "domains": domains }))
}

/// `GET /methods/:id` — one method's full card.
pub fn method_json(method: &Method) -> Value {
    json!({
        "id": method.id,
        "version": method.version,
        "domain": method.domain,
        "title": method.title,
        "summary": method.summary,
        "criteria": method
            .criteria
            .iter()
            .map(CriterionSpec::to_json)
            .collect::<Vec<_>>(),
        "constraints": method
            .constraints
            .iter()
            .map(|constraint| json!({
                "name": constraint.key,
                "source": constraint.source,
                "fn": constraint.function,
                "params": constraint.params,
                "keep": constraint.classes,
            }))
            .collect::<Vec<_>>(),
        "weights": method.weights,
        "needs": method.needs,
        "limitations": method.limitations,
        "review": method.review,
    })
}

/// `GET /methods/:id/plan` — what this method needs and what this workspace
/// already holds.
///
/// The match is made on filenames — a layer whose name carries the criterion's
/// key, or failing that its source (`dem`, `landcover`, `s2|sentinel|optical|
/// band`) — which is enough to say "there is a DEM here" and nowhere near
/// enough to say the DEM is in the right projection, on the same grid, or of
/// the right date. That is a filename-level guess, not a CRS check: the run
/// refuses a mismatched grid and names both layers, and nothing else here can.
///
/// `ready` says the engine holds every layer a run needs. A method's `requires`
/// are separate: nothing this engine computes answers one, so each is resolved
/// against `data/external` — the folder the method's own limitations name — and
/// reported `present` when a file there carries it. That is a filename match,
/// like the sources above, and it is deliberately kept out of `ready`: the run
/// reads none of them, so an absent one is evidence the operator should chase,
/// not a run the engine refuses.
pub fn plan(method: &Method, layers: &[LayerInfo]) -> Value {
    // Per criterion first: the run needs to know which file each one means, and
    // this is the only place that resolution happens for it.
    let criterion_inputs = method
        .criteria
        .iter()
        .map(|spec| {
            let layer = find_layer(layers, spec);
            json!({
                "key": spec.key,
                "source": spec.source,
                "present": layer.is_some(),
                "layer": layer,
            })
        })
        .collect::<Vec<_>>();

    // The masks are resolved here too, before the per-source lines, because a
    // source the method only reads for a constraint is still a source it needs:
    // reporting "land cover: present" while no mask was found would send the
    // operator to press Run on something that cannot start.
    let constraint_inputs = method
        .constraints
        .iter()
        .map(|spec| {
            let layer = find_layer(layers, spec);
            json!({
                "key": spec.key,
                "source": spec.source,
                "present": layer.is_some(),
                "layer": layer,
            })
        })
        .collect::<Vec<_>>();

    // Then per source, which is how the card reads: one line for elevation, one
    // for land cover, one for imagery. A source is present only when every file
    // the method reads from it was found — one missing file stops the run, so
    // saying "dem: present" while a criterion has no layer would be a lie.
    let mut inputs: Vec<Value> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    let constraint_sources: Vec<&str> = method
        .constraints
        .iter()
        .map(|spec| spec.source.as_str())
        .collect();
    for source in SOURCES {
        let reading: Vec<&Value> = criterion_inputs
            .iter()
            .chain(constraint_inputs.iter())
            .filter(|entry| entry["source"] == json!(source))
            .collect();
        if reading.is_empty() && !constraint_sources.contains(&source) {
            continue;
        }
        let present = reading.iter().all(|entry| entry["present"] == json!(true));
        if !present && !missing.iter().any(|name| name == source) {
            missing.push(source.to_string());
        }
        let layer = reading
            .iter()
            .find_map(|entry| entry["layer"].as_str().map(str::to_string));
        // The product the method asked for, when it named one.
        let label = method
            .needs
            .get(source)
            .map(|value| match value {
                Value::String(one) => one.clone(),
                Value::Array(items) => items
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", "),
                _ => String::new(),
            })
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| source.to_string());
        inputs.push(json!({
            "key": source,
            "source": label,
            "present": present,
            "layer": layer,
        }));
    }

    let constraints = method
        .constraints
        .iter()
        .zip(&constraint_inputs)
        .map(|(spec, found)| {
            json!({
                "name": spec.key,
                "source": spec.source,
                "present": found["present"],
                "layer": found["layer"],
            })
        })
        .collect::<Vec<_>>();

    let requires = method
        .needs
        .get("requires")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .map(|entry| {
                    let key = entry
                        .get("key")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|key| !key.is_empty());
                    // Prepared by the operator, in the folder the limitations
                    // name: nothing this engine computes answers one of these.
                    let layer = key.and_then(|key| requirement_layer(key, layers));
                    json!({
                        "label": entry.get("label").cloned().unwrap_or(Value::Null),
                        "key": entry.get("key").cloned().unwrap_or(Value::Null),
                        "present": layer.is_some(),
                        "layer": layer,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    json!({
        "ready": missing.is_empty(),
        "missing": missing,
        "inputs": inputs,
        // The per-criterion resolution, which the run reads back: the card shows
        // sources, the runner needs files.
        "criterionInputs": criterion_inputs,
        // The mask resolution, which the run reads back the same way.
        "constraintInputs": constraint_inputs,
        "constraints": constraints,
        "requires": requires,
    })
}

/// The layer a criterion or constraint would read, by the filename rule in
/// [`plan`]. Shared with `analysis::run_method`, so a run resolves an unnamed
/// input exactly as the plan that promised it did.
pub(crate) fn find_layer(layers: &[LayerInfo], spec: &CriterionSpec) -> Option<String> {
    let key = spec.key.to_ascii_lowercase();
    let tokens = source_tokens(&spec.source);
    let mut best: Option<(u8, &LayerInfo)> = None;
    for layer in layers {
        // A previous run's output is evidence of nothing: it is a score, not a
        // measurement, and feeding one back in would launder a guess.
        if layer.group == "output" {
            continue;
        }
        let haystack = format!(
            "{} {}",
            layer.name.to_ascii_lowercase(),
            layer.id.to_ascii_lowercase()
        );
        let rank = if haystack.contains(&key) {
            0
        } else if tokens.iter().any(|token| haystack.contains(token)) {
            1
        } else {
            continue;
        };
        // A criterion that must be named for cannot fall back to "any layer of
        // this source": a blue band is not an iron-oxide index, and accepting it
        // would weight a number that means something else entirely.
        if spec.match_key && rank != 0 {
            continue;
        }
        let better = match best {
            None => true,
            Some((current, chosen)) => {
                rank < current || (rank == current && preferred(layer, chosen))
            }
        };
        if better {
            best = Some((rank, layer));
        }
    }
    best.map(|(_, layer)| layer.id.clone())
}

/// Which of two equally plausible layers to show: raw before external, then
/// the first in index order, so a plan is the same on every call.
fn preferred(candidate: &LayerInfo, chosen: &LayerInfo) -> bool {
    let rank = |group: &str| if group == "raw" { 0 } else { 1 };
    let (candidate_rank, chosen_rank) = (rank(&candidate.group), rank(&chosen.group));
    if candidate_rank != chosen_rank {
        return candidate_rank < chosen_rank;
    }
    candidate.id < chosen.id
}

fn domain_label(domain: &str) -> &'static str {
    match domain {
        "water" => "Water",
        "minerals" => "Minerals",
        "soil" => "Soil",
        _ => "Hazard",
    }
}

fn parse(document: &Value) -> Result<Roster, String> {
    let version = document
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|version| !version.is_empty())
        .ok_or_else(|| "data/methods.json needs a 'version'".to_string())?
        .to_string();
    let listed = document
        .get("methods")
        .and_then(Value::as_array)
        .ok_or_else(|| "data/methods.json needs a 'methods' array".to_string())?;
    let mut methods: Vec<Method> = Vec::with_capacity(listed.len());
    for (index, raw) in listed.iter().enumerate() {
        let method = method_from_json(raw).map_err(|error| format!("method #{index}: {error}"))?;
        if let Some(earlier) = methods.iter().find(|earlier| earlier.id == method.id) {
            return Err(format!(
                "method '{}' is declared twice (as method #{index} and '{}')",
                method.id, earlier.id
            ));
        }
        methods.push(method);
    }
    if methods.is_empty() {
        return Err("data/methods.json ships no methods".to_string());
    }
    Ok(Roster { version, methods })
}

fn method_from_json(raw: &Value) -> Result<Method, String> {
    let object = raw
        .as_object()
        .ok_or_else(|| "a method must be an object".to_string())?;
    let id = text(object, "id", "a method")?;
    let label = format!("method '{id}'");
    let version = text(object, "version", &label)?;
    let domain = text(object, "domain", &label)?;
    if !catalogue::CATEGORIES.contains(&domain.as_str()) {
        return Err(format!(
            "{label} names domain '{domain}', which is not one of {}",
            catalogue::CATEGORIES.join(", ")
        ));
    }
    // The id is the route: `GET /methods/:id`. A method filed under a domain it
    // is not named for would appear in the wrong menu of `/methods`.
    if !id.starts_with(&format!("{domain}.")) {
        return Err(format!(
            "{label} is not named '<domain>.<slug>' for its domain '{domain}'"
        ));
    }
    let title = text(object, "title", &label)?;
    let summary = text(object, "summary", &label)?;
    let limitations = text(object, "limitations", &label)?;
    // A method without a review statement is not a claim the engine may make
    // quietly, so the default is the loud one rather than an empty string.
    let review = object
        .get("review")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|review| !review.is_empty())
        .unwrap_or("field_verification_required")
        .to_string();

    let catalogue_inputs = catalogue::category_inputs(&domain);
    let mut criteria: Vec<CriterionSpec> = Vec::new();
    for raw in array(object, "criteria", &label)? {
        let spec = CriterionSpec::from_json(raw).map_err(|error| format!("{label}: {error}"))?;
        if !SOURCES.contains(&spec.source.as_str()) {
            return Err(format!(
                "{label}: criterion '{}' reads source '{}', which is not one of {}",
                spec.key,
                spec.source,
                SOURCES.join(", ")
            ));
        }
        if !catalogue_inputs.contains(&spec.key) {
            return Err(format!(
                "{label}: criterion '{}' is not a '{domain}' input of the catalogue; choose from {}",
                spec.key,
                catalogue_inputs.join(", ")
            ));
        }
        if spec.function == "class" && spec.classes.is_empty() {
            return Err(format!(
                "{label}: criterion '{}' is a class criterion that keeps no classes",
                spec.key
            ));
        }
        if criteria.iter().any(|earlier| earlier.key == spec.key) {
            return Err(format!("{label} declares criterion '{}' twice", spec.key));
        }
        criteria.push(spec);
    }
    if criteria.is_empty() {
        return Err(format!("{label} has no criteria"));
    }

    let offered = catalogue::constraints()
        .get(&domain)
        .and_then(Value::as_array)
        .map(|names| {
            names
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let mut constraints: Vec<CriterionSpec> = Vec::new();
    for raw in array(object, "constraints", &label)? {
        let spec = constraint_from_json(&label, raw, &offered)?;
        if constraints.iter().any(|earlier| earlier.key == spec.key) {
            return Err(format!("{label} declares constraint '{}' twice", spec.key));
        }
        constraints.push(spec);
    }

    let raw_weights = object
        .get("weights")
        .and_then(Value::as_object)
        .ok_or_else(|| format!("{label} needs a 'weights' object"))?;
    let mut weights: BTreeMap<String, f64> = BTreeMap::new();
    for (key, value) in raw_weights {
        let weight = value
            .as_f64()
            .ok_or_else(|| format!("{label}: weight '{key}' must be a number"))?;
        weights.insert(key.clone(), weight);
    }
    for criterion in &criteria {
        if !weights.contains_key(&criterion.key) {
            return Err(format!(
                "{label}: criterion '{}' has no weight; the method's weights are its calibration",
                criterion.key
            ));
        }
    }
    for key in weights.keys() {
        if !criteria.iter().any(|criterion| &criterion.key == key) {
            return Err(format!(
                "{label}: weight '{key}' names no criterion of this method"
            ));
        }
    }
    if weights
        .values()
        .any(|weight| !weight.is_finite() || *weight < 0.0)
    {
        return Err(format!("{label}: weights must be finite and non-negative"));
    }
    let total: f64 = weights.values().sum();
    if (total - 1.0).abs() > 1e-6 {
        return Err(format!(
            "{label}: weights sum to {total:.6}, not 1 — a method whose weights do not is a different method"
        ));
    }

    let needs = match object.get("needs") {
        None => json!({}),
        Some(needs) if needs.is_object() => needs.clone(),
        Some(_) => return Err(format!("{label}: 'needs' must be an object")),
    };
    validate_requires(&label, &needs)?;

    Ok(Method {
        id,
        version,
        domain,
        title,
        summary,
        criteria,
        constraints,
        weights,
        needs,
        limitations,
        review,
    })
}

/// A mask is a yes-or-no, so it is only `class` (which `criteria` parses, and
/// which needs `keep` values) or `range` (min/max, which `criteria::FUNCTIONS`
/// has no entry for and so is built here).
///
/// `class` lists the values that survive; a catalogue switch named for what it
/// excludes (`open_water`, `builtup`) therefore carries every other class.
/// `range` keeps `min <= value <= max` and carries no polarity.
fn constraint_from_json(
    label: &str,
    raw: &Value,
    offered: &[String],
) -> Result<CriterionSpec, String> {
    let object = raw
        .as_object()
        .ok_or_else(|| format!("{label}: a constraint must be an object"))?;
    let key = object
        .get("key")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .ok_or_else(|| format!("{label}: a constraint needs a 'key'"))?
        .to_string();
    if !offered.iter().any(|name| name == &key) {
        return Err(format!(
            "{label}: constraint '{key}' is not offered for this domain; the catalogue allows {}",
            if offered.is_empty() {
                "none".to_string()
            } else {
                offered.join(", ")
            }
        ));
    }
    let function = object
        .get("fn")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{label}: constraint '{key}' needs an 'fn'"))?;
    match function {
        "class" => {
            let spec =
                CriterionSpec::from_json(raw).map_err(|error| format!("{label}: {error}"))?;
            check_source(label, &spec)?;
            if spec.classes.is_empty() && spec.excludes.is_empty() {
                return Err(format!(
                    "{label}: constraint '{key}' is a class constraint with neither 'keep' nor 'exclude'"
                ));
            }
            Ok(spec)
        }
        "range" => {
            let source = object
                .get("source")
                .and_then(Value::as_str)
                .ok_or_else(|| format!("{label}: constraint '{key}' needs a 'source'"))?
                .to_string();
            let mut params: BTreeMap<String, f64> = BTreeMap::new();
            if let Some(raw) = object.get("params") {
                let map = raw.as_object().ok_or_else(|| {
                    format!("{label}: constraint '{key}': 'params' must be an object")
                })?;
                for (name, value) in map {
                    let number = value.as_f64().ok_or_else(|| {
                        format!("{label}: constraint '{key}': parameter '{name}' must be a number")
                    })?;
                    params.insert(name.clone(), number);
                }
            }
            let (min, max) = match (params.get("min"), params.get("max")) {
                (Some(min), Some(max)) => (*min, *max),
                _ => {
                    return Err(format!(
                        "{label}: range constraint '{key}' needs numeric 'min' and 'max'"
                    ))
                }
            };
            if !(min.is_finite() && max.is_finite()) || min > max {
                return Err(format!(
                    "{label}: range constraint '{key}' needs finite min <= max (received {min}, {max})"
                ));
            }
            let spec = CriterionSpec {
                key,
                source,
                function: "range".to_string(),
                // A mask has no polarity: `keep_mask` either keeps a pixel or
                // does not, and the direction would be a lie about that.
                direction: Direction::Benefit,
                params,
                classes: Vec::new(),
                excludes: Vec::new(),
                match_key: false,
            };
            check_source(label, &spec)?;
            Ok(spec)
        }
        other => Err(format!(
            "{label}: constraint '{key}' names '{other}', but a mask is only 'class' or 'range'"
        )),
    }
}

fn check_source(label: &str, spec: &CriterionSpec) -> Result<(), String> {
    if SOURCES.contains(&spec.source.as_str()) {
        return Ok(());
    }
    Err(format!(
        "{label}: '{}' reads source '{}', which is not one of {}",
        spec.key,
        spec.source,
        SOURCES.join(", ")
    ))
}

/// `requires` entries are what the operator must prepare themselves, so an
/// entry with no label is an order to look something up the engine will not
/// name.
fn validate_requires(label: &str, needs: &Value) -> Result<(), String> {
    let entries = match needs.get("requires") {
        None => return Ok(()),
        Some(Value::Array(entries)) => entries,
        Some(_) => return Err(format!("{label}: 'needs.requires' must be an array")),
    };
    for entry in entries {
        for field in ["key", "label"] {
            let value = entry
                .get(field)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            if value.is_none() {
                return Err(format!(
                    "{label}: a 'needs.requires' entry needs a non-empty '{field}'"
                ));
            }
        }
    }
    Ok(())
}

fn text(object: &Map<String, Value>, field: &str, label: &str) -> Result<String, String> {
    object
        .get(field)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("{label} needs a non-empty '{field}'"))
}

fn array<'a>(
    object: &'a Map<String, Value>,
    field: &str,
    label: &str,
) -> Result<&'a Vec<Value>, String> {
    object
        .get(field)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("{label} needs a '{field}' array"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "engine-methods-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(root.join("data/raw")).expect("workspace");
        std::fs::create_dir_all(root.join("data/external")).expect("workspace");
        std::fs::create_dir_all(root.join("outputs")).expect("workspace");
        root
    }

    /// A complete, valid one-method document, for the tests that break exactly
    /// one rule of it.
    fn document() -> Value {
        json!({
            "version": "1.0.0",
            "methods": [{
                "id": "minerals.orogenic-gold",
                "version": "1.0.0",
                "domain": "minerals",
                "title": "A method",
                "summary": "What it does.",
                "criteria": [
                    {
                        "key": "iron_oxide", "source": "optical", "fn": "minmax",
                        "direction": "benefit", "params": {}
                    }
                ],
                "constraints": [
                    { "key": "open_water", "source": "landcover", "fn": "class", "keep": [80] }
                ],
                "weights": { "iron_oxide": 1.0 },
                "needs": { "dem": "30 m", "requires": [] },
                "limitations": "What it cannot tell you.",
                "review": "field_verification_required"
            }]
        })
    }

    fn rejection(document: &Value) -> String {
        parse(document).expect_err("the roster must refuse this")
    }

    #[test]
    fn the_shipped_roster_parses_with_one_method_per_domain() {
        let methods = all().expect("the shipped roster loads");
        assert_eq!(methods.len(), catalogue::CATEGORIES.len());
        for category in catalogue::CATEGORIES {
            let only: Vec<&Method> = methods
                .iter()
                .filter(|method| method.domain == category)
                .collect();
            assert_eq!(only.len(), 1, "{category} has {} methods", only.len());
            assert!(
                only[0].id.starts_with(&format!("{category}.")),
                "{} is filed under {category}",
                only[0].id
            );
        }
    }

    #[test]
    fn every_shipped_method_is_calibrated_and_speaks_the_catalogue() {
        for method in all().expect("the shipped roster loads") {
            let total: f64 = method.weights.values().sum();
            assert!(
                (total - 1.0).abs() < 1e-6,
                "{} weights sum to {total}",
                method.id
            );
            assert_eq!(
                method.weights.len(),
                method.criteria.len(),
                "{} weights and criteria differ",
                method.id
            );
            let inputs = catalogue::category_inputs(&method.domain);
            for criterion in &method.criteria {
                assert!(
                    inputs.contains(&criterion.key),
                    "{}: '{}' is not a {} catalogue input",
                    method.id,
                    criterion.key,
                    method.domain
                );
                assert!(SOURCES.contains(&criterion.source.as_str()));
            }
            let offered = catalogue::constraints()[&method.domain]
                .as_array()
                .cloned()
                .unwrap_or_default();
            for constraint in &method.constraints {
                assert!(
                    offered.iter().any(|name| name == &constraint.key),
                    "{}: '{}' is not an offered {} constraint",
                    method.id,
                    constraint.key,
                    method.domain
                );
            }
            // Every shipped method has to say what it cannot do.
            assert!(!method.limitations.trim().is_empty(), "{}", method.id);
        }
    }

    #[test]
    fn the_roster_lists_domains_in_catalogue_order() {
        let listed = list_json().expect("the roster lists");
        assert_eq!(listed["version"], json!("1.0.0"));
        let domains = listed["domains"].as_array().expect("domains");
        assert_eq!(domains.len(), catalogue::CATEGORIES.len());
        for (index, category) in catalogue::CATEGORIES.iter().enumerate() {
            assert_eq!(domains[index]["domain"], json!(category));
            let methods = domains[index]["methods"].as_array().expect("methods");
            assert_eq!(methods.len(), 1, "{category}");
            assert!(methods[0]["criterionCount"].as_u64().unwrap_or(0) > 0);
        }
    }

    #[test]
    fn a_method_card_carries_its_arithmetic_and_its_limits() {
        let method = get("minerals.orogenic-gold").expect("the shipped method");
        let card = method_json(&method);
        assert_eq!(card["id"], json!(method.id));
        assert_eq!(card["version"], json!(method.version));
        assert_eq!(
            card["criteria"].as_array().expect("criteria").len(),
            method.criteria.len()
        );
        assert_eq!(
            card["constraints"][0]["name"],
            json!(method.constraints[0].key)
        );
        assert_eq!(card["review"], json!("field_verification_required"));
        assert!(card["limitations"].as_str().unwrap_or("").len() > 20);
    }

    #[test]
    fn an_unknown_method_lists_the_ones_there_are() {
        let error = get("minerals.epithermal-magic").expect_err("no such method");
        assert!(error.contains("minerals.orogenic-gold"), "{error}");
    }

    #[test]
    fn a_duplicate_id_is_refused() {
        let mut document = document();
        let first = document["methods"][0].clone();
        document["methods"]
            .as_array_mut()
            .expect("methods")
            .push(first);
        assert!(rejection(&document).contains("declared twice"));
    }

    #[test]
    fn an_unknown_domain_is_refused() {
        let mut document = document();
        document["methods"][0]["domain"] = json!("hydrology");
        assert!(rejection(&document).contains("is not one of"));
    }

    #[test]
    fn a_method_named_for_another_domain_is_refused() {
        let mut document = document();
        document["methods"][0]["id"] = json!("water.orogenic-gold");
        assert!(rejection(&document).contains("<domain>.<slug>"));
    }

    #[test]
    fn an_unknown_function_is_refused() {
        let mut document = document();
        document["methods"][0]["criteria"][0]["fn"] = json!("magic");
        assert!(rejection(&document).contains("magic"));
    }

    #[test]
    fn an_unknown_source_is_refused() {
        let mut document = document();
        document["methods"][0]["criteria"][0]["source"] = json!("radar");
        assert!(rejection(&document).contains("which is not one of dem, landcover, optical"));
    }

    #[test]
    fn a_criterion_outside_the_catalogue_weight_table_is_refused() {
        let mut document = document();
        document["methods"][0]["criteria"][0]["key"] = json!("gold_veins");
        document["methods"][0]["weights"] = json!({ "gold_veins": 1.0 });
        assert!(rejection(&document).contains("is not a 'minerals' input of the catalogue"));
    }

    #[test]
    fn an_unknown_constraint_is_refused() {
        let mut document = document();
        document["methods"][0]["constraints"][0]["key"] = json!("lava");
        assert!(rejection(&document).contains("is not offered for this domain"));
    }

    #[test]
    fn a_constraint_that_cannot_be_a_mask_is_refused() {
        let mut document = document();
        document["methods"][0]["constraints"][0]["fn"] = json!("sigmoid");
        assert!(rejection(&document).contains("only 'class' or 'range'"));
    }

    #[test]
    fn a_class_constraint_that_keeps_nothing_is_refused() {
        let mut document = document();
        document["methods"][0]["constraints"][0]["keep"] = json!([]);
        assert!(rejection(&document).contains("neither 'keep' nor 'exclude'"));
    }

    #[test]
    fn a_range_constraint_needs_both_bounds() {
        let mut document = document();
        document["methods"][0]["constraints"][0] = json!({
            "key": "very_steep", "source": "dem", "fn": "range",
            "params": { "max": 20 }
        });
        document["methods"][0]["domain"] = json!("hazard");
        document["methods"][0]["id"] = json!("hazard.flood-slope");
        document["methods"][0]["criteria"][0]["key"] = json!("flood_inundation");
        document["methods"][0]["criteria"][0]["source"] = json!("dem");
        document["methods"][0]["weights"] = json!({ "flood_inundation": 1.0 });
        let error = rejection(&document);
        assert!(error.contains("needs numeric 'min' and 'max'"), "{error}");
    }

    #[test]
    fn a_range_constraint_is_read_as_min_and_max() {
        // `range` is not a criterion function — `criteria::FUNCTIONS` has no
        // entry for it — so the mask parser builds the spec: it keeps
        // `min <= value <= max`, which is how a prepared slope raster says
        // "not very steep".
        let mut document = document();
        document["methods"][0]["domain"] = json!("hazard");
        document["methods"][0]["id"] = json!("hazard.flood-slope");
        document["methods"][0]["criteria"][0]["key"] = json!("flood_inundation");
        document["methods"][0]["criteria"][0]["source"] = json!("dem");
        document["methods"][0]["weights"] = json!({ "flood_inundation": 1.0 });
        document["methods"][0]["constraints"][0] = json!({
            "key": "very_steep", "source": "dem", "fn": "range",
            "params": { "min": 0, "max": 20 }
        });
        let roster = parse(&document).expect("a range mask is data");
        let constraint = &roster.methods[0].constraints[0];
        assert_eq!(constraint.function, "range");
        assert_eq!(constraint.params.get("min"), Some(&0.0));
        assert_eq!(constraint.params.get("max"), Some(&20.0));
        assert!(constraint.classes.is_empty());
    }

    #[test]
    fn weights_that_do_not_sum_to_one_are_refused() {
        let mut document = document();
        document["methods"][0]["weights"] = json!({ "iron_oxide": 0.9 });
        assert!(rejection(&document).contains("not 1"));
    }

    #[test]
    fn a_criterion_without_a_weight_is_refused() {
        let mut document = document();
        document["methods"][0]["weights"] = json!(null);
        assert!(rejection(&document).contains("weights"));
    }

    #[test]
    fn a_title_summary_or_limitation_is_mandatory() {
        for field in ["title", "summary", "limitations"] {
            let mut document = document();
            document["methods"][0][field] = json!("   ");
            let error = rejection(&document);
            assert!(error.contains(field), "{field}: {error}");
        }
    }

    #[test]
    fn a_requirement_without_a_label_is_refused() {
        let mut document = document();
        document["methods"][0]["needs"]["requires"] = json!([{ "key": "lineaments" }]);
        assert!(rejection(&document).contains("non-empty 'label'"));
    }

    #[test]
    fn plan_is_not_ready_on_an_empty_workspace_and_ready_once_layers_arrive() {
        let root = scratch("plan");
        let method = get("hazard.flood-slope").expect("the shipped hazard method");
        let bounds = [0.0, 0.0, 1.0, 1.0];

        let empty = plan(&method, &crate::api::layers::scan(&root, bounds, 32735));
        assert_eq!(empty["ready"], json!(false));
        let missing = empty["missing"].as_array().expect("missing");
        // The card says which source is absent, in the source's own words.
        assert!(missing.iter().any(|entry| entry.as_str() == Some("dem")));

        // The layers a terrain screen reads, named the way a workspace names
        // them; the constraint's land cover comes from data/external.
        for relative in [
            "data/raw/dem_cop30.tif",
            "data/external/landcover_worldcover_2021.tif",
        ] {
            crate::raster::write_geotiff_f32(&root.join(relative), 2, 2, &[0.0; 4], None)
                .expect("write layer");
        }
        let found = crate::api::layers::scan(&root, bounds, 32735);
        assert_eq!(found.len(), 2);
        let ready = plan(&method, &found);
        assert_eq!(ready["ready"], json!(true), "{ready}");
        assert_eq!(ready["missing"], json!([]));
        // The card gets one row per source this method reads, each naming the
        // file the run will read; the run's own resolution is kept beside it.
        let inputs = ready["inputs"].as_array().expect("inputs");
        // Two sources on the card: the terrain the criteria read, and the land
        // cover the constraint cuts — an operator needs to see both.
        assert_eq!(inputs.len(), 2);
        let dem = inputs
            .iter()
            .find(|input| input["key"] == json!("dem"))
            .expect("a dem row");
        assert_eq!(dem["present"], json!(true));
        assert_eq!(dem["layer"], json!("data/raw/dem_cop30.tif"));
        let landcover = inputs
            .iter()
            .find(|input| input["key"] == json!("landcover"))
            .expect("a landcover row");
        assert_eq!(landcover["present"], json!(true));

        let criterion_inputs = ready["criterionInputs"]
            .as_array()
            .expect("criterionInputs");
        assert_eq!(criterion_inputs.len(), method.criteria.len());
        for input in criterion_inputs {
            assert_eq!(input["present"], json!(true));
            assert_eq!(input["layer"], json!("data/raw/dem_cop30.tif"));
        }
        assert_eq!(
            ready["constraints"][0]["layer"],
            json!("data/external/landcover_worldcover_2021.tif")
        );
        // What this engine cannot derive is reported, never quietly dropped.
        let requires = ready["requires"].as_array().expect("requires");
        assert!(!requires.is_empty());
        assert!(requires
            .iter()
            .all(|entry| entry["present"] == json!(false)));
        std::fs::remove_dir_all(root).ok();
    }

    /// The bug this guards: `landcover` is read only by the masks in the hazard
    /// method, and a per-source line computed from the criteria alone had no
    /// entry for it — so "land cover: present" was emitted for a source with no
    /// file, and Run could only fail. A source is absent when any file the
    /// method reads from it is absent, whichever half of the card asked.
    #[test]
    fn a_source_read_only_for_a_mask_is_absent_when_the_mask_is() {
        let root = scratch("mask-only-source");
        let method = get("hazard.flood-slope").expect("the shipped hazard method");
        let bounds = [0.0, 0.0, 1.0, 1.0];
        crate::raster::write_geotiff_f32(
            &root.join("data/raw/dem_cop30.tif"),
            2,
            2,
            &[0.0; 4],
            None,
        )
        .expect("write dem");

        let found = crate::api::layers::scan(&root, bounds, 32735);
        let planned = plan(&method, &found);

        let landcover = planned["inputs"]
            .as_array()
            .expect("inputs")
            .iter()
            .find(|input| input["key"] == json!("landcover"))
            .expect("the mask's source still gets a row");
        assert_eq!(landcover["present"], json!(false));
        assert_eq!(landcover["layer"], json!(null));
        assert!(
            planned["missing"]
                .as_array()
                .expect("missing")
                .iter()
                .any(|entry| entry.as_str() == Some("landcover")),
            "{}",
            planned["missing"]
        );
        assert_eq!(planned["ready"], json!(false));
        // The mask itself is resolved on the card, not only as a source.
        assert_eq!(planned["constraintInputs"][0]["key"], json!("open_water"));
        assert_eq!(planned["constraintInputs"][0]["present"], json!(false));
        std::fs::remove_dir_all(root).ok();
    }

    /// A word answers another when it is the same word or the first four
    /// characters of it: that is what lets `rain_mean.tif` satisfy the roster's
    /// `rainfall` requirement and `lineaments.tif` its `lineament_density` one,
    /// without letting any old file answer any key.
    #[test]
    fn a_requirement_word_answers_the_file_words_that_carry_it() {
        assert!(word_answers("ndvi", "ndvi"));
        assert!(word_answers("rainfall", "rain"));
        assert!(word_answers("rain", "rainfall"));
        assert!(word_answers("lineament", "lineaments"));
        assert!(
            !word_answers("rainfall", "rainy"),
            "a near miss is not a match"
        );
        assert!(!word_answers("dem", "landcover"));
        assert!(
            !word_answers("ndv", "ndvi"),
            "three letters promise nothing"
        );
    }

    /// The requirement the operator has prepared is the one the card can stop
    /// warning about; the ones still absent stay absent, and neither turns the
    /// plan unready — the run reads none of them.
    #[test]
    fn a_prepared_requirement_is_reported_present_and_named() {
        let root = scratch("requirement-present");
        let method = get("water.recharge-infiltration").expect("the shipped water method");
        // The engine's own rainfall product, moved where the method's
        // limitations tell the operator to put it.
        crate::raster::write_geotiff_f32(
            &root.join("data/external/rain_mean.tif"),
            2,
            2,
            &[1.0; 4],
            None,
        )
        .expect("write rainfall");
        let found = crate::api::layers::scan(&root, [0.0, 0.0, 1.0, 1.0], 32735);

        let planned = plan(&method, &found);
        let requires = planned["requires"].as_array().expect("requires");
        let rainfall = requires
            .iter()
            .find(|entry| entry["key"] == json!("rainfall"))
            .expect("the rainfall requirement");
        assert_eq!(rainfall["present"], json!(true), "{planned}");
        assert_eq!(rainfall["layer"], json!("data/external/rain_mean.tif"));

        let lineaments = requires
            .iter()
            .find(|entry| entry["key"] == json!("lineament_density"))
            .expect("the lineament requirement");
        assert_eq!(lineaments["present"], json!(false));
        assert_eq!(lineaments["layer"], json!(null));

        // Advisory either way: this method also has no layers at all here, so
        // the plan is unready for reasons of its own.
        assert_eq!(planned["ready"], json!(false));
        std::fs::remove_dir_all(root).ok();
    }

    /// A requirement with no key names something no filename can answer — an
    /// AOI, a cell size. The roster refuses to ship one (a key is required), so
    /// this is the plan's own guard: reported, never guessed at from its label.
    #[test]
    fn a_requirement_without_a_key_is_never_present() {
        let root = scratch("requirement-no-key");
        let method = Method {
            id: "water.recharge-infiltration".to_string(),
            version: "1.0.0".to_string(),
            domain: "water".to_string(),
            title: "A method".to_string(),
            summary: String::new(),
            criteria: Vec::new(),
            constraints: Vec::new(),
            weights: BTreeMap::new(),
            needs: json!({ "requires": [{ "label": "A surveyed AOI" }] }),
            limitations: String::new(),
            review: "field_verification_required".to_string(),
        };
        crate::raster::write_geotiff_f32(
            &root.join("data/external/a_surveyed_aoi.tif"),
            2,
            2,
            &[0.0; 4],
            None,
        )
        .expect("write layer");
        let found = crate::api::layers::scan(&root, [0.0, 0.0, 1.0, 1.0], 32735);

        let planned = plan(&method, &found);
        let requires = planned["requires"].as_array().expect("requires");
        assert_eq!(requires[0]["present"], json!(false));
        assert_eq!(requires[0]["layer"], json!(null));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_plans_layer_is_the_one_named_for_the_criterion() {
        let root = scratch("criterion-name");
        let method = get("minerals.orogenic-gold").expect("the shipped minerals method");
        for relative in [
            "data/raw/dem_cop30.tif",
            "data/raw/landcover_worldcover_2021.tif",
            "data/external/s2_iron_oxide_2023.tif",
            "data/external/s2_hydroxyl_clay_2023.tif",
            "data/external/s2_ferrous_mafic_2023.tif",
        ] {
            crate::raster::write_geotiff_f32(&root.join(relative), 2, 2, &[0.0; 4], None)
                .expect("write layer");
        }
        let found = crate::api::layers::scan(&root, [0.0, 0.0, 1.0, 1.0], 32735);
        let planned = plan(&method, &found);
        assert_eq!(planned["ready"], json!(true), "{planned}");
        assert_eq!(
            planned["criterionInputs"][0]["layer"],
            json!("data/external/s2_iron_oxide_2023.tif")
        );
        assert_eq!(
            planned["criterionInputs"][1]["layer"],
            json!("data/external/s2_hydroxyl_clay_2023.tif")
        );
        assert_eq!(
            planned["criterionInputs"][3]["layer"],
            json!("data/raw/dem_cop30.tif")
        );
        // Three sources on the card — imagery, terrain, and the land cover the
        // constraints cut — all present.
        let inputs = planned["inputs"].as_array().expect("inputs");
        assert_eq!(inputs.len(), 3);
        assert!(inputs.iter().all(|input| input["present"] == json!(true)));
        std::fs::remove_dir_all(root).ok();
    }

    /// Every shipped constraint is written as an exclusion, so a land-cover
    /// class the roster has never heard of survives instead of vanishing.
    #[test]
    fn a_shipped_constraint_cuts_its_own_class_and_keeps_the_rest() {
        let landcover = crate::raster::Raster {
            width: 4,
            height: 1,
            bands: vec![vec![10.0, 50.0, 80.0, 90.0]],
            band_names: vec!["class".to_string()],
            georef: None,
        };
        for method in all().expect("the roster loads") {
            for constraint in &method.constraints {
                assert!(
                    constraint.classes.is_empty() && !constraint.excludes.is_empty(),
                    "{}: constraint '{}' is a whitelist; write what it cuts instead",
                    method.id,
                    constraint.key
                );
                let kept =
                    crate::criteria::keep_mask(constraint, &landcover).expect("a class mask");
                // Whatever it cuts is absent from the mask, and forest (10) is
                // never cut by any of the shipped exclusions.
                assert!(kept[0], "{}: {} cut forest", method.id, constraint.key);
                for (index, cut) in [(1, 50_i64), (2, 80), (3, 90)] {
                    let is_cut_class = constraint.excludes.contains(&cut);
                    assert_eq!(
                        kept[index], !is_cut_class,
                        "{}: {} treated class {cut} wrongly",
                        method.id, constraint.key
                    );
                }
            }
        }
    }

    /// An index the engine does not derive has to be demanded from the
    /// operator, in the card, not silently replaced by another optical layer.
    #[test]
    fn a_criterion_the_engine_cannot_derive_demands_a_prepared_layer() {
        for method in all().expect("the roster loads") {
            let demands = method.criteria.iter().filter(|spec| spec.match_key).count();
            if demands == 0 {
                continue;
            }
            let requires = method
                .needs
                .get("requires")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            assert!(
                !requires.is_empty(),
                "{}: {demands} criteria must be named for, yet nothing is required",
                method.id
            );
            assert!(
                requires.iter().any(|entry| entry
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .contains("data/external")),
                "{}: a requirement has to say where the layer goes",
                method.id
            );
            assert!(
                method.limitations.contains("externally prepared"),
                "{}: the card must say a criterion is prepared outside",
                method.id
            );
        }
    }

    #[test]
    fn a_previous_output_is_never_taken_for_an_input() {
        let root = scratch("output");
        let method = get("hazard.flood-slope").expect("the shipped hazard method");
        for relative in [
            "outputs/dem_suitability_1.tif",
            "outputs/landcover_suitability_1.tif",
        ] {
            crate::raster::write_geotiff_f32(&root.join(relative), 1, 1, &[0.5], None)
                .expect("write output");
        }
        let found = crate::api::layers::scan(&root, [0.0, 0.0, 1.0, 1.0], 32735);
        let planned = plan(&method, &found);
        assert_eq!(planned["ready"], json!(false), "{planned}");
        std::fs::remove_dir_all(root).ok();
    }
}
