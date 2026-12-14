//! The HTTP surface the Sandbox speaks.
//!
//! Field for field, this is the contract in `apps/web/src/features/workbench/types.ts`.
//! The routes that need the raster pipeline answer `501` with a message naming
//! what is missing rather than an empty result, so the client can say so.

pub mod files;
pub mod layers;

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::catalogue;
use crate::geo::TargetRequest;
use crate::state::{self, AppState};
use crate::workspace;

/// A failure the client can show: FastAPI's shape, `{"detail": "..."}`.
pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: message.into(),
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            message: message.into(),
        }
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            message: message.into(),
        }
    }

    /// Not ported yet, and the message says so in the operator's terms.
    pub fn not_ported(what: &str) -> Self {
        Self {
            status: StatusCode::NOT_IMPLEMENTED,
            message: format!(
                "{what} is part of the raster pipeline, which this engine build does not carry yet. \
                 The workspace, layers, settings and files are served; fetching and survey scoring arrive next."
            ),
        }
    }

    pub fn internal(error: impl std::fmt::Display) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            message: error.to_string(),
        }
    }
}

impl From<String> for ApiError {
    fn from(message: String) -> Self {
        Self::bad_request(message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "detail": self.message }))).into_response()
    }
}

/// The whole engine, with CORS for a browser Sandbox and a trace per request.
pub fn router(state: Arc<AppState>) -> Router {
    let origin = state.config.cors_origin.clone();
    let cors = if origin == "*" {
        CorsLayer::new()
            .allow_origin(Any)
            .allow_methods(Any)
            .allow_headers(Any)
    } else {
        let parsed = origin
            .parse::<axum::http::HeaderValue>()
            .unwrap_or_else(|_| axum::http::HeaderValue::from_static("*"));
        CorsLayer::new()
            .allow_origin(parsed)
            .allow_methods(Any)
            .allow_headers(Any)
    };

    let guarded = Router::new()
        .route("/status", get(status))
        .route("/sources", get(sources))
        .route("/presets", get(presets))
        .route("/constraints", get(constraints))
        .route("/coverage", get(coverage))
        .route("/weights", get(weights).post(set_weights))
        .route("/target", post(set_target))
        .route("/layers", get(scan_layers))
        .route(
            "/layers/upload",
            post(not_ported("Uploading a raster layer")),
        )
        .route("/layers/:id/stats", get(layer_stats))
        .route("/layers/:id", delete(not_ported("Deleting a layer")))
        .route("/tiles/:layer/:z/:x/:y", get(not_ported("Map tiling")))
        .route("/tiles-rgb/:layer/:z/:x/:y", get(not_ported("Map tiling")))
        .route("/identify", get(not_ported("Identify at a point")))
        .route("/geodetic", get(not_ported("Geodetic reads")))
        .route("/sites", get(not_ported("Survey site tables")))
        .route("/files", get(files::list))
        .route("/files/:name", get(files::download))
        .route(
            "/artifacts/restore",
            post(not_ported("Restoring from the archive")),
        )
        .route("/ws", get(files::ws_listing).delete(files::ws_delete))
        .route("/ws/folder", post(files::ws_folder))
        .route("/ws/rename", post(files::ws_rename))
        .route("/ws/move", post(files::ws_move))
        .route("/ws/copy", post(files::ws_copy))
        .route("/ws/upload", put(files::ws_upload))
        .route(
            "/ws/text",
            get(files::ws_text)
                .post(files::ws_create_text)
                .put(files::ws_save_text),
        )
        .route("/scripts", get(scripts))
        .route(
            "/scripts/:name",
            get(script).put(save_script).delete(delete_script),
        )
        .route("/settings/secrets", get(secrets).post(set_secrets))
        .route("/settings/token", post(set_token))
        .route("/outcomes", get(outcomes).post(record_outcome))
        .route(
            "/console/restart",
            post(not_ported("Restarting the console")),
        )
        .route("/cache/clear", post(not_ported("Clearing the fetch cache")))
        .route("/fetch", post(not_ported("Fetching layers")))
        .route("/run", post(not_ported("Running a survey")))
        .route("/timeseries", post(not_ported("The time-series tool")))
        .route("/dossier", post(not_ported("Building a dossier")))
        .route("/exec", post(not_ported("The console runner")))
        .route("/jobs/:id", get(not_ported("Job results")))
        .route("/jobs/:id/events", get(not_ported("Job events")))
        .layer(middleware::from_fn_with_state(state.clone(), require_token));

    Router::new()
        .route("/health", get(health))
        .merge(guarded)
        .layer(TraceLayer::new_for_http())
        .layer(cors)
        .with_state(state)
}

/// A bearer token, or `?token=`, when the operator set a shared secret.
async fn require_token(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    request: axum::extract::Request,
    next: middleware::Next,
) -> Result<Response, ApiError> {
    let expected = match &state.config.token {
        Some(token) => token.clone(),
        None => return Ok(next.run(request).await),
    };

    let presented = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            request
                .uri()
                .query()
                .and_then(|query| {
                    query
                        .split('&')
                        .find_map(|pair| pair.strip_prefix("token="))
                })
                .map(|value| value.split('&').next().unwrap_or(value).to_string())
        });

    let presented = match presented {
        Some(token) => token,
        None => {
            return Err(ApiError::unauthorized(
                "this engine needs a bearer token: a session token, or ENGINE_API_TOKEN",
            ))
        }
    };

    // The operator's secret first: it is a constant comparison and needs no
    // network. Then the caller's own Supabase session, which is what a browser
    // has and what the engine verifies against the project's published keys.
    if presented == expected {
        return Ok(next.run(request).await);
    }
    match state.verifier.verify(&presented).await {
        Ok(_claims) => Ok(next.run(request).await),
        Err(rejection) => Err(ApiError::unauthorized(format!(
            "this engine did not accept that token: {rejection}"
        ))),
    }
}

/// Bytes per folder, for the cache readout in the status bar.
fn directory_size(directory: &std::path::Path) -> (u64, u64) {
    let mut bytes = 0;
    let mut files = 0;
    if let Ok(read) = std::fs::read_dir(directory) {
        for item in read.flatten() {
            let path = item.path();
            match item.metadata() {
                Ok(meta) if meta.is_dir() => {
                    let (nested_bytes, nested_files) = directory_size(&path);
                    bytes += nested_bytes;
                    files += nested_files;
                }
                Ok(meta) => {
                    bytes += meta.len();
                    files += 1;
                }
                Err(_) => {}
            }
        }
    }
    (bytes, files)
}

fn coverage_for(state: &AppState, lat: f64, lon: f64, half_deg: f64) -> Value {
    let saved = state::read_json(&state.config.secrets_path()).unwrap_or(Value::Null);
    let has_de_africa = saved
        .get("de_africa_token")
        .and_then(Value::as_str)
        .map(|token| !token.trim().is_empty())
        .unwrap_or(false)
        || std::env::var("DEAFRICA_SANDBOX_API_KEY").is_ok();

    json!({
        "latitude": lat,
        "longitude": lon,
        "bbox_wgs84": [lon - half_deg, lat - half_deg, lon + half_deg, lat + half_deg],
        "providers": [
            {
                "id": "de_africa",
                "label": "Digital Earth Africa",
                "available": has_de_africa,
                "detail": if has_de_africa {
                    "a workspace token is saved; Sentinel-2, Landsat, DEM and land cover are served from here"
                } else {
                    "no DE Africa token saved — add one in Settings → Secrets"
                },
            },
            {
                "id": "copernicus_dem",
                "label": "Copernicus DEM",
                "available": true,
                "detail": "public, no credential needed",
            },
            {
                "id": "esa_worldcover",
                "label": "ESA WorldCover",
                "available": true,
                "detail": "public, no credential needed",
            },
        ],
        "recommended": "de_africa",
        "note": "Which coverages can serve this AOI. Fetching them arrives with the raster pipeline.",
    })
}

async fn health(State(state): State<Arc<AppState>>) -> Json<Value> {
    let config = &state.config;
    let (raw_bytes, raw_files) = directory_size(&config.raw_dir());
    let (out_bytes, out_files) = directory_size(&config.out_dir());
    let aoi = state.aoi_info();
    let saved = state::read_json(&config.secrets_path()).unwrap_or(Value::Null);
    let has_api_key = saved
        .get("de_africa_token")
        .and_then(Value::as_str)
        .map(|token| !token.trim().is_empty())
        .unwrap_or(false)
        || std::env::var("DEAFRICA_SANDBOX_API_KEY").is_ok();
    let sources = catalogue::sources();

    Json(json!({
        "status": "ok",
        "runtime": format!("sitesurveyor-engine {}", env!("CARGO_PKG_VERSION")),
        "aoi": aoi,
        "client": state.aoi.read().expect("aoi lock").client.clone(),
        "has_api_key": has_api_key,
        "auth_required": config.token.is_some(),
        "dirs": {
            "raw": config.raw_dir().display().to_string(),
            "external": config.external_dir().display().to_string(),
            "out": config.out_dir().display().to_string(),
        },
        "cache": {
            "raw_bytes": raw_bytes,
            "raw_files": raw_files,
            "out_bytes": out_bytes,
            "out_files": out_files,
        },
        "sources": sources["active"]["sources"],
        "composite": sources["active"]["composite"],
        "coverage": coverage_for(&state, aoi.lat, aoi.lon, aoi.half_deg),
    }))
}

#[derive(Debug, Deserialize)]
struct CoverageQuery {
    lat: f64,
    lon: f64,
    #[serde(default)]
    half_deg: Option<f64>,
}

async fn coverage(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CoverageQuery>,
) -> Json<Value> {
    let half_deg = query
        .half_deg
        .unwrap_or_else(|| state.aoi.read().expect("aoi lock").half_deg);
    Json(coverage_for(&state, query.lat, query.lon, half_deg))
}

async fn status(State(state): State<Arc<AppState>>) -> Json<Value> {
    let aoi = state.aoi_info();
    let found = layers::scan(&state.config.root, aoi.bbox_wgs84, aoi.epsg);
    let names: Vec<String> = found
        .iter()
        .map(|layer| layer.name.to_ascii_lowercase())
        .collect();

    let categories: Vec<Value> = catalogue::CATEGORIES
        .iter()
        .map(|category| {
            let inputs = catalogue::category_inputs(category);
            let missing: Vec<&String> = inputs
                .iter()
                .filter(|input| {
                    let needle = input.replace('_', " ").to_ascii_lowercase();
                    !names.iter().any(|name| {
                        name.contains(&needle) || name.contains(&input.to_ascii_lowercase())
                    })
                })
                .collect();
            json!({
                "category": category,
                "required": inputs.len(),
                "missing": missing,
                "ready": missing.is_empty(),
            })
        })
        .collect();

    let outputs = workspace::artifacts(&state.config.out_dir())
        .into_iter()
        .map(|artifact| artifact.name)
        .collect::<Vec<_>>();
    let saved = state::read_json(&state.config.secrets_path()).unwrap_or(Value::Null);
    let has_api_key = saved
        .get("de_africa_token")
        .and_then(Value::as_str)
        .map(|token| !token.trim().is_empty())
        .unwrap_or(false)
        || std::env::var("DEAFRICA_SANDBOX_API_KEY").is_ok();

    Json(json!({
        "categories": categories,
        "has_api_key": has_api_key,
        "outputs": outputs,
    }))
}

async fn sources() -> Json<Value> {
    Json(catalogue::sources())
}

async fn presets() -> Json<Value> {
    Json(catalogue::presets())
}

async fn constraints() -> Json<Value> {
    Json(catalogue::constraints())
}

async fn weights(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(state.weight_sets())
}

#[derive(Debug, Deserialize)]
struct WeightPayload {
    weights: Value,
}

/// Accept a weight edit only when it names real categories and inputs, with
/// positive numbers: a survey's score is these numbers, and a typo in them is a
/// wrong map that looks right.
async fn set_weights(
    State(state): State<Arc<AppState>>,
    Json(payload): Json<WeightPayload>,
) -> Result<Json<Value>, ApiError> {
    let defaults = catalogue::default_weights();
    let submitted = payload
        .weights
        .as_object()
        .ok_or_else(|| ApiError::bad_request("weights must be an object of category -> inputs"))?;

    let mut cleaned = Map::new();
    for (category, values) in submitted {
        let known = defaults
            .get(category)
            .ok_or_else(|| ApiError::bad_request(format!("unknown category '{category}'")))?;
        let inputs = values.as_object().ok_or_else(|| {
            ApiError::bad_request(format!("weights for '{category}' must be an object"))
        })?;
        let known_inputs = known.as_object().cloned().unwrap_or_default();
        let mut accepted = Map::new();
        for (input, weight) in inputs {
            if !known_inputs.contains_key(input) {
                return Err(ApiError::bad_request(format!(
                    "'{input}' is not an input of '{category}'; choose from {}",
                    known_inputs.keys().cloned().collect::<Vec<_>>().join(", ")
                )));
            }
            let number = weight.as_f64().ok_or_else(|| {
                ApiError::bad_request(format!("weight for '{category}.{input}' must be a number"))
            })?;
            if !number.is_finite() || number < 0.0 {
                return Err(ApiError::bad_request(format!(
                    "weight for '{category}.{input}' must be zero or more"
                )));
            }
            accepted.insert(input.clone(), json!(number));
        }
        // A category's weights are the model's inputs. Accepting a subset would
        // silently drop inputs from the score and still sum to one.
        if accepted.len() != known_inputs.len() {
            let missing: Vec<&String> = known_inputs
                .keys()
                .filter(|input| !accepted.contains_key(*input))
                .collect();
            return Err(ApiError::bad_request(format!(
                "'{category}' needs every input; missing {}",
                missing
                    .iter()
                    .map(|input| input.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            )));
        }
        let total: f64 = accepted.values().filter_map(Value::as_f64).sum();
        if !(0.9..=1.1).contains(&total) {
            return Err(ApiError::bad_request(format!(
                "'{category}' weights sum to {total:.3}; they must sum to 1"
            )));
        }
        cleaned.insert(category.clone(), Value::Object(accepted));
    }

    if cleaned.is_empty() {
        return Err(ApiError::bad_request("no weights were submitted"));
    }

    let next = Value::Object(cleaned);
    state::write_json(&state.config.weights_path(), &next).map_err(ApiError::internal)?;
    *state.weights.write().expect("weights lock") = next.clone();
    Ok(Json(next))
}

async fn set_target(
    State(state): State<Arc<AppState>>,
    Json(request): Json<TargetRequest>,
) -> Result<Json<Value>, ApiError> {
    let applied = state
        .aoi
        .read()
        .expect("aoi lock")
        .apply(&request)
        .map_err(ApiError::bad_request)?;
    let info = applied.info(state.config.cell_m);
    *state.aoi.write().expect("aoi lock") = applied;
    Ok(Json(json!(info)))
}

async fn scan_layers(State(state): State<Arc<AppState>>) -> Json<Value> {
    let aoi = state.aoi_info();
    Json(json!(layers::scan(
        &state.config.root,
        aoi.bbox_wgs84,
        aoi.epsg
    )))
}

#[derive(Debug, Deserialize)]
struct StatsQuery {
    #[serde(default)]
    cmap: Option<String>,
}

async fn layer_stats(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<StatsQuery>,
) -> Result<Json<Value>, ApiError> {
    let id = percent_decode(&id);
    let stats = layers::stats(&state.config.root, &id, query.cmap)?;
    Ok(Json(json!(stats)))
}

/// The engine secret names the Settings → Secrets panel can set.
const SECRET_KEYS: [&str; 2] = ["sliderule_api_key", "earthdata_token"];

fn secrets_report(state: &AppState) -> Value {
    let saved = state::read_json(&state.config.secrets_path()).unwrap_or(Value::Null);
    let mut report = Map::new();
    for key in SECRET_KEYS {
        let from_file = saved
            .get(key)
            .and_then(Value::as_str)
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false);
        let from_env = std::env::var(key.to_uppercase()).is_ok();
        let source = if from_file {
            "saved"
        } else if from_env {
            "environment"
        } else {
            "none"
        };
        report.insert(
            key.to_string(),
            json!({ "configured": source != "none", "source": source }),
        );
    }
    json!({ "secrets": report })
}

async fn secrets(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(secrets_report(&state))
}

async fn set_secrets(
    State(state): State<Arc<AppState>>,
    Json(payload): Json<Map<String, Value>>,
) -> Result<Json<Value>, ApiError> {
    let path = state.config.secrets_path();
    let mut saved = state::read_json(&path).unwrap_or_else(|| json!({}));
    let stored = saved
        .as_object_mut()
        .ok_or_else(|| ApiError::internal("secrets.json is not an object"))?;

    for (key, value) in payload {
        if !SECRET_KEYS.contains(&key.as_str()) {
            return Err(ApiError::bad_request(format!(
                "'{key}' is not an engine secret; choose from {}",
                SECRET_KEYS.join(", ")
            )));
        }
        let text = value.as_str().unwrap_or_default().trim().to_string();
        if text.is_empty() {
            stored.remove(&key);
        } else {
            stored.insert(key, Value::String(text));
        }
    }

    state::write_json(&path, &saved).map_err(ApiError::internal)?;
    Ok(Json(secrets_report(&state)))
}

#[derive(Debug, Deserialize)]
struct TokenPayload {
    #[serde(default)]
    token: String,
}

/// The DE Africa token a workspace saved: the one credential a survey needs.
async fn set_token(
    State(state): State<Arc<AppState>>,
    Json(payload): Json<TokenPayload>,
) -> Result<Json<Value>, ApiError> {
    let path = state.config.secrets_path();
    let mut saved = state::read_json(&path).unwrap_or_else(|| json!({}));
    let stored = saved
        .as_object_mut()
        .ok_or_else(|| ApiError::internal("secrets.json is not an object"))?;
    let token = payload.token.trim().to_string();
    if token.is_empty() {
        stored.remove("de_africa_token");
    } else {
        stored.insert("de_africa_token".to_string(), Value::String(token));
    }
    state::write_json(&path, &saved).map_err(ApiError::internal)?;

    let configured = saved
        .get("de_africa_token")
        .and_then(Value::as_str)
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false);
    Ok(Json(json!({
        "configured": configured,
        "source": if configured { "user" } else { "none" },
    })))
}

fn script_files(directory: &std::path::Path) -> Vec<Value> {
    let mut scripts = Vec::new();
    if let Ok(read) = std::fs::read_dir(directory) {
        for item in read.flatten() {
            if let Ok(meta) = item.metadata() {
                if !meta.is_file() {
                    continue;
                }
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|elapsed| elapsed.as_secs())
                    .unwrap_or(0);
                scripts.push(json!({
                    "name": item.file_name().to_string_lossy(),
                    "size_bytes": meta.len(),
                    "mtime": mtime,
                }));
            }
        }
    }
    scripts
}

async fn scripts(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!(script_files(&state.config.scripts_dir())))
}

fn script_path(directory: &std::path::Path, name: &str) -> Result<std::path::PathBuf, ApiError> {
    let decoded = percent_decode(name);
    if decoded.contains('/') || decoded.contains('\\') || decoded.contains("..") {
        return Err(ApiError::bad_request("a script name is one file name"));
    }
    std::fs::create_dir_all(directory).map_err(ApiError::internal)?;
    Ok(directory.join(decoded))
}

async fn script(
    State(state): State<Arc<AppState>>,
    AxumPath(name): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    let path = script_path(&state.config.scripts_dir(), &name)?;
    let code = std::fs::read_to_string(&path)
        .map_err(|error| ApiError::not_found(format!("no saved script '{name}': {error}")))?;
    Ok(Json(json!({ "code": code })))
}

async fn save_script(
    State(state): State<Arc<AppState>>,
    AxumPath(name): AxumPath<String>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let path = script_path(&state.config.scripts_dir(), &name)?;
    let code = payload
        .get("code")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::bad_request("a script body needs a 'code' string"))?;
    std::fs::write(&path, code).map_err(ApiError::internal)?;
    Ok(Json(
        json!({ "name": percent_decode(&name), "bytes": code.len() }),
    ))
}

async fn delete_script(
    State(state): State<Arc<AppState>>,
    AxumPath(name): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    let path = script_path(&state.config.scripts_dir(), &name)?;
    std::fs::remove_file(&path)
        .map_err(|error| ApiError::not_found(format!("no saved script '{name}': {error}")))?;
    Ok(Json(json!({ "deleted": percent_decode(&name) })))
}

#[derive(Debug, Deserialize)]
struct OutcomeQuery {
    #[serde(default)]
    category: Option<String>,
}

fn wilson(successes: u64, total: u64) -> Option<[f64; 2]> {
    if total == 0 {
        return None;
    }
    let n = total as f64;
    let p = successes as f64 / n;
    let z = 1.959_963_984_540_054_f64;
    let denominator = 1.0 + z * z / n;
    let centre = p + z * z / (2.0 * n);
    let spread = z * ((p * (1.0 - p) / n + z * z / (4.0 * n * n)).sqrt());
    Some([
        ((centre - spread) / denominator).max(0.0),
        ((centre + spread) / denominator).min(1.0),
    ])
}

fn outcome_summary(records: &[Value]) -> Value {
    let observations = records.len() as u64;
    let successes = records
        .iter()
        .filter(|record| record.get("observed").and_then(Value::as_bool) == Some(true))
        .count() as u64;
    let judged: Vec<&Value> = records
        .iter()
        .filter(|record| {
            record
                .get("predicted_positive")
                .and_then(Value::as_bool)
                .is_some()
        })
        .collect();
    let correct = judged
        .iter()
        .filter(|record| {
            let predicted = record
                .get("predicted_positive")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let observed = record
                .get("observed")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            predicted == observed
        })
        .count() as u64;

    let mut kinds: Vec<String> = records
        .iter()
        .filter_map(|record| record.get("kind").and_then(Value::as_str))
        .map(str::to_string)
        .collect();
    kinds.sort();
    kinds.dedup();

    json!({
        "observations": observations,
        "observed_successes": successes,
        "observed_failures": observations - successes,
        "success_rate": if observations > 0 {
            Some(successes as f64 / observations as f64)
        } else {
            None
        },
        "judged_predictions": judged.len(),
        "accuracy": if judged.is_empty() {
            None
        } else {
            Some(correct as f64 / judged.len() as f64)
        },
        "accuracy_ci95": wilson(correct, judged.len() as u64),
        "kinds": kinds,
    })
}

fn read_outcomes(path: &std::path::Path) -> Vec<Value> {
    std::fs::read_to_string(path)
        .map(|text| {
            text.lines()
                .filter(|line| !line.trim().is_empty())
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .collect()
        })
        .unwrap_or_default()
}

async fn outcomes(
    State(state): State<Arc<AppState>>,
    Query(query): Query<OutcomeQuery>,
) -> Json<Value> {
    let records = read_outcomes(&state.config.outcomes_path());
    let selected: Vec<Value> = match &query.category {
        Some(category) => records
            .iter()
            .filter(|record| record.get("category").and_then(Value::as_str) == Some(category))
            .cloned()
            .collect(),
        None => records.clone(),
    };

    let mut by_category: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    for record in &records {
        if let Some(category) = record.get("category").and_then(Value::as_str) {
            by_category
                .entry(category.to_string())
                .or_default()
                .push(record.clone());
        }
    }
    let per_category: Map<String, Value> = by_category
        .iter()
        .map(|(category, group)| (category.clone(), outcome_summary(group)))
        .collect();

    let mut summary = outcome_summary(&selected);
    if let Some(category) = &query.category {
        summary["category"] = json!(category);
    } else {
        summary["by_category"] = Value::Object(per_category);
    }

    Json(json!({ "records": selected, "summary": summary }))
}

async fn record_outcome(
    State(state): State<Arc<AppState>>,
    Json(record): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let mut stored = record
        .as_object()
        .cloned()
        .ok_or_else(|| ApiError::bad_request("an outcome is an object"))?;
    let category = stored
        .get("category")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if !catalogue::CATEGORIES.contains(&category.as_str()) {
        return Err(ApiError::bad_request(format!(
            "'{category}' is not a survey category; choose from {}",
            catalogue::CATEGORIES.join(", ")
        )));
    }
    for field in ["latitude", "longitude"] {
        if stored.get(field).and_then(Value::as_f64).is_none() {
            return Err(ApiError::bad_request(format!(
                "an outcome needs a numeric '{field}'"
            )));
        }
    }
    if stored.get("observed").and_then(Value::as_bool).is_none() {
        return Err(ApiError::bad_request(
            "an outcome needs 'observed': true or false",
        ));
    }
    let now = chrono::Utc::now().to_rfc3339();
    stored.insert("recorded_at".to_string(), json!(now));

    let path = state.config.outcomes_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(ApiError::internal)?;
    }
    let line = format!("{}\n", Value::Object(stored.clone()));
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(ApiError::internal)?;
    file.write_all(line.as_bytes())
        .map_err(ApiError::internal)?;

    Ok(Json(json!({ "record": Value::Object(stored) })))
}

fn not_ported(
    what: &'static str,
) -> impl Fn() -> std::future::Ready<Result<Json<Value>, ApiError>> + Clone {
    move || std::future::ready(Err(ApiError::not_ported(what)))
}

/// `%2F` and friends arrive still encoded in a path parameter.
fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or("");
            if let Ok(value) = u8::from_str_radix(hex, 16) {
                out.push(value);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_summary_counts_what_the_field_reported() {
        let records = vec![
            json!({"category": "water", "observed": true, "predicted_positive": true, "kind": "borehole"}),
            json!({"category": "water", "observed": false, "predicted_positive": true, "kind": "borehole"}),
            json!({"category": "water", "observed": true, "predicted_positive": true, "kind": "spring"}),
        ];
        let summary = outcome_summary(&records);
        assert_eq!(summary["observations"], json!(3));
        assert_eq!(summary["observed_successes"], json!(2));
        assert_eq!(summary["judged_predictions"], json!(3));
        assert!((summary["accuracy"].as_f64().expect("accuracy") - 0.6667).abs() < 0.001);
        assert_eq!(summary["kinds"], json!(["borehole", "spring"]));
    }

    #[test]
    fn an_interval_stays_inside_zero_and_one() {
        let interval = wilson(0, 3).expect("an interval");
        assert!(interval[0] >= 0.0 && interval[1] <= 1.0);
        assert!(wilson(0, 0).is_none());
    }

    #[test]
    fn a_percent_encoded_path_is_a_name_again() {
        assert_eq!(percent_decode("outputs%2Fsite.tif"), "outputs/site.tif");
        assert_eq!(percent_decode("plain.tif"), "plain.tif");
        assert_eq!(percent_decode("bad%zz"), "bad%zz");
    }
}
