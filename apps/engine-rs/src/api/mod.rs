//! The HTTP surface the Sandbox speaks.
//!
//! Field for field, this is the contract in `apps/web/src/features/workbench/types.ts`.
//! `/health` advertises `capabilities` so the client can disable what an
//! older engine build does not carry instead of presenting dead controls;
//! the few routes that still answer `501` say in `detail` what is missing
//! (artifact restore without a Supabase service key is the current one).

pub mod files;
pub mod layers;
pub mod tiles;
pub mod tools;

use std::collections::BTreeMap;
use std::sync::Arc;

use axum::extract::Extension;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use subtle::ConstantTimeEq;
use tower_http::cors::{AllowOrigin, Any, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::catalogue;
use crate::fetch::FetchPayload;
use crate::geo::TargetRequest;
use crate::jobs::{self, SharedJob};
use crate::state::{self, AppState, WorkspaceId, WorkspaceState};
use crate::workspace;

/// A failure the client can show: FastAPI's shape, `{"detail": "..."}`.
#[derive(Debug)]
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

    pub fn too_large(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::PAYLOAD_TOO_LARGE,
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

/// The workspace a request is scoped to (the auth middleware resolved it).
pub(crate) fn ws_of(
    state: &Arc<AppState>,
    ws_id: &WorkspaceId,
) -> Result<Arc<WorkspaceState>, ApiError> {
    state
        .workspace(&ws_id.0)
        .map_err(|error| ApiError::internal(error.to_string()))
}

/// The workspace a request is scoped to: the `X-Workspace-Id` header, or
/// the `workspace=` query parameter for `<img>`/`<a>`/EventSource URLs that
/// cannot carry headers. Sanitised by the registry on use.
fn requested_workspace(headers: &HeaderMap, uri: &axum::http::Uri) -> String {
    headers
        .get("x-workspace-id")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            uri.query()
                .and_then(|query| {
                    query
                        .split('&')
                        .find_map(|pair| pair.strip_prefix("workspace="))
                })
                .map(|value| value.split('&').next().unwrap_or(value).to_string())
        })
        .unwrap_or_else(|| "default".to_string())
}

/// What this build serves, advertised on `/health` so the Sandbox can hide
/// controls an older engine does not carry rather than offering them.
fn capabilities(_state: &AppState) -> Value {
    let restore = std::env::var("SUPABASE_SERVICE_ROLE_KEY").is_ok()
        || std::env::var("ENGINE_SUPABASE_SERVICE_ROLE_KEY").is_ok();
    json!({
        "fetch": true,
        "scenes": true,
        "run": true,
        "align": true,
        "mosaic": true,
        "derive": true,
        "report": true,
        "composite": true,
        "delta": true,
        "runs": true,
        "timeseries": true,
        "basemap": true,
        "run_categories": catalogue::CATEGORIES,
        "jobs": true,
        "indices": true,
        "clip": true,
        "tiles": true,
        "identify": true,
        "geodetic": true,
        "sites": true,
        "dossier": true,
        "layer_upload": true,
        "layer_delete": true,
        "cache_clear": true,
        "artifact_restore": restore,
        "workspace_scoping": true,
        "workspace_download": true,
    })
}

/// The two routes that take a whole file, held apart from the rest because
/// they are the only ones allowed past axum's 2 MB body cap — and 2 MB is
/// smaller than any GeoTIFF worth bringing into a workspace.
///
/// The limit lives on this router rather than on `guarded` on purpose: opened
/// on the router it would let every JSON route buffer half a gigabyte, which
/// is a DoS surface nobody asked for. `router()` merges this back in before
/// its `require_token` layer, so these two stay behind the same guard.
fn upload_routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/layers/upload", post(layer_upload))
        .route("/ws/upload", post(files::ws_upload).put(files::ws_upload))
        // Sized to the engine's own ceiling so this limit never answers first:
        // a request declaring more than `MAX_UPLOAD_BYTES` has to reach
        // `files::reject_oversized` and get the engine's own 413 message
        // instead of axum's bare one.
        .layer(DefaultBodyLimit::max(files::MAX_UPLOAD_BYTES as usize))
}

/// The whole engine, with CORS for a browser Sandbox and a trace per request.
pub fn router(state: Arc<AppState>) -> Router {
    let cors = cors_layer(&state.config.cors_origin);

    let guarded = Router::new()
        .route("/status", get(status))
        .route("/sources", get(sources))
        .route("/scenes", get(scenes))
        .route("/presets", get(presets))
        .route("/constraints", get(constraints))
        .route("/methods", get(methods_route))
        .route("/methods/:id", get(method_route))
        .route("/methods/:id/plan", get(method_plan_route))
        .route("/methods/:id/run", post(method_run_route))
        .route("/coverage", get(coverage))
        .route("/weights", get(weights_route).post(set_weights))
        .route("/target", post(set_target))
        .route("/layers", get(scan_layers))
        .route("/layers/:id/stats", get(layer_stats))
        .route("/layers/:id", delete(layer_delete))
        .route("/tiles/:layer/:z/:x/:y", get(tiles::tile))
        .route("/tiles-rgb/:layer/:z/:x/:y", get(tiles::tile_rgb))
        .route("/identify", get(tiles::identify))
        .route("/geodetic", get(crate::geodetic::geodetic))
        .route("/sites", get(sites))
        .route("/files", get(files::list))
        .route("/files/:name", get(files::download))
        .route("/artifacts/restore", post(restore_artifact))
        .route("/ws", get(files::ws_listing).delete(files::ws_delete))
        .route("/ws/download", get(files::ws_download))
        .route("/ws/archive", get(tools::ws_archive))
        .route("/ws/folder", post(files::ws_folder))
        .route("/ws/rename", post(files::ws_rename))
        .route("/ws/move", post(files::ws_move))
        .route("/ws/copy", post(files::ws_copy))
        .route(
            "/ws/text",
            get(files::ws_text)
                .post(files::ws_create_text)
                .put(files::ws_save_text),
        )
        .route("/settings/secrets", get(secrets_route).post(set_secrets))
        .route("/outcomes", get(outcomes).post(record_outcome))
        .route("/cache/clear", post(clear_cache))
        .route("/fetch", post(start_fetch))
        .route("/indices", post(start_indices))
        .route("/align", post(tools::start_align))
        .route("/mosaic", post(tools::start_mosaic))
        .route("/derive", post(tools::start_derive))
        .route("/composite", post(tools::start_composite))
        .route("/delta", post(tools::start_delta))
        .route("/runs", get(tools::runs_route))
        .route("/timeseries", get(tools::timeseries_route))
        .route("/basemap.png", get(tools::basemap_route))
        .route("/report", post(tools::start_report))
        .route("/layers/clip", post(start_clip))
        .route("/run", post(run_dispatch))
        .route("/dossier", post(start_dossier))
        .route("/jobs", get(job_list))
        .route("/jobs/:id", get(job_info))
        .route("/jobs/:id/events", get(job_events))
        // Merged before the guard below, so `require_token` wraps the upload
        // routes too; each keeps the wider body limit it carries itself.
        .merge(upload_routes())
        .layer(middleware::from_fn_with_state(state.clone(), require_token));

    Router::new()
        .route("/health", get(health))
        .merge(guarded)
        .layer(TraceLayer::new_for_http())
        .layer(middleware::from_fn(no_referrer))
        .layer(cors)
        .with_state(state)
}

/// CORS for the desktop webviews and the dev server; `*` only when explicitly
/// configured, so a standalone engine is not readable from any website.
fn cors_layer(configured: &str) -> CorsLayer {
    if configured.trim() == "*" {
        return CorsLayer::new()
            .allow_origin(Any)
            .allow_methods(Any)
            .allow_headers(Any);
    }
    let origins: Vec<axum::http::HeaderValue> = configured
        .split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .filter_map(|value| value.parse().ok())
        .collect();
    CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods(Any)
        .allow_headers(Any)
}

/// `?token=` puts the secret in URLs; keep it out of Referer headers.
async fn no_referrer(request: axum::extract::Request, next: middleware::Next) -> Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("no-referrer"),
    );
    response
}

/// A bearer token, or `?token=`, when the operator set a shared secret.
/// On the way through it resolves the workspace this request belongs to:
/// a verified session token scopes to its subject (`user-<sub>`), the
/// operator's shared secret honours the `X-Workspace-Id` the desktop sends,
/// and a tokenless local engine does the same. The id rides to handlers as
/// an extension so no handler re-derives tenancy from raw headers.
async fn require_token(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    mut request: axum::extract::Request,
    next: middleware::Next,
) -> Result<Response, ApiError> {
    let workspace = requested_workspace(&headers, request.uri());

    let expected = match &state.config.token {
        Some(token) => token.clone(),
        None => {
            request
                .extensions_mut()
                .insert(WorkspaceId(workspace.clone()));
            return Ok(next.run(request).await);
        }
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

    if presented.as_bytes().ct_eq(expected.as_bytes()).into() {
        request
            .extensions_mut()
            .insert(WorkspaceId(workspace.clone()));
        return Ok(next.run(request).await);
    }
    match state.verifier.verify(&presented).await {
        Ok(claims) => {
            let subject = claims
                .get("sub")
                .and_then(Value::as_str)
                .map(|sub| format!("user-{sub}"))
                .unwrap_or_else(|| workspace.clone());
            request.extensions_mut().insert(WorkspaceId(subject));
            Ok(next.run(request).await)
        }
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

fn coverage_for(_ws: &WorkspaceState, lat: f64, lon: f64, half_deg: f64) -> Value {
    json!({
        "latitude": lat,
        "longitude": lon,
        "bbox_wgs84": [lon - half_deg, lat - half_deg, lon + half_deg, lat + half_deg],
        "providers": [
            {
                "id": "de_africa",
                "label": "Digital Earth Africa",
                "available": true,
                "detail": "public WCS, no credential needed: Sentinel-2 annual, DEM and land cover",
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
        "note": "Which coverages can serve this AOI. DE Africa WCS is tried first and needs no key; the public STAC fallback serves DEM, landcover and Sentinel-2 if it declines the AOI.",
    })
}

async fn health(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    uri: axum::http::Uri,
) -> Json<Value> {
    let config = &state.config;
    let ws = state
        .workspace(&requested_workspace(&headers, &uri))
        .unwrap_or_else(|_| state.default_workspace());
    let (raw_bytes, raw_files) = directory_size(&ws.raw_dir());
    let (out_bytes, out_files) = directory_size(&ws.out_dir());
    let aoi = ws.aoi_info(config.cell_m);
    let sources = catalogue::sources();

    Json(json!({
        "status": "ok",
        "runtime": format!("sitesurveyor-engine {}", env!("CARGO_PKG_VERSION")),
        "workspace_id": ws.id,
        "aoi": aoi,
        "client": ws.aoi.read().expect("aoi lock").client.clone(),
        "auth_required": config.token.is_some(),
        "capabilities": capabilities(&state),
        "dirs": {
            "raw": ws.raw_dir().display().to_string(),
            "external": ws.external_dir().display().to_string(),
            "out": ws.out_dir().display().to_string(),
        },
        "cache": {
            "raw_bytes": raw_bytes,
            "raw_files": raw_files,
            "out_bytes": out_bytes,
            "out_files": out_files,
        },
        "sources": sources["active"]["sources"],
        "composite": sources["active"]["composite"],
        "coverage": coverage_for(&ws, aoi.lat, aoi.lon, aoi.half_deg),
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
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<CoverageQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let half_deg = query
        .half_deg
        .unwrap_or_else(|| ws.aoi.read().expect("aoi lock").half_deg);
    Ok(Json(coverage_for(&ws, query.lat, query.lon, half_deg)))
}

async fn status(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let aoi = ws.aoi_info(state.config.cell_m);
    let found = layers::scan(&ws.root, aoi.bbox_wgs84, aoi.epsg);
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

    let outputs = workspace::artifacts(&ws.out_dir())
        .into_iter()
        .map(|artifact| artifact.name)
        .collect::<Vec<_>>();

    Ok(Json(json!({
        "categories": categories,
        "outputs": outputs,
    })))
}

/// The overpasses this AOI has in a season, clearest first.
///
/// A picker reads this instead of asking the operator to know when a satellite
/// flew over their plot.
#[derive(Debug, Deserialize)]
struct SceneQuery {
    #[serde(default)]
    year: Option<i64>,
    #[serde(default)]
    window: Option<String>,
}

async fn scenes(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<SceneQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let aoi = ws.aoi_info(state.config.cell_m);
    let year = query.year.unwrap_or(2023);
    let window = query.window.unwrap_or_else(|| "annual".to_string());
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .unwrap_or_default();
    let items = crate::fetch::list_scenes(&client, aoi.bbox_wgs84, year, &window, aoi.lat)
        .await
        .map_err(ApiError::internal)?;
    let rows: Vec<Value> = items.iter().map(crate::fetch::scene_row).collect();
    Ok(Json(json!({
        "year": year,
        "window": window,
        "aoi": { "bbox_wgs84": aoi.bbox_wgs84, "cache_key": aoi.cache_key },
        "scenes": rows,
    })))
}

async fn sources() -> Json<Value> {
    // What a fetch can be asked for rides with the menus: the layers it knows,
    // and the fields a Sentinel-2 scene can be narrowed to.
    let mut sources = catalogue::sources();
    sources["fetch"] = json!({
        "layers": crate::fetch::FETCH_LAYERS,
        "optical_fields": crate::fetch::OPTICAL_FIELDS,
    });
    Json(sources)
}

async fn presets() -> Json<Value> {
    Json(catalogue::presets())
}

async fn constraints() -> Json<Value> {
    Json(catalogue::constraints())
}

/// `GET /methods` — the ready-made analyses this engine provides, grouped by
/// domain. Data, not code paths: the roster is `data/methods.json`.
async fn methods_route() -> Result<Json<Value>, ApiError> {
    crate::methods::list_json()
        .map(Json)
        .map_err(ApiError::internal)
}

/// `GET /methods/:id` — one method's full card: criteria, weights, constraints,
/// requirements and the limitations the operator has to read.
async fn method_route(AxumPath(id): AxumPath<String>) -> Result<Json<Value>, ApiError> {
    let method = crate::methods::get(&id).map_err(ApiError::bad_request)?;
    Ok(Json(crate::methods::method_json(&method)))
}

/// `GET /methods/:id/plan` — for this AOI: what the method needs, and what the
/// workspace already holds.
///
/// The match is made on filenames, so it can say "there is a DEM here"; it
/// cannot say the DEM is in the right projection. A run that turns out to
/// disagree is refused there, with the two layers named.
async fn method_plan_route(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let method = crate::methods::get(&id).map_err(ApiError::bad_request)?;
    let aoi = ws.aoi_info(state.config.cell_m);
    let found = layers::scan(&ws.root, aoi.bbox_wgs84, aoi.epsg);
    Ok(Json(crate::methods::plan(&method, &found)))
}

/// `POST /methods/:id/run` — derive each criterion, weight it, cut the
/// constraints out, and write the surface plus the sidecar that says how it was
/// made.
///
/// The body is optional: without it the run uses exactly what `/plan` found.
/// `{"inputs": {key: "data/external/x.tif"}}` overrides an input, and
/// `{"weights": {key: 0.4}}` overrides the method's calibration — which has to
/// still sum to 1, because a method whose weights do not is a different method.
async fn method_run_route(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    AxumPath(id): AxumPath<String>,
    payload: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let mut method = crate::methods::get(&id).map_err(ApiError::bad_request)?;
    let payload = payload.map(|Json(value)| value).unwrap_or(Value::Null);

    let aoi = ws.aoi_info(state.config.cell_m);
    let found = layers::scan(&ws.root, aoi.bbox_wgs84, aoi.epsg);

    // What the plan found, unless the operator named paths of their own.
    let mut inputs: BTreeMap<String, String> = BTreeMap::new();
    let plan = crate::methods::plan(&method, &found);
    // Criteria and masks alike: both come from the same resolution the plan
    // showed, so a card that says "found" and a run that says "no input" cannot
    // disagree about the same file.
    let planned = ["criterionInputs", "constraintInputs"]
        .iter()
        .filter_map(|field| plan.get(field).and_then(Value::as_array))
        .flatten()
        .collect::<Vec<_>>();
    for entry in planned {
        let present = entry
            .get("present")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !present {
            continue;
        }
        if let (Some(key), Some(layer)) = (
            entry.get("key").and_then(Value::as_str),
            entry.get("layer").and_then(Value::as_str),
        ) {
            inputs.insert(key.to_string(), layer.to_string());
        }
    }
    if let Some(overrides) = payload.get("inputs").and_then(Value::as_object) {
        for (key, value) in overrides {
            let path = value.as_str().ok_or_else(|| {
                ApiError::bad_request(format!("input '{key}' must be a workspace path"))
            })?;
            inputs.insert(key.clone(), path.to_string());
        }
    }

    if let Some(overrides) = payload.get("weights").and_then(Value::as_object) {
        for (key, value) in overrides {
            if !method.weights.contains_key(key) {
                return Err(ApiError::bad_request(format!(
                    "'{key}' is not a criterion of {}",
                    method.id
                )));
            }
            let weight = value
                .as_f64()
                .ok_or_else(|| ApiError::bad_request(format!("weight '{key}' must be a number")))?;
            // The loader refuses these in the shipped file; a request body must
            // not be able to smuggle in a weight the loader would have rejected.
            if !weight.is_finite() || !(0.0..=1.0).contains(&weight) {
                return Err(ApiError::bad_request(format!(
                    "weight '{key}' must be between 0 and 1 (received {weight})"
                )));
            }
            method.weights.insert(key.clone(), weight);
        }
        let total: f64 = method.weights.values().sum();
        if !total.is_finite() || (total - 1.0).abs() > 0.01 {
            return Err(ApiError::bad_request(format!(
                "weights must sum to 1 (received {total:.3})"
            )));
        }
    }

    // A band around the surface, when the caller asks for one: it answers "how
    // much of this map is my calibration rather than the ground", so it is opt
    // in — a plain run costs nothing extra and writes exactly what it wrote.
    let want_spread = payload
        .get("spread")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let result = if want_spread {
        crate::analysis::run_method_with_spread(
            &method,
            &ws.root,
            &inputs,
            state.config.cell_m,
            true,
        )
    } else {
        crate::analysis::run_method(&method, &ws.root, &inputs, state.config.cell_m)
    }
    .map_err(run_error)?;
    let criteria: Vec<Value> = result
        .criteria
        .iter()
        .map(|criterion| {
            json!({
                "key": criterion.key,
                "weight": criterion.weight,
                "min": criterion.min,
                "mean": criterion.mean,
                "max": criterion.max,
            })
        })
        .collect();
    Ok(Json(json!({
        "output": result.output,
        "methodId": result.method_id,
        "methodVersion": result.method_version,
        "sidecar": result.sidecar,
        "scores": {
            "min": result.scores.min,
            "max": result.scores.max,
            "mean": result.scores.mean,
            "scored": result.scores.scored,
            "excluded": result.scores.excluded,
            "absent": result.scores.absent,
        },
        "criteria": criteria,
        "constraints": result.constraints,
        "limitations": result.limitations,
        "spreadOutput": result.spread_output,
        "spread": result.spread.map(|spread| json!({
            "min": spread.min,
            "max": spread.max,
            "mean": spread.mean,
            "perturbed": spread.perturbed,
        })),
    })))
}

async fn weights_route(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(ws_of(&state, &ws_id)?.weight_sets()))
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
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<WeightPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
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
    state::write_json(&ws.weights_path(), &next).map_err(ApiError::internal)?;
    *ws.weights.write().expect("weights lock") = next.clone();
    Ok(Json(next))
}

#[derive(Debug, Deserialize)]
struct RunRequest {
    category: String,
    #[serde(default)]
    inputs: BTreeMap<String, String>,
    #[serde(default)]
    weights: BTreeMap<String, f64>,
}

async fn set_target(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(request): Json<TargetRequest>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let applied = ws
        .aoi
        .read()
        .expect("aoi lock")
        .apply(&request)
        .map_err(ApiError::bad_request)?;
    let info = applied.info(state.config.cell_m);
    *ws.aoi.write().expect("aoi lock") = applied;
    Ok(Json(json!(info)))
}

async fn scan_layers(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let aoi = ws.aoi_info(state.config.cell_m);
    Ok(Json(json!(layers::scan(
        &ws.root,
        aoi.bbox_wgs84,
        aoi.epsg
    ))))
}

#[derive(Debug, Deserialize)]
struct StatsQuery {
    #[serde(default)]
    cmap: Option<String>,
    #[serde(default)]
    band: Option<String>,
    /// `?aoi=true` restricts the sampled pixels to the workspace's AOI bbox.
    #[serde(default)]
    aoi: Option<bool>,
}

async fn layer_stats(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<StatsQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let aoi_bbox = if query.aoi.unwrap_or(false) {
        Some(ws.aoi_info(state.config.cell_m).bbox_wgs84)
    } else {
        None
    };
    // Axum's Path extractor already percent-decodes once; decoding again
    // would make a literal `a%20b.txt` unreachable.
    let stats = match aoi_bbox {
        Some(bbox) => layers::stats_with_aoi(&ws.root, &id, query.cmap, query.band, Some(bbox))?,
        None => layers::stats(&ws.root, &id, query.cmap, query.band)?,
    };
    Ok(Json(json!(stats)))
}

async fn layer_delete(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    layers::delete_layer(&ws.root, &id).map_err(|e| {
        if e.starts_with("no layer") {
            ApiError::not_found(e)
        } else {
            ApiError::bad_request(e)
        }
    })?;
    Ok(Json(json!({ "removed": id })))
}

async fn layer_upload(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    headers: HeaderMap,
    mut multipart: axum::extract::Multipart,
) -> Result<Json<Value>, ApiError> {
    files::reject_oversized(&headers)?;
    let ws = ws_of(&state, &ws_id)?;
    let field = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(format!("the upload did not parse: {e}")))?
        .ok_or_else(|| ApiError::bad_request("the upload carried no file"))?;
    let filename = field
        .file_name()
        .map(str::to_string)
        .unwrap_or_else(|| "upload.tif".to_string());
    let bytes = files::read_capped(field).await?;
    let stored =
        layers::store_upload(&ws.root, &filename, &bytes).map_err(ApiError::bad_request)?;
    let aoi = ws.aoi_info(state.config.cell_m);
    let entry = layers::scan(&ws.root, aoi.bbox_wgs84, aoi.epsg)
        .into_iter()
        .find(|layer| layer.id == stored);
    match entry {
        Some(layer) => Ok(Json(json!(layer))),
        None => Ok(Json(
            json!({ "name": filename, "path": stored, "bytes": bytes.len() }),
        )),
    }
}

#[derive(Debug, Deserialize)]
struct CachePayload {
    target: String,
}

fn clear_directory(directory: &std::path::Path) -> (u64, u64) {
    let (mut files, mut bytes) = (0u64, 0u64);
    let Ok(read) = std::fs::read_dir(directory) else {
        return (0, 0);
    };
    for item in read.flatten() {
        let path = item.path();
        if path.is_dir() {
            let (f, b) = clear_directory(&path);
            files += f;
            bytes += b;
            let _ = std::fs::remove_dir(&path);
        } else {
            bytes += item.metadata().map(|m| m.len()).unwrap_or(0);
            files += 1;
            let _ = std::fs::remove_file(&path);
        }
    }
    (files, bytes)
}

async fn clear_cache(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<CachePayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    if payload.target != "raw" && payload.target != "outputs" && payload.target != "out" {
        return Err(ApiError::bad_request(format!(
            "'{}' is not a cache folder; choose raw or outputs",
            payload.target
        )));
    }
    let directory = ws.named_dir(&payload.target).ok_or_else(|| {
        ApiError::bad_request(format!(
            "'{}' is not a cache folder; choose raw or outputs",
            payload.target
        ))
    })?;
    let (files_removed, bytes_freed) = clear_directory(&directory);
    Ok(Json(json!({
        "target": payload.target,
        "files_removed": files_removed,
        "bytes_freed": bytes_freed,
    })))
}

#[derive(Debug, Deserialize)]
struct RestorePayload {
    path: String,
}

/// `POST /artifacts/restore` — pull an archived file back with the engine's
/// own Supabase service key. Without one this answers 501 and the client's
/// signed-URL-plus-upload fallback takes over.
async fn restore_artifact(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<RestorePayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let service_key = std::env::var("ENGINE_SUPABASE_SERVICE_ROLE_KEY")
        .or_else(|_| std::env::var("SUPABASE_SERVICE_ROLE_KEY"))
        .ok()
        .filter(|k| !k.trim().is_empty());
    let Some(service_key) = service_key else {
        return Err(ApiError::not_ported(
            "Restoring an archived artifact with the service key (set ENGINE_SUPABASE_SERVICE_ROLE_KEY on the engine, or restore from the Sandbox panel, which fetches a signed URL and uploads it)",
        ));
    };
    let bucket = std::env::var("ENGINE_ARTIFACT_BUCKET")
        .unwrap_or_else(|_| "workspace-artifacts".to_string());
    let raw_path = payload.path.trim_start_matches('/');
    if raw_path
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err(ApiError::bad_request(
            "the archive path must be a plain object path, no empty, '.' or '..' segments",
        ));
    }
    let encoded = raw_path
        .split('/')
        .map(|segment| {
            segment
                .bytes()
                .flat_map(|b| {
                    if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                        vec![b]
                    } else {
                        vec![b'%', b / 16, b % 16]
                            .into_iter()
                            .map(|n| if n < 10 { b'0' + n } else { b'A' + (n - 10) })
                            .collect::<Vec<u8>>()
                    }
                })
                .map(|b| b as char)
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("/");
    let url = format!(
        "{}/storage/v1/object/{}/{}",
        state.config.supabase_url.trim_end_matches('/'),
        bucket,
        encoded
    );
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .unwrap_or_default();
    let response = client
        .get(&url)
        .header("apikey", &service_key)
        .header("Authorization", format!("Bearer {service_key}"))
        .send()
        .await
        .map_err(|e| ApiError::internal(format!("archive fetch failed: {e}")))?;
    if !response.status().is_success() {
        return Err(ApiError::not_found(format!(
            "the archive answered HTTP {} for '{}'",
            response.status(),
            payload.path
        )));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| ApiError::internal(format!("archive download interrupted: {e}")))?;
    // Archived keys are <workspace>/<kind>/.../<name>.
    let segments: Vec<&str> = payload.path.split('/').collect();
    let kind = segments.get(1).copied().unwrap_or("output");
    let name = segments.last().copied().unwrap_or("artifact.bin");
    let folder = if kind == "raw" {
        ws.raw_dir()
    } else {
        ws.out_dir()
    };
    std::fs::create_dir_all(&folder).map_err(ApiError::internal)?;
    let target = folder.join(name);
    std::fs::write(&target, &bytes).map_err(ApiError::internal)?;
    Ok(Json(json!({
        "name": name,
        "path": workspace::relative(&ws.root, &target),
        "bytes": bytes.len(),
    })))
}

/// Scores every catalogue category from prepared rasters, as a job: inputs
/// are found by the same name matching `/status` reports readiness with.
async fn run_run_job(
    state: Arc<AppState>,
    ws: Arc<WorkspaceState>,
    job: SharedJob,
    payload: Value,
) {
    let categories: Vec<String> = payload
        .get("categories")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let aoi = ws.aoi_info(state.config.cell_m);
    let found = layers::scan(&ws.root, aoi.bbox_wgs84, aoi.epsg);
    let mut successes = 0u32;
    let mut failures: Vec<String> = Vec::new();
    for category in &categories {
        if !catalogue::CATEGORIES.contains(&category.as_str()) {
            jobs::log(&job, format!("!! {category}: not a survey category"));
            failures.push(category.clone());
            continue;
        }
        let mut inputs: BTreeMap<String, String> = BTreeMap::new();
        let mut missing: Vec<String> = Vec::new();
        for input in catalogue::category_inputs(category) {
            let needle = input.replace('_', " ").to_ascii_lowercase();
            let found_layer = found
                .iter()
                .filter(|layer| layer.group != "output")
                .find(|layer| {
                    let name = layer.name.to_ascii_lowercase();
                    name == input
                        || name.contains(&needle)
                        || name.contains(&input.to_ascii_lowercase())
                });
            match found_layer {
                Some(layer) => {
                    inputs.insert(input.clone(), layer.id.clone());
                }
                None => missing.push(input),
            }
        }
        if !missing.is_empty() {
            jobs::log(&job, format!("!! {category}: missing prepared inputs {}; fetch them or drop 0-1 rasters named for each into data/raw (a product folder is searched too)", missing.join(", ")));
            failures.push(category.clone());
            continue;
        }
        let weights: BTreeMap<String, f64> = payload
            .get("weights")
            .and_then(|w| w.get(category.as_str()))
            .and_then(|w| serde_json::from_value(w.clone()).ok())
            .or_else(|| {
                ws.weight_sets()
                    .get(category.as_str())
                    .and_then(|w| serde_json::from_value(w.clone()).ok())
            })
            .unwrap_or_default();
        match crate::analysis::run_overlay(category, &ws.root, &inputs, &weights) {
            Ok(result) => {
                jobs::log(
                    &job,
                    format!(
                        "{category} overlay: {} valid pixels, mean {:.3}, output {}",
                        result.valid_pixels, result.mean, result.output
                    ),
                );
                successes += 1;
            }
            Err(e) => {
                jobs::log(&job, format!("!! {category} overlay failed: {e}"));
                failures.push(category.clone());
            }
        }
    }
    if successes > 0 {
        jobs::finish(&job, Ok(()));
    } else {
        jobs::finish(
            &job,
            Err(format!(
                "no category could be scored from prepared rasters (failed: {})",
                failures.join(", ")
            )),
        );
    }
}

/// `POST /run` — two shapes, one route: `{category, inputs, weights}` scores
/// synchronously (the water client's first contract), `{categories, weights}`
/// starts a job the console watches over SSE.
async fn run_dispatch(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    if payload.get("categories").is_some() {
        let job = state.jobs.create("run", "Survey run", &ws.id);
        jobs::begin(&job);
        let state_clone = state.clone();
        let ws_clone = ws.clone();
        let job_clone = job.clone();
        tokio::spawn(async move {
            run_run_job(state_clone, ws_clone, job_clone, payload).await;
        });
        return {
            let info = job.lock().expect("job lock").info();
            Ok(Json(info))
        };
    }
    let request: RunRequest = serde_json::from_value(payload).map_err(|e| {
        ApiError::bad_request(format!("a run needs category, inputs and weights: {e}"))
    })?;
    let result = crate::analysis::run_overlay(
        &request.category,
        &ws.root,
        &request.inputs,
        &request.weights,
    )
    .map_err(ApiError::bad_request)?;
    Ok(Json(json!(result)))
}

/// A run's failure, classified: a workspace that will not take the write is the
/// engine's problem (500), not the operator's (400).
fn run_error(message: String) -> ApiError {
    let writable = [
        "cannot create output directory",
        "cannot write output raster",
        "cannot write the sidecar",
    ]
    .iter()
    .any(|prefix| message.starts_with(prefix));
    if writable {
        ApiError::internal(message)
    } else {
        ApiError::bad_request(message)
    }
}

async fn start_fetch(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<FetchPayload>,
) -> Result<Json<Value>, ApiError> {
    crate::fetch::validate(&payload).map_err(ApiError::bad_request)?;
    let ws = ws_of(&state, &ws_id)?;
    let job = state.jobs.create("fetch", "Fetch coverages", &ws.id);
    jobs::begin(&job);
    let state_clone = state.clone();
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        crate::fetch::run_fetch_job(state_clone, ws_clone, job_clone, payload).await;
    });
    {
        let info = job.lock().expect("job lock").info();
        Ok(Json(info))
    }
}

/// `POST /indices` — `{"index": "ndvi"|"ndwi"|"ndbi", "out"?: "<name>.tif"}`.
/// The required `optical_<band>.tif` bands (in `data/raw` or a product folder
/// below it) are checked before the job starts, so missing imagery is a 400,
/// not a failed job.
async fn start_indices(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<crate::indices::IndicesPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let index = crate::indices::canonical_index(&payload.index).map_err(ApiError::bad_request)?;
    crate::indices::output_file_name(index, payload.out.as_deref())
        .map_err(ApiError::bad_request)?;
    crate::indices::resolve_band_files(index, &ws.raw_dir()).map_err(ApiError::bad_request)?;
    let job = state
        .jobs
        .create("indices", &format!("Compute {index}"), &ws.id);
    jobs::begin(&job);
    let state_clone = state.clone();
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        crate::indices::run_indices_job(state_clone, ws_clone, job_clone, payload).await;
    });
    {
        let info = job.lock().expect("job lock").info();
        Ok(Json(info))
    }
}

/// `POST /layers/clip` — `{"id": "data/raw/x.tif", "out"?: "<name>.tif"}`: clip
/// the layer to the current AOI as a job.
async fn start_clip(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<crate::clip::ClipPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let path = workspace::resolve(&ws.root, &payload.id).map_err(ApiError::bad_request)?;
    let relative = workspace::relative(&ws.root, &path);
    if !(relative.starts_with("data/raw/")
        || relative.starts_with("data/external/")
        || relative.starts_with("outputs/"))
    {
        return Err(ApiError::bad_request(format!(
            "'{}' is not a layer in this workspace",
            payload.id
        )));
    }
    if !path.is_file() {
        return Err(ApiError::not_found(format!("no layer '{}'", payload.id)));
    }
    crate::clip::output_name(&payload.id, payload.out.as_deref()).map_err(ApiError::bad_request)?;
    let job = state.jobs.create("clip", "Clip layer to AOI", &ws.id);
    jobs::begin(&job);
    let state_clone = state.clone();
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        crate::clip::run_clip_job(state_clone, ws_clone, job_clone, payload).await;
    });
    {
        let info = job.lock().expect("job lock").info();
        Ok(Json(info))
    }
}

async fn run_dossier_job(state: Arc<AppState>, ws: Arc<WorkspaceState>, job: SharedJob) {
    let aoi = ws.aoi_info(state.config.cell_m);
    let found = layers::scan(&ws.root, aoi.bbox_wgs84, aoi.epsg);
    let layer_summaries: Vec<Value> = found
        .iter()
        .map(|layer| {
            json!({
                "name": layer.name,
                "id": layer.id,
                "group": layer.group,
                "crs": layer.crs,
                "bounds_wgs84": layer.bounds_wgs84,
                "georeferenced": layer.georeferenced,
                "width": layer.width,
                "height": layer.height,
                "bands": layer.bands,
                "size_bytes": layer.size_bytes,
            })
        })
        .collect();
    let records = read_outcomes(&ws.outcomes_path());
    let stamp = jobs::now_ms();
    let dossier = json!({
        "generated_by": format!("sitesurveyor-engine {}", env!("CARGO_PKG_VERSION")),
        "generated_at_ms": stamp,
        "aoi": aoi,
        "sources": catalogue::sources(),
        "weights": ws.weight_sets(),
        "coverage": coverage_for(&ws, aoi.lat, aoi.lon, aoi.half_deg),
        "layers": layer_summaries,
        "outcomes_summary": outcome_summary(&records),
        "limitations": "Summary dossier from the workspace as it stands: AOI, catalogue sources, weights in force, layer index and the outcomes ledger. Suitability scores live in outputs/<category>-suitability-*.tif; this file does not recompute them.",
    });
    let out_dir = ws.out_dir();
    if let Err(e) = std::fs::create_dir_all(&out_dir) {
        jobs::finish(&job, Err(format!("cannot create outputs: {e}")));
        return;
    }
    let json_name = format!("dossier-{stamp}.json");
    let md_name = format!("dossier-{stamp}.md");
    if let Err(e) = std::fs::write(out_dir.join(&json_name), format!("{dossier}\n")) {
        jobs::finish(&job, Err(format!("cannot write dossier: {e}")));
        return;
    }
    let md = format!(
        "# Site dossier — {} ({:.5}, {:.5})\n\nGenerated by sitesurveyor-engine {} at {}.\n\n## Layers ({})\n{}\n\n## Limitations\n{}\n",
        aoi.slug,
        aoi.lat,
        aoi.lon,
        env!("CARGO_PKG_VERSION"),
        stamp,
        layer_summaries.len(),
        layer_summaries
            .iter()
            .map(|l| format!("- {} ({}, {}, {}x{})", l["name"], l["group"], l["crs"], l["width"], l["height"]))
            .collect::<Vec<_>>()
            .join("\n"),
        dossier["limitations"].as_str().unwrap_or_default(),
    );
    let _ = std::fs::write(out_dir.join(&md_name), md);
    jobs::log(
        &job,
        format!("dossier written to outputs/{json_name} and outputs/{md_name}"),
    );
    jobs::finish(&job, Ok(()));
}

async fn start_dossier(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let job = state.jobs.create("dossier", "Build dossier", &ws.id);
    jobs::begin(&job);
    let state_clone = state.clone();
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        run_dossier_job(state_clone, ws_clone, job_clone).await;
    });
    {
        let info = job.lock().expect("job lock").info();
        Ok(Json(info))
    }
}

fn job_for(state: &AppState, ws: &WorkspaceState, id: &str) -> Result<SharedJob, ApiError> {
    state.jobs.get(id, &ws.id).ok_or_else(|| {
        ApiError::not_found(format!(
            "no job '{id}' in this workspace (the engine may have restarted)"
        ))
    })
}

/// `GET /jobs` — the workspace's finished jobs, most recent first, from
/// `<ws.root>/jobs.json` (appended on every job finish, capped at 200).
async fn job_list(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    Ok(Json(Value::Array(jobs::read_job_log(&ws.jobs_path()))))
}

async fn job_info(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    AxumPath(id): AxumPath<String>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let job = job_for(&state, &ws, &id)?;
    {
        let info = job.lock().expect("job lock").info();
        Ok(Json(info))
    }
}

async fn job_events(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    AxumPath(id): AxumPath<String>,
) -> Result<Sse<impl futures_util::Stream<Item = Result<Event, std::convert::Infallible>>>, ApiError>
{
    let ws = ws_of(&state, &ws_id)?;
    let job = job_for(&state, &ws, &id)?;
    let stream = futures_util::stream::unfold(
        (job, 0usize, false, 0u32),
        |(job, cursor, sent_end, mut ticks)| async move {
            loop {
                let snapshot = {
                    let guard = job.lock().expect("job lock");
                    (
                        guard.events.clone(),
                        guard.status.clone(),
                        guard.error.clone(),
                    )
                };
                let (events, status, error) = snapshot;
                if cursor < events.len() {
                    let event = events[cursor].clone();
                    let data = serde_json::to_string(&event.to_json())
                        .unwrap_or_else(|_| "{}".to_string());
                    return Some((
                        Ok(Event::default().data(data)),
                        (job, cursor + 1, sent_end, ticks),
                    ));
                }
                if status.is_terminal() {
                    if !sent_end {
                        let data = serde_json::to_string(&json!({
                            "type": "end",
                            "status": status.as_str(),
                            "error": error,
                        }))
                        .unwrap_or_else(|_| "{}".to_string());
                        return Some((Ok(Event::default().data(data)), (job, cursor, true, ticks)));
                    }
                    return None;
                }
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                ticks += 1;
                if ticks >= 75 {
                    // ~15 s heartbeat so proxies keep the idle stream open.
                    return Some((
                        Ok(Event::default().comment("ping")),
                        (job, cursor, sent_end, 0),
                    ));
                }
            }
        },
    );
    Ok(Sse::new(stream))
}

/// `GET /sites` — candidate sites read back from the suitability rasters in
/// `outputs`: the strongest pixels, greedily separated, geolocated from the
/// raster's own tags (or its layer bounds for an untagged file).
async fn sites(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let aoi = ws.aoi_info(state.config.cell_m);
    let found = layers::scan(&ws.root, aoi.bbox_wgs84, aoi.epsg);
    let mut tables: Vec<Value> = Vec::new();
    for layer in found
        .iter()
        .filter(|l| l.group == "output" && l.id.contains("-suitability-"))
    {
        let path = workspace::resolve(&ws.root, &layer.id).map_err(ApiError::bad_request)?;
        let Ok(raster) = state.cached_raster(&path) else {
            continue;
        };
        let category = layer
            .name
            .split("-suitability-")
            .next()
            .unwrap_or(&layer.name)
            .to_string();
        let values = raster.band(0).unwrap_or(&[]);
        let mut ranked: Vec<(f64, usize)> = values
            .iter()
            .enumerate()
            .filter_map(|(index, value)| (!raster.is_nodata(*value)).then_some((*value, index)))
            .collect();
        ranked.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        let radius = (raster.width.min(raster.height) / 40).max(2) as i64;
        let mut picked: Vec<(i64, i64)> = Vec::new();
        let mut rows: Vec<Value> = Vec::new();
        for (value, index) in ranked {
            if rows.len() >= 20 {
                break;
            }
            let col = (index % raster.width as usize) as i64;
            let row = (index / raster.width as usize) as i64;
            if picked
                .iter()
                .any(|(pc, pr)| (pc - col).abs() <= radius && (pr - row).abs() <= radius)
            {
                continue;
            }
            picked.push((col, row));
            let (lon, lat) = match &raster.georef {
                Some(g) => {
                    let (x, y) = g.pixel_center(col as f64, row as f64);
                    crate::geo_conv::to_lonlat(g.epsg, x, y)
                        .unwrap_or((layer.bounds_wgs84[0], layer.bounds_wgs84[1]))
                }
                None => {
                    let fx = (col as f64 + 0.5) / raster.width as f64;
                    let fy = (row as f64 + 0.5) / raster.height as f64;
                    (
                        layer.bounds_wgs84[0]
                            + fx * (layer.bounds_wgs84[2] - layer.bounds_wgs84[0]),
                        layer.bounds_wgs84[3]
                            - fy * (layer.bounds_wgs84[3] - layer.bounds_wgs84[1]),
                    )
                }
            };
            rows.push(json!({
                "rank": (rows.len() + 1).to_string(),
                "category": category.clone(),
                "score": format!("{value:.4}"),
                "latitude": format!("{lat:.6}"),
                "longitude": format!("{lon:.6}"),
                "row": row.to_string(),
                "col": col.to_string(),
            }));
        }
        tables.push(json!({
            "name": layer.name,
            "columns": ["rank", "category", "score", "latitude", "longitude", "row", "col"],
            "rows": rows.clone(),
            "count": rows.len(),
        }));
    }
    Ok(Json(json!(tables)))
}

/// The engine secret names the Settings → Secrets panel can set.
const SECRET_KEYS: [&str; 2] = ["sliderule_api_key", "earthdata_token"];

fn secrets_report(ws: &WorkspaceState) -> Value {
    let saved = state::read_json(&ws.secrets_path()).unwrap_or(Value::Null);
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

async fn secrets_route(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    Ok(Json(secrets_report(&ws)))
}

async fn set_secrets(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<Map<String, Value>>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let path = ws.secrets_path();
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
    Ok(Json(secrets_report(&ws)))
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
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<OutcomeQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let records = read_outcomes(&ws.outcomes_path());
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

    Ok(Json(json!({ "records": selected, "summary": summary })))
}

async fn record_outcome(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(record): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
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

    let path = ws.outcomes_path();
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

/// `%2F` and friends arrive still encoded in a path parameter.
/// Percent-decode a QUERY value. Do NOT apply this to `Path` extractor values:
/// axum already decodes those once, and a second decode breaks names that
/// literally contain `%XX`.
#[cfg(test)]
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

    /// The contract the web client actually speaks, over real HTTP: the
    /// methods and paths in `engineApi.ts` against this router. The web
    /// suites mock `EngineApi`, so a drift here (a `POST` where the engine
    /// registered `PUT`, a download URL with no route) ships silently —
    /// this test is the other half of that handshake.
    #[tokio::test]
    async fn the_http_contract_the_sandbox_speaks() {
        use crate::raster::{write_geotiff_f32, GeoRef};
        use std::collections::BTreeMap;

        let root = std::env::temp_dir().join(format!(
            "engine-contract-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let config = crate::state::Config {
            port: 0,
            root: root.clone(),
            token: Some("test-token".to_string()),
            cors_origin: "*".to_string(),
            cell_m: 30.0,
            supabase_url: "https://example.supabase.co".to_string(),
            jwt_audience: "authenticated".to_string(),
        };
        let state = Arc::new(AppState::new(config).expect("state"));
        let app = router(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve");
        });
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::new();
        let auth = |req: reqwest::RequestBuilder| req.bearer_auth("test-token");

        // /health is public and advertises capabilities + workspace.
        let health: Value = client
            .get(format!("{base}/health"))
            .send()
            .await
            .expect("health")
            .json()
            .await
            .expect("health json");
        assert_eq!(health["capabilities"]["tiles"], json!(true));
        assert_eq!(health["capabilities"]["workspace_scoping"], json!(true));
        assert_eq!(health["workspace_id"], json!("default"));

        // Guarded routes refuse a missing token.
        let refused = client
            .get(format!("{base}/layers"))
            .send()
            .await
            .expect("layers");
        assert_eq!(refused.status().as_u16(), 401);

        // A fetch that names nothing is refused before a job exists: it used to
        // download terrain and land cover when imagery was all that was asked
        // for, and a 400 is cheaper than a surprise download.
        let unasked = auth(client.post(format!("{base}/fetch")))
            .json(&json!({ "mode": "missing" }))
            .send()
            .await
            .expect("fetch without layers");
        assert_eq!(unasked.status().as_u16(), 400);
        let message = unasked.text().await.expect("body");
        assert!(message.contains("dem, landcover, optical"), "{message}");

        // The file manager round-trip, including the download route the
        // preview pane uses and the upload method the client sends (POST).
        let made: Value = auth(client.post(format!("{base}/ws/text")))
            .json(&json!({ "path": "outputs/note.txt", "text": "hello sandbox" }))
            .send()
            .await
            .expect("create text")
            .json()
            .await
            .expect("create");
        assert_eq!(made["path"], json!("outputs/note.txt"));
        let downloaded = auth(client.get(format!("{base}/ws/download?path=outputs/note.txt")))
            .send()
            .await
            .expect("download");
        assert_eq!(downloaded.status().as_u16(), 200);
        assert_eq!(downloaded.text().await.expect("body"), "hello sandbox");

        let boundary = "contract-boundary";
        let body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"up.txt\"\r\nContent-Type: text/plain\r\n\r\nuploaded-bytes\r\n--{boundary}--\r\n"
        );
        let uploaded: Value = auth(client.post(format!("{base}/ws/upload?path=outputs")))
            .header(
                "content-type",
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body)
            .send()
            .await
            .expect("upload")
            .json()
            .await
            .expect("upload json");
        assert_eq!(uploaded["name"], json!("up.txt"));

        // Workspace scoping: a header-named workspace sees its own folders.
        let scoped_health: Value = client
            .get(format!("{base}/health"))
            .header("x-workspace-id", "team-a")
            .send()
            .await
            .expect("scoped health")
            .json()
            .await
            .expect("scoped json");
        assert_eq!(scoped_health["workspace_id"], json!("team-a"));
        let scoped_listing: Value = auth(
            client
                .get(format!("{base}/ws?path=outputs"))
                .header("x-workspace-id", "team-a"),
        )
        .send()
        .await
        .expect("scoped listing")
        .json()
        .await
        .expect("scoped listing json");
        let names: Vec<String> = scoped_listing["entries"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(|e| e.get("name").and_then(Value::as_str).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        assert!(
            !names.contains(&"note.txt".to_string()),
            "team-a must not see default's files: {names:?}"
        );

        // A prepared, georeferenced raster: indexed with its real bounds,
        // rendered as a PNG tile and identified at a point.
        let georef = GeoRef {
            epsg: 4326,
            origin_x: 29.7,
            origin_y: -19.4,
            scale_x: 0.01,
            scale_y: 0.01,
            nodata: Some(f64::NAN),
        };
        let values: Vec<f32> = (0..100).map(|i| i as f32 / 100.0).collect();
        write_geotiff_f32(
            &root.join("data/raw/dem.tif"),
            10,
            10,
            &values,
            Some(&georef),
        )
        .expect("write dem");
        let layers: Vec<Value> = auth(client.get(format!("{base}/layers")))
            .send()
            .await
            .expect("layers")
            .json()
            .await
            .expect("layers json");
        let dem = layers
            .iter()
            .find(|l| l["name"] == json!("dem"))
            .expect("dem listed");
        assert_eq!(dem["georeferenced"], json!(true));
        assert_eq!(dem["crs"], json!("EPSG:4326"));
        let bounds = dem["bounds_wgs84"].as_array().expect("bounds");
        assert!((bounds[0].as_f64().expect("w") - 29.7).abs() < 1e-9);
        assert!((bounds[2].as_f64().expect("e") - 29.8).abs() < 1e-9);

        // Slippy tile containing (29.75, -19.45) at z=12.
        let z = 12u32;
        let n = 2f64.powi(z as i32);
        let tx = (((29.75 + 180.0) / 360.0) * n).floor() as u32;
        let lat_rad = (-19.45f64).to_radians();
        let ty = (((1.0 - (lat_rad.tan() + 1.0 / lat_rad.cos()).ln() / std::f64::consts::PI) / 2.0)
            * n)
            .floor() as u32;
        let tile = auth(client.get(format!(
            "{base}/tiles/data%2Fraw%2Fdem.tif/{z}/{tx}/{ty}.png?cmap=terrain&clip=2,98"
        )))
        .send()
        .await
        .expect("tile");
        assert_eq!(tile.status().as_u16(), 200);
        assert_eq!(tile.headers()["content-type"], "image/png");
        let png_bytes = tile.bytes().await.expect("tile bytes");
        assert_eq!(&png_bytes[0..8], &[137, 80, 78, 71, 13, 10, 26, 10]);

        let identified: Vec<Value> = auth(client.get(format!(
            "{base}/identify?layers=data%2Fraw%2Fdem.tif&lat=-19.455&lon=29.755"
        )))
        .send()
        .await
        .expect("identify")
        .json()
        .await
        .expect("identify json");
        assert_eq!(
            identified.len(),
            1,
            "point should land in the dem: {identified:?}"
        );

        // The synchronous overlay contract, then sites read back from it.
        let mut inputs = BTreeMap::new();
        let mut weights = BTreeMap::new();
        for name in crate::catalogue::category_inputs("water") {
            let rel = format!("data/raw/{name}.tif");
            write_geotiff_f32(&root.join(&rel), 4, 4, &[0.5f32; 16], Some(&georef))
                .expect("write input");
            inputs.insert(name.clone(), rel);
            weights.insert(name, 1.0 / 7.0);
        }
        let run: Value = auth(client.post(format!("{base}/run")))
            .json(&json!({ "category": "water", "inputs": inputs, "weights": weights }))
            .send()
            .await
            .expect("run")
            .json()
            .await
            .expect("run json");
        assert_eq!(run["category"], json!("water"));
        assert!(run["output"]
            .as_str()
            .expect("output")
            .starts_with("outputs/water-suitability-"));

        let sites: Vec<Value> = auth(client.get(format!("{base}/sites")))
            .send()
            .await
            .expect("sites")
            .json()
            .await
            .expect("sites json");
        assert_eq!(sites.len(), 1);
        assert!(sites[0]["count"].as_u64().expect("count") >= 1);

        // The job contract: categories run as a job that terminates.
        let job: Value = auth(client.post(format!("{base}/run")))
            .json(&json!({ "categories": ["soil"] }))
            .send()
            .await
            .expect("run job")
            .json()
            .await
            .expect("run job json");
        let job_id = job["id"].as_str().expect("job id").to_string();
        let mut final_status = String::new();
        for _ in 0..50 {
            let info: Value = auth(client.get(format!("{base}/jobs/{job_id}")))
                .send()
                .await
                .expect("job info")
                .json()
                .await
                .expect("job json");
            final_status = info["status"].as_str().unwrap_or("").to_string();
            if final_status == "done" || final_status == "error" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert_eq!(
            final_status, "error",
            "soil has no prepared inputs here, so the job must say so"
        );

        // The methods library: roster, card, plan, then a run that has to write
        // the surface and a sidecar that admits what it did not check.
        let roster: Value = auth(client.get(format!("{base}/methods")))
            .send()
            .await
            .expect("methods")
            .json()
            .await
            .expect("methods json");
        assert_eq!(roster["domains"].as_array().expect("domains").len(), 4);
        assert!(
            roster["version"].is_string(),
            "the roster carries a version"
        );
        let minerals = roster["domains"]
            .as_array()
            .expect("domains")
            .iter()
            .find(|domain| domain["domain"] == json!("minerals"))
            .expect("minerals domain");
        assert!(minerals["methods"]
            .as_array()
            .expect("methods list")
            .iter()
            .any(|method| method["id"] == json!("minerals.orogenic-gold")));

        let card: Value = auth(client.get(format!("{base}/methods/minerals.orogenic-gold")))
            .send()
            .await
            .expect("method card")
            .json()
            .await
            .expect("card json");
        assert_eq!(card["criteria"].as_array().expect("criteria").len(), 4);
        assert_eq!(card["weights"]["iron_oxide"], json!(0.34));

        let unknown = auth(client.get(format!("{base}/methods/not.a-method")))
            .send()
            .await
            .expect("unknown method");
        assert_eq!(unknown.status().as_u16(), 400);

        let plan: Value = auth(client.get(format!("{base}/methods/minerals.orogenic-gold/plan")))
            .send()
            .await
            .expect("plan")
            .json()
            .await
            .expect("plan json");
        assert!(plan["inputs"].is_array(), "the plan lists its sources");
        assert_eq!(
            plan["criterionInputs"]
                .as_array()
                .expect("criterionInputs")
                .len(),
            4
        );

        // Four criteria and two land-cover masks, all on the AOI's grid.
        let mut method_inputs = serde_json::Map::new();
        for name in [
            "iron_oxide",
            "hydroxyl_clay",
            "ferrous_mafic",
            "relative_relief",
        ] {
            let rel = format!("data/external/{name}.tif");
            write_geotiff_f32(&root.join(&rel), 10, 10, &[0.5f32; 100], Some(&georef))
                .expect("write criterion");
            method_inputs.insert(name.to_string(), json!(rel));
        }
        write_geotiff_f32(
            &root.join("data/external/lc.tif"),
            10,
            10,
            &[10f32; 100],
            Some(&georef),
        )
        .expect("write land cover");
        method_inputs.insert("open_water".to_string(), json!("data/external/lc.tif"));
        method_inputs.insert("builtup".to_string(), json!("data/external/lc.tif"));
        let happened: Value =
            auth(client.post(format!("{base}/methods/minerals.orogenic-gold/run")))
                .json(&json!({ "inputs": method_inputs }))
                .send()
                .await
                .expect("method run")
                .json()
                .await
                .expect("method run json");
        assert_eq!(happened["methodId"], json!("minerals.orogenic-gold"));
        let output = happened["output"].as_str().expect("output");
        assert!(
            output.starts_with("outputs/"),
            "output stays in the workspace"
        );
        assert!(root.join(output).is_file(), "the surface was written");
        let sidecar = root.join(happened["sidecar"].as_str().expect("sidecar"));
        assert!(sidecar.is_file(), "the sidecar was written");
        let note: Value =
            serde_json::from_str(&std::fs::read_to_string(&sidecar).expect("read sidecar"))
                .expect("sidecar json");
        let said = note["limitations"].as_str().expect("limitations");
        assert!(
            said.contains("nothing was resampled") && said.contains("(30 m)"),
            "the sidecar must say what it did and did not check: {said}"
        );

        // A weight the loader would refuse cannot arrive through the body.
        let bad_weight = auth(client.post(format!("{base}/methods/minerals.orogenic-gold/run")))
            .json(&json!({ "weights": { "iron_oxide": -0.5, "hydroxyl_clay": 1.5 } }))
            .send()
            .await
            .expect("bad weight");
        assert_eq!(bad_weight.status().as_u16(), 400);

        // Layer delete + cache clear round out the formerly-501 file ops.
        let removed = auth(client.request(
            reqwest::Method::DELETE,
            format!("{base}/layers/data%2Fraw%2Fdem.tif"),
        ))
        .send()
        .await
        .expect("delete");
        assert_eq!(removed.status().as_u16(), 200);
        let cleared: Value = auth(client.post(format!("{base}/cache/clear")))
            .json(&json!({ "target": "outputs" }))
            .send()
            .await
            .expect("clear")
            .json()
            .await
            .expect("clear json");
        assert!(cleared["files_removed"].as_u64().expect("removed") >= 1);

        server.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_percent_encoded_path_is_a_name_again() {
        assert_eq!(percent_decode("outputs%2Fsite.tif"), "outputs/site.tif");
        assert_eq!(percent_decode("plain.tif"), "plain.tif");
        assert_eq!(percent_decode("bad%zz"), "bad%zz");
    }
}
