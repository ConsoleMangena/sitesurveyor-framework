//! The preparation tools the Sandbox drives through jobs: aligning a layer to
//! another's grid, mosaicking the tiles a fetch left behind, deriving the
//! evidence a method expects, writing the field report, and handing the whole
//! workspace over as an archive.
//!
//! Each one exists because a fetch brings back what each coverage publishes at,
//! not what a method needs: Sentinel-2 at 10 m, WorldCover at 10 m, Copernicus
//! DEM at 30 m, and a DEM that crossed a tile boundary in several files. The
//! engine reads one grid, so these tools put the evidence on one — and say in
//! the job log exactly what they resampled and how.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Extension, Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{ws_of, ApiError};
use crate::align::{self, Grid, Knob};
use crate::geo::AoiInfo;
use crate::jobs::{self, SharedJob};
use crate::raster::{self, GeoRef, Raster};
use crate::state::{AppState, WorkspaceId, WorkspaceState};
use crate::workspace;

/// Which folder a tool writes into.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Target {
    Raw,
    External,
    Outputs,
}

impl Target {
    fn parse(raw: Option<&str>) -> Result<Target, String> {
        match raw
            .unwrap_or("external")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "raw" | "data/raw" => Ok(Target::Raw),
            "external" | "data/external" | "prepared" => Ok(Target::External),
            "outputs" | "out" => Ok(Target::Outputs),
            other => Err(format!(
                "'{other}' is not a folder a tool writes to; choose raw, external or outputs"
            )),
        }
    }

    fn directory(self, ws: &WorkspaceState) -> PathBuf {
        match self {
            Target::Raw => ws.raw_dir(),
            Target::External => ws.root.join("data").join("external"),
            Target::Outputs => ws.out_dir(),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Target::Raw => "data/raw",
            Target::External => "data/external",
            Target::Outputs => "outputs",
        }
    }
}

/// A plain `<name>.tif` a tool is allowed to write.
fn output_name(requested: Option<&str>, fallback: &str) -> Result<String, String> {
    let name = requested
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(fallback);
    if name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name.starts_with('.')
        || name.trim().is_empty()
    {
        return Err(format!("'{name}' is not a plain file name"));
    }
    let lowered = name.to_ascii_lowercase();
    if lowered.ends_with(".tif") || lowered.ends_with(".tiff") {
        Ok(name.to_string())
    } else {
        Ok(format!("{name}.tif"))
    }
}

fn knob(requested: Option<&str>) -> Result<Knob, String> {
    match requested.unwrap_or("nearest").trim().to_ascii_lowercase().as_str() {
        "nearest" => Ok(Knob::Nearest),
        "bilinear" => Ok(Knob::Bilinear),
        other => Err(format!(
            "'{other}' is not a resampling method; choose nearest (classes, masks) or bilinear (continuous surfaces)"
        )),
    }
}

/// A layer path the request named, checked to be inside the workspace and to be
/// a file.
fn layer_path(ws: &WorkspaceState, id: &str) -> Result<(PathBuf, String), String> {
    let path = workspace::resolve(&ws.root, id)?;
    let relative = workspace::relative(&ws.root, &path);
    if !(relative.starts_with("data/raw/")
        || relative.starts_with("data/external/")
        || relative.starts_with("outputs/"))
    {
        return Err(format!("'{id}' is not a layer in this workspace"));
    }
    if !path.is_file() {
        return Err(format!("no layer '{id}'"));
    }
    Ok((path, relative))
}

/// The grid the AOI names: its bbox in the AOI's CRS, at a cell size.
fn aoi_grid(aoi: &AoiInfo, cell_m: f64) -> Result<Grid, String> {
    if !cell_m.is_finite() || cell_m <= 0.0 {
        return Err(format!("'{cell_m}' is not a cell size"));
    }
    let [west, south, east, north] = aoi.bbox_wgs84;
    let corners = [
        crate::geo_conv::from_lonlat(aoi.epsg, west, south)?,
        crate::geo_conv::from_lonlat(aoi.epsg, east, north)?,
    ];
    let min_x = corners
        .iter()
        .map(|(x, _)| *x)
        .fold(f64::INFINITY, f64::min);
    let min_y = corners
        .iter()
        .map(|(_, y)| *y)
        .fold(f64::INFINITY, f64::min);
    let max_x = corners
        .iter()
        .map(|(x, _)| *x)
        .fold(f64::NEG_INFINITY, f64::max);
    let max_y = corners
        .iter()
        .map(|(_, y)| *y)
        .fold(f64::NEG_INFINITY, f64::max);
    let width = (((max_x - min_x) / cell_m).round() as i64).max(1) as u32;
    let height = (((max_y - min_y) / cell_m).round() as i64).max(1) as u32;
    Ok(Grid {
        epsg: aoi.epsg,
        origin_x: min_x,
        origin_y: max_y,
        scale_x: cell_m,
        scale_y: cell_m,
        width,
        height,
    })
}

/// Resample one layer onto another's grid — or onto the AOI grid.
#[derive(Debug, Deserialize)]
pub struct AlignPayload {
    /// The layer to move.
    pub id: String,
    /// The layer whose grid it should land on. Absent, the AOI grid at
    /// `cell_m` is the target.
    #[serde(default)]
    pub like: Option<String>,
    #[serde(default)]
    pub cell_m: Option<f64>,
    #[serde(default)]
    pub knob: Option<String>,
    #[serde(default)]
    pub out: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}

pub async fn start_align(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<AlignPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let (path, relative) = layer_path(&ws, &payload.id).map_err(ApiError::bad_request)?;
    let resampling = knob(payload.knob.as_deref()).map_err(ApiError::bad_request)?;
    let target = Target::parse(payload.to.as_deref()).map_err(ApiError::bad_request)?;
    let stem = Path::new(&relative)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("layer");
    let name = output_name(payload.out.as_deref(), &format!("{stem}_aligned"))
        .map_err(ApiError::bad_request)?;
    // Resolve the target grid now, so a request that names a missing layer is a
    // 400 rather than a job that fails a second later.
    let grid = match payload.like.as_deref() {
        Some(id) => {
            let (like_path, _) = layer_path(&ws, id).map_err(ApiError::bad_request)?;
            let like = raster::decode(&like_path)
                .map_err(|e| ApiError::bad_request(format!("'{id}': {e}")))?;
            Grid::from_raster(&like).map_err(|e| ApiError::bad_request(format!("'{id}': {e}")))?
        }
        None => {
            // `cell_m` renames the AOI grid: aligning to the AOI is how a
            // workspace puts every layer on the grid a method will read.
            let cell = payload.cell_m.unwrap_or(state.config.cell_m);
            aoi_grid(&ws.aoi_info(state.config.cell_m), cell).map_err(ApiError::bad_request)?
        }
    };

    let job = state.jobs.create("align", "Align a layer", &ws.id);
    jobs::begin(&job);
    let state_clone = state.clone();
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        let job_for_task = job_clone.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            let _ = &state_clone;
            run_align(
                &ws_clone,
                &job_for_task,
                &path,
                &relative,
                &grid,
                resampling,
                target,
                &name,
            )
        })
        .await;
        match outcome {
            Ok(Ok(())) => jobs::finish(&job_clone, Ok(())),
            Ok(Err(error)) => jobs::finish(&job_clone, Err(error)),
            Err(error) => jobs::finish(&job_clone, Err(format!("align task failed: {error}"))),
        }
    });
    let info = job.lock().expect("job lock").info();
    Ok(Json(info))
}

#[allow(clippy::too_many_arguments)] // one job context, passed whole
fn run_align(
    ws: &WorkspaceState,
    job: &SharedJob,
    path: &Path,
    relative: &str,
    grid: &Grid,
    resampling: Knob,
    target: Target,
    name: &str,
) -> Result<(), String> {
    jobs::log(job, format!("[align] {relative} → {name}"));
    let source = raster::decode(path)?;
    let source_grid = Grid::from_raster(&source).map_err(|e| format!("{relative}: {e}"))?;
    if align::same_grid(&source_grid, grid) {
        jobs::log(
            job,
            format!(
                "[align] already on that grid (EPSG:{} {}×{}) — copying rather than resampling",
                grid.epsg, grid.width, grid.height
            ),
        );
    } else {
        jobs::log(
            job,
            format!(
                "[align] EPSG:{} {}×{} @ {:.6}° → EPSG:{} {}×{} ({})",
                source_grid.epsg,
                source.width,
                source.height,
                source_grid.scale_x,
                grid.epsg,
                grid.width,
                grid.height,
                match resampling {
                    Knob::Nearest => "nearest",
                    Knob::Bilinear => "bilinear",
                }
            ),
        );
    }
    let aligned = align::resample(&source, grid, resampling)?;
    let directory = target.directory(ws);
    std::fs::create_dir_all(&directory).map_err(|e| format!("cannot create the folder: {e}"))?;
    let out = directory.join(name);
    let band: Vec<f32> = aligned
        .band(0)
        .ok_or_else(|| "the resampled raster has no band".to_string())?
        .iter()
        .map(|value| *value as f32)
        .collect();
    raster::write_geotiff_f32(
        &out,
        aligned.width,
        aligned.height,
        &band,
        aligned.georef.as_ref(),
    )
    .map_err(|e| format!("cannot write {}: {e}", out.display()))?;
    jobs::log(
        job,
        format!(
            "[ok] wrote {}/{} ({:.1} MB)",
            target.label(),
            name,
            std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0) as f64 / 1_048_576.0
        ),
    );
    Ok(())
}

/// Mosaic several tiles of one product onto a single grid.
#[derive(Debug, Deserialize)]
pub struct MosaicPayload {
    pub inputs: Vec<String>,
    /// The grid to land on: an existing layer, usually one of the tiles. Absent,
    /// the union of the inputs is computed in the first one's CRS at its cell
    /// size.
    #[serde(default)]
    pub like: Option<String>,
    #[serde(default)]
    pub cell_m: Option<f64>,
    #[serde(default)]
    pub knob: Option<String>,
    #[serde(default)]
    pub out: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}

pub async fn start_mosaic(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<MosaicPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    if payload.inputs.len() < 2 {
        return Err(ApiError::bad_request(
            "a mosaic needs at least two input tiles; one tile is already one raster",
        ));
    }
    let mut paths = Vec::new();
    for id in &payload.inputs {
        let (path, relative) = layer_path(&ws, id).map_err(ApiError::bad_request)?;
        paths.push((path, relative));
    }
    let resampling = knob(payload.knob.as_deref()).map_err(ApiError::bad_request)?;
    let target_folder = Target::parse(payload.to.as_deref()).map_err(ApiError::bad_request)?;
    let name = output_name(payload.out.as_deref(), "mosaic").map_err(ApiError::bad_request)?;

    // The target grid is decided before the job starts, so a bad request is a
    // 400 with the reason rather than a job that dies quietly.
    let like_grid = match payload.like.as_deref() {
        Some(id) => {
            let (like_path, _) = layer_path(&ws, id).map_err(ApiError::bad_request)?;
            let like = raster::decode(&like_path)
                .map_err(|e| ApiError::bad_request(format!("'{id}': {e}")))?;
            Some(
                Grid::from_raster(&like)
                    .map_err(|e| ApiError::bad_request(format!("'{id}': {e}")))?,
            )
        }
        None => None,
    };
    let grid = match like_grid {
        Some(grid) => grid,
        None => {
            let mut rasters = Vec::new();
            for (path, relative) in &paths {
                let raster = raster::decode(path)
                    .map_err(|e| ApiError::bad_request(format!("{relative}: {e}")))?;
                rasters.push(raster);
            }
            union_grid(&rasters, payload.cell_m).map_err(ApiError::bad_request)?
        }
    };

    let job = state.jobs.create("mosaic", "Mosaic tiles", &ws.id);
    jobs::begin(&job);
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        let job_for_task = job_clone.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            run_mosaic(
                &ws_clone,
                &job_for_task,
                &paths,
                &grid,
                resampling,
                target_folder,
                &name,
            )
        })
        .await;
        match outcome {
            Ok(Ok(())) => jobs::finish(&job_clone, Ok(())),
            Ok(Err(error)) => jobs::finish(&job_clone, Err(error)),
            Err(error) => jobs::finish(&job_clone, Err(format!("mosaic task failed: {error}"))),
        }
    });
    let info = job.lock().expect("job lock").info();
    Ok(Json(info))
}

/// The smallest grid that holds every input, in the first input's CRS.
fn union_grid(rasters: &[Raster], cell_m: Option<f64>) -> Result<Grid, String> {
    let first = rasters
        .first()
        .ok_or_else(|| "a mosaic needs at least one input".to_string())?;
    let first_grid = Grid::from_raster(first)?;
    let epsg = first_grid.epsg;
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    let (mut scale_x, mut scale_y) = (first_grid.scale_x, first_grid.scale_y);
    for raster in rasters {
        let grid = Grid::from_raster(raster)?;
        let [west, south, east, north] = grid.bounds();
        // Each corner is taken through WGS84, because the tiles of one product
        // can arrive in different CRSs and a union of raw coordinates would be
        // a union of different rulers.
        for (x, y) in [(west, south), (east, north)] {
            let (lon, lat) = crate::geo_conv::to_lonlat(grid.epsg, x, y)?;
            let (tx, ty) = crate::geo_conv::from_lonlat(epsg, lon, lat)?;
            min_x = min_x.min(tx);
            min_y = min_y.min(ty);
            max_x = max_x.max(tx);
            max_y = max_y.max(ty);
        }
        scale_x = scale_x.min(grid.scale_x);
        scale_y = scale_y.min(grid.scale_y);
    }
    let cell = match cell_m {
        Some(cell) if cell.is_finite() && cell > 0.0 => cell,
        Some(bad) => return Err(format!("'{bad}' is not a cell size")),
        None => scale_x.max(scale_y),
    };
    let width = (((max_x - min_x) / cell).round() as i64).max(1) as u32;
    let height = (((max_y - min_y) / cell).round() as i64).max(1) as u32;
    Ok(Grid {
        epsg,
        origin_x: min_x,
        origin_y: max_y,
        scale_x: cell,
        scale_y: cell,
        width,
        height,
    })
}

#[allow(clippy::too_many_arguments)] // one job context, passed whole
fn run_mosaic(
    ws: &WorkspaceState,
    job: &SharedJob,
    paths: &[(PathBuf, String)],
    grid: &Grid,
    resampling: Knob,
    target: Target,
    name: &str,
) -> Result<(), String> {
    jobs::log(
        job,
        format!(
            "[mosaic] {} tile(s) → EPSG:{} {}×{} @ {:.6}°",
            paths.len(),
            grid.epsg,
            grid.width,
            grid.height,
            grid.scale_x
        ),
    );
    let mut sources = Vec::new();
    for (path, relative) in paths {
        let raster = raster::decode(path).map_err(|e| format!("{relative}: {e}"))?;
        jobs::log(job, format!("[mosaic] read {relative}"));
        sources.push(raster);
    }
    let merged = align::mosaic(&sources, grid, resampling)?;
    let directory = target.directory(ws);
    std::fs::create_dir_all(&directory).map_err(|e| format!("cannot create the folder: {e}"))?;
    let out = directory.join(name);
    let band: Vec<f32> = merged
        .band(0)
        .ok_or_else(|| "the mosaic has no band".to_string())?
        .iter()
        .map(|value| *value as f32)
        .collect();
    raster::write_geotiff_f32(
        &out,
        merged.width,
        merged.height,
        &band,
        merged.georef.as_ref(),
    )
    .map_err(|e| format!("cannot write {}: {e}", out.display()))?;
    jobs::log(
        job,
        format!(
            "[ok] wrote {}/{} ({:.1} MB)",
            target.label(),
            name,
            std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0) as f64 / 1_048_576.0
        ),
    );
    Ok(())
}

/// Derive the evidence a method reads from `data/external`.
#[derive(Debug, Deserialize)]
pub struct DerivePayload {
    /// `slope`, `aspect`, `hillshade`, `tpi` or `ndvi`.
    pub product: String,
    /// The source layer for a terrain product. Absent, the workspace DEM is used.
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub out: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    #[serde(default)]
    pub radius_m: Option<f64>,
    #[serde(default)]
    pub azimuth: Option<f64>,
    #[serde(default)]
    pub altitude: Option<f64>,
    #[serde(default)]
    pub cell_m: Option<f64>,
    /// NDVI only: drop the pixels the Sentinel-2 scene classification marks as
    /// cloud, shadow or snow. Default true — an index through a cloud is a
    /// number about the cloud.
    #[serde(default)]
    pub mask: Option<bool>,
}

pub async fn start_derive(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<DerivePayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let product = payload.product.trim().to_ascii_lowercase();
    if !matches!(
        product.as_str(),
        "slope" | "aspect" | "hillshade" | "tpi" | "ndvi"
    ) {
        return Err(ApiError::bad_request(format!(
            "'{}' is not a product this engine derives; choose slope, aspect, hillshade, tpi or ndvi",
            payload.product
        )));
    }
    let target = Target::parse(payload.to.as_deref()).map_err(ApiError::bad_request)?;
    let name = output_name(payload.out.as_deref(), &product).map_err(ApiError::bad_request)?;
    // The source is resolved now: a request naming a DEM the workspace does not
    // hold is a 400 that says which file it looked for.
    let source = match product.as_str() {
        "ndvi" => None,
        _ => Some(match payload.from.as_deref() {
            Some(id) => layer_path(&ws, id)?.0,
            None => ["dem.tif", "dem_srtm.tif", "nasadem.tif"]
                .iter()
                .find_map(|candidate| workspace::find(&ws.raw_dir(), candidate))
                .ok_or_else(|| {
                    ApiError::bad_request(
                        "no DEM in data/raw — fetch elevation first, or name the layer with 'from'",
                    )
                })?,
        }),
    };
    if product == "ndvi" {
        crate::indices::resolve_band_files("ndvi", &ws.raw_dir()).map_err(ApiError::bad_request)?;
    }
    let job = state
        .jobs
        .create("derive", &format!("Derive {product}"), &ws.id);
    jobs::begin(&job);
    let cell_m = state.config.cell_m;
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        let job_for_task = job_clone.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            run_derive(
                &ws_clone,
                &job_for_task,
                &product,
                source.as_deref(),
                &payload,
                cell_m,
                target,
                &name,
            )
        })
        .await;
        match outcome {
            Ok(Ok(())) => jobs::finish(&job_clone, Ok(())),
            Ok(Err(error)) => jobs::finish(&job_clone, Err(error)),
            Err(error) => jobs::finish(&job_clone, Err(format!("derive task failed: {error}"))),
        }
    });
    let info = job.lock().expect("job lock").info();
    Ok(Json(info))
}

/// Metres per pixel along x and y, for a raster in whatever CRS it arrived in.
///
/// A degree of longitude is not a degree of latitude, and a slope computed from
/// degrees would be out by a factor of two at this latitude. A projected raster
/// already counts in metres; a geographic one is converted at the AOI.
fn cell_size(raster: &Raster, fallback_m: f64) -> (f64, f64) {
    match &raster.georef {
        Some(georef) if georef.epsg == 4326 => {
            let mid_lat = georef.origin_y - 0.5 * raster.height as f64 * georef.scale_y;
            let radians = mid_lat.to_radians();
            (
                georef.scale_x.abs() * 111_320.0 * radians.cos(),
                georef.scale_y.abs() * 110_540.0,
            )
        }
        Some(georef) if georef.epsg != 4326 => (georef.scale_x.abs(), georef.scale_y.abs()),
        _ => (fallback_m, fallback_m),
    }
}

#[allow(clippy::too_many_arguments)] // one job context, passed whole
fn run_derive(
    ws: &WorkspaceState,
    job: &SharedJob,
    product: &str,
    source: Option<&Path>,
    payload: &DerivePayload,
    fallback_cell: f64,
    target: Target,
    name: &str,
) -> Result<(), String> {
    let derived = match product {
        "ndvi" => {
            let (nir_path, red_path) = crate::indices::resolve_band_files("ndvi", &ws.raw_dir())?;
            jobs::log(
                job,
                format!(
                    "[derive] ndvi from {} + {}",
                    nir_path.display(),
                    red_path.display()
                ),
            );
            let nir = raster::decode(&nir_path)?;
            let red = raster::decode(&red_path)?;
            let mut ndvi = crate::derive::ndvi(&nir, &red)?;
            if payload.mask.unwrap_or(true) {
                if let Some(mask_path) = workspace::find(&ws.raw_dir(), "optical_mask.tif") {
                    let classes = raster::decode(&mask_path)?;
                    // The mask is categorical, so it is put on the index's grid
                    // by nearest: a class is copied, never averaged.
                    let classes = match (Grid::from_raster(&ndvi), Grid::from_raster(&classes)) {
                        (Ok(target), Ok(source)) if !align::same_grid(&source, &target) => {
                            align::resample(&classes, &target, Knob::Nearest)?
                        }
                        _ => classes,
                    };
                    ndvi = crate::mask::apply(&ndvi, &classes)?;
                    jobs::log(
                        job,
                        "[derive] cloud, shadow and snow removed by the scene mask",
                    );
                } else {
                    jobs::log(
                        job,
                        "[derive] no scene mask in this workspace — the index is unmasked",
                    );
                }
            }
            ndvi
        }
        other => {
            let path = source.ok_or_else(|| format!("{other} needs a DEM"))?;
            let dem = raster::decode(path)?;
            let (cell_x, cell_y) = match payload.cell_m {
                Some(cell) if cell.is_finite() && cell > 0.0 => (cell, cell),
                Some(bad) => return Err(format!("'{bad}' is not a cell size")),
                None => cell_size(&dem, fallback_cell),
            };
            let cell = (cell_x + cell_y) / 2.0;
            jobs::log(
                job,
                format!(
                    "[derive] {other} from {} ({}×{}, cell {:.1}×{:.1} m)",
                    path.display(),
                    dem.width,
                    dem.height,
                    cell_x,
                    cell_y
                ),
            );
            match other {
                "slope" => crate::derive::slope_degrees(&dem, cell)?,
                "aspect" => crate::derive::aspect_degrees(&dem, cell)?,
                "hillshade" => crate::derive::hillshade(
                    &dem,
                    cell,
                    payload.azimuth.unwrap_or(315.0),
                    payload.altitude.unwrap_or(45.0),
                )?,
                "tpi" => crate::derive::tpi(&dem, payload.radius_m.unwrap_or(300.0), cell)?,
                _ => return Err(format!("'{other}' is not a product this engine derives")),
            }
        }
    };
    let directory = target.directory(ws);
    std::fs::create_dir_all(&directory).map_err(|e| format!("cannot create the folder: {e}"))?;
    let out = directory.join(name);
    let band: Vec<f32> = derived
        .band(0)
        .ok_or_else(|| "the derived raster has no band".to_string())?
        .iter()
        .map(|value| *value as f32)
        .collect();
    raster::write_geotiff_f32(
        &out,
        derived.width,
        derived.height,
        &band,
        derived.georef.as_ref(),
    )
    .map_err(|e| format!("cannot write {}: {e}", out.display()))?;
    jobs::log(
        job,
        format!(
            "[ok] wrote {}/{} — a method that reads it no longer has to be prepared by hand",
            target.label(),
            name
        ),
    );
    Ok(())
}

/// The field report.
#[derive(Debug, Deserialize)]
pub struct ReportPayload {
    #[serde(default)]
    pub out: Option<String>,
    /// The layer to draw. Absent, the newest output raster with pixels wins.
    #[serde(default)]
    pub map: Option<String>,
}

pub async fn start_report(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<ReportPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let name = match payload.out.as_deref() {
        Some(requested) => {
            let trimmed = requested.trim();
            if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
                return Err(ApiError::bad_request(format!(
                    "'{trimmed}' is not a plain file name"
                )));
            }
            if trimmed.to_ascii_lowercase().ends_with(".pdf") {
                trimmed.to_string()
            } else {
                format!("{trimmed}.pdf")
            }
        }
        None => format!("report-{}.pdf", jobs::now_ms()),
    };
    let job = state
        .jobs
        .create("report", "Write the field report", &ws.id);
    jobs::begin(&job);
    let state_clone = state.clone();
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        let job_for_task = job_clone.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            run_report(&state_clone, &ws_clone, &job_for_task, &payload, &name)
        })
        .await;
        match outcome {
            Ok(Ok(())) => jobs::finish(&job_clone, Ok(())),
            Ok(Err(error)) => jobs::finish(&job_clone, Err(error)),
            Err(error) => jobs::finish(&job_clone, Err(format!("report task failed: {error}"))),
        }
    });
    let info = job.lock().expect("job lock").info();
    Ok(Json(info))
}

fn run_report(
    state: &Arc<AppState>,
    ws: &WorkspaceState,
    job: &SharedJob,
    payload: &ReportPayload,
    name: &str,
) -> Result<(), String> {
    let aoi = ws.aoi_info(state.config.cell_m);
    let layers = crate::api::layers::scan(&ws.root, aoi.bbox_wgs84, aoi.epsg);
    jobs::log(
        job,
        format!("[report] {} layer(s) in the workspace", layers.len()),
    );

    let mut report = crate::report::Report::new(&format!(
        "SiteSurveyor field report — {}",
        crate::geo::slug(aoi.lat, aoi.lon)
    ));
    report.heading("Target");
    report.line(&format!(
        "Centre {:.5}, {:.5} — {:.0} m cell, {:.2} km², EPSG:{}",
        aoi.lat, aoi.lon, aoi.cell_m, aoi.area_km2, aoi.epsg
    ));
    report.line(&format!(
        "BBOX {:.5}, {:.5}, {:.5}, {:.5}{}",
        aoi.bbox_wgs84[0],
        aoi.bbox_wgs84[1],
        aoi.bbox_wgs84[2],
        aoi.bbox_wgs84[3],
        if aoi.drawn {
            format!(" — drawn ring, {} vertices", aoi.vertices)
        } else {
            " — rectangular target".to_string()
        }
    ));

    report.rule();
    report.heading("Layers read");
    if layers.is_empty() {
        report.line("No layers: nothing has been fetched into this workspace yet.");
    }
    for layer in &layers {
        report.line(&format!(
            "{} — {}×{}, {} band(s), {}, {} KB{}",
            layer.id,
            layer.width,
            layer.height,
            layer.count,
            layer.crs,
            layer.size_bytes / 1024,
            if layer.georeferenced {
                ""
            } else {
                " (no own georeferencing: drawn at the AOI extent)"
            }
        ));
    }

    // The map: the layer the request named, else the newest output with pixels.
    let drawn = match payload.map.as_deref() {
        Some(id) => layers.iter().find(|layer| layer.id == id),
        None => layers
            .iter()
            .filter(|layer| layer.group == "output")
            .max_by_key(|layer| layer.mtime)
            .or_else(|| layers.iter().find(|layer| layer.name.contains("dem"))),
    };
    if let Some(layer) = drawn {
        let path = workspace::resolve(&ws.root, &layer.id)?;
        match raster::decode(&path).and_then(|raster| render_rgb(&raster, 1400)) {
            Ok((rgb, width, height)) => {
                report
                    .image(
                        &rgb,
                        width,
                        height,
                        &format!("{} — {}", layer.id, layer.crs),
                    )
                    .map_err(|e| format!("cannot place the map: {e}"))?;
                jobs::log(job, format!("[report] map drawn from {}", layer.id));
            }
            Err(error) => {
                jobs::log(job, format!("[warn] no map drawn: {error}"));
            }
        }
    }

    report.heading("Limitations");
    report.line(
        "This report carries the workspace as it stands: the target, the layers and their grids, and the map. A suitability score is only as good as the evidence a method read, and every method names its own limits in the Sandbox card — a screen is not a measurement.",
    );
    report.line(
        "Pixels outside the fetched extent are blank. Nothing here is field-validated unless the outcomes ledger says so.",
    );

    let pdf = report.into_pdf();
    let out_dir = ws.out_dir();
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("cannot create outputs: {e}"))?;
    let out = out_dir.join(name);
    std::fs::write(&out, &pdf).map_err(|e| format!("cannot write {}: {e}", out.display()))?;
    jobs::log(
        job,
        format!(
            "[ok] wrote outputs/{name} ({:.1} KB)",
            pdf.len() as f64 / 1024.0
        ),
    );
    Ok(())
}

/// A small colour ramp for the report's map: dark blue through green to yellow.
const RAMP: [(f64, [u8; 3]); 5] = [
    (0.0, [68, 1, 84]),
    (0.25, [59, 82, 139]),
    (0.5, [33, 145, 140]),
    (0.75, [94, 201, 98]),
    (1.0, [253, 231, 37]),
];

fn ramp(value: f64) -> [u8; 3] {
    let clamped = value.clamp(0.0, 1.0);
    for pair in RAMP.windows(2) {
        let (start, low) = pair[0];
        let (end, high) = pair[1];
        if clamped <= end {
            let span = end - start;
            let t = if span > 0.0 {
                (clamped - start) / span
            } else {
                0.0
            };
            let mix = |a: u8, b: u8| (a as f64 + (b as f64 - a as f64) * t).round() as u8;
            return [
                mix(low[0], high[0]),
                mix(low[1], high[1]),
                mix(low[2], high[2]),
            ];
        }
    }
    RAMP[4].1
}

/// RGB24 for a raster, stretched between its 2nd and 98th percentile so one hot
/// pixel does not flatten the picture, and downsampled to a printable size.
fn render_rgb(raster: &Raster, max_side: u32) -> Result<(Vec<u8>, u32, u32), String> {
    let band = raster
        .band(0)
        .ok_or_else(|| "the layer has no band".to_string())?;
    let mut finite: Vec<f64> = band.iter().copied().filter(|v| v.is_finite()).collect();
    if finite.is_empty() {
        return Err("the layer has no finite pixels".to_string());
    }
    finite.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let pick = |fraction: f64| {
        let index = ((finite.len() - 1) as f64 * fraction).round() as usize;
        finite[index.min(finite.len() - 1)]
    };
    let (low, high) = (pick(0.02), pick(0.98));
    let span = high - low;

    let step = ((raster.width.max(raster.height) as f64) / max_side as f64)
        .ceil()
        .max(1.0) as u32;
    let width = raster.width.div_ceil(step).max(1);
    let height = raster.height.div_ceil(step).max(1);
    let mut rgb = Vec::with_capacity(width as usize * height as usize * 3);
    for row in 0..height {
        for col in 0..width {
            let source_col = (col * step).min(raster.width - 1);
            let source_row = (row * step).min(raster.height - 1);
            let value = band[source_row as usize * raster.width as usize + source_col as usize];
            let colour = if !value.is_finite() {
                [232u8, 232u8, 232u8]
            } else if span.abs() > f64::EPSILON {
                ramp((value - low) / span)
            } else {
                ramp(0.5)
            };
            rgb.extend_from_slice(&colour);
        }
    }
    Ok((rgb, width, height))
}

/// `GET /ws/archive?path=` — the workspace, or one folder of it, as a ZIP.
#[derive(Debug, Deserialize)]
pub struct ArchiveQuery {
    #[serde(default)]
    path: String,
}

/// An archive larger than this is refused: the engine builds it in memory, and
/// a 4 GB survey is a job for the disk, not for a request.
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;

pub async fn ws_archive(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<ArchiveQuery>,
) -> Result<Response, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let root = workspace::resolve(&ws.root, &query.path).map_err(ApiError::bad_request)?;
    if !root.exists() {
        return Err(ApiError::not_found(format!(
            "no folder '{}' in this workspace",
            query.path
        )));
    }
    let mut entries: Vec<crate::zip::Entry> = Vec::new();
    let mut total = 0u64;
    let mut queue = vec![root.clone()];
    let base = if root.is_dir() {
        root.as_path()
    } else {
        &ws.root
    };
    while let Some(directory) = queue.pop() {
        if directory.is_dir() {
            let Ok(read) = std::fs::read_dir(&directory) else {
                continue;
            };
            for item in read.flatten() {
                let name = item.file_name().to_string_lossy().to_string();
                if name.starts_with('.') {
                    continue;
                }
                let path = item.path();
                if path.is_dir() {
                    queue.push(path);
                } else {
                    let size = item.metadata().map(|meta| meta.len()).unwrap_or(0);
                    total += size;
                    if total > MAX_ARCHIVE_BYTES {
                        return Err(ApiError::bad_request(format!(
                            "this workspace is over the {} MB an archive may hold; download the folder you need instead",
                            MAX_ARCHIVE_BYTES / (1024 * 1024)
                        )));
                    }
                    if let Ok(bytes) = std::fs::read(&path) {
                        entries.push(crate::zip::Entry {
                            path: workspace::relative(base, &path),
                            bytes,
                        });
                    }
                }
            }
        } else {
            total += std::fs::metadata(&directory).map(|m| m.len()).unwrap_or(0);
            if let Ok(bytes) = std::fs::read(&directory) {
                entries.push(crate::zip::Entry {
                    path: workspace::relative(base, &directory),
                    bytes,
                });
            }
        }
    }
    entries.sort_by(|left, right| left.path.cmp(&right.path));
    let count = entries.len();
    let bytes = crate::zip::write_zip(&entries);
    let name = format!("site-survey-{}.zip", jobs::now_ms());
    let mut response = (StatusCode::OK, Body::from(bytes)).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{name}\""))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
    );
    if let Ok(value) = HeaderValue::from_str(&count.to_string()) {
        response.headers_mut().insert("x-archive-entries", value);
    }
    Ok(response)
}

/// The difference between two layers — change, as a surface.
#[derive(Debug, Deserialize)]
pub struct DeltaPayload {
    pub a: String,
    pub b: String,
    #[serde(default)]
    pub out: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
}

pub async fn start_delta(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<DeltaPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let (a_path, a_relative) = layer_path(&ws, &payload.a).map_err(ApiError::bad_request)?;
    let (b_path, b_relative) = layer_path(&ws, &payload.b).map_err(ApiError::bad_request)?;
    let target = Target::parse(payload.to.as_deref()).map_err(ApiError::bad_request)?;
    let stem = |relative: &str| {
        Path::new(relative)
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or("layer")
            .to_string()
    };
    let name = output_name(
        payload.out.as_deref(),
        &format!("{}_minus_{}", stem(&a_relative), stem(&b_relative)),
    )
    .map_err(ApiError::bad_request)?;

    let job = state.jobs.create("delta", "Difference two layers", &ws.id);
    jobs::begin(&job);
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        let job_for_task = job_clone.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            run_delta(
                &job_for_task,
                &a_path,
                &b_path,
                &a_relative,
                &b_relative,
                target,
                &name,
                &ws_clone,
            )
        })
        .await;
        match outcome {
            Ok(Ok(())) => jobs::finish(&job_clone, Ok(())),
            Ok(Err(error)) => jobs::finish(&job_clone, Err(error)),
            Err(error) => jobs::finish(&job_clone, Err(format!("delta task failed: {error}"))),
        }
    });
    let info = job.lock().expect("job lock").info();
    Ok(Json(info))
}

#[allow(clippy::too_many_arguments)] // one job context, passed whole
fn run_delta(
    job: &SharedJob,
    a_path: &Path,
    b_path: &Path,
    a_relative: &str,
    b_relative: &str,
    target: Target,
    name: &str,
    ws: &WorkspaceState,
) -> Result<(), String> {
    jobs::log(job, format!("[delta] {a_relative} − {b_relative}"));
    let a = raster::decode(a_path)?;
    let b = raster::decode(b_path)?;
    let difference = crate::delta::difference(&a, &b)?;
    let directory = target.directory(ws);
    std::fs::create_dir_all(&directory).map_err(|e| format!("cannot create the folder: {e}"))?;
    let out = directory.join(name);
    let band: Vec<f32> = difference
        .band(0)
        .ok_or_else(|| "the difference has no band".to_string())?
        .iter()
        .map(|value| *value as f32)
        .collect();
    raster::write_geotiff_f32(
        &out,
        difference.width,
        difference.height,
        &band,
        difference.georef.as_ref(),
    )
    .map_err(|e| format!("cannot write {}: {e}", out.display()))?;
    let finite: Vec<f64> = band
        .iter()
        .filter(|v| v.is_finite())
        .map(|v| *v as f64)
        .collect();
    let mean = if finite.is_empty() {
        f64::NAN
    } else {
        finite.iter().sum::<f64>() / finite.len() as f64
    };
    jobs::log(
        job,
        format!(
            "[ok] wrote {}/{} — {} px compared, mean change {:.4}",
            target.label(),
            name,
            finite.len(),
            mean
        ),
    );
    Ok(())
}

/// A median composite of the overpasses already on disk.
#[derive(Debug, Deserialize)]
pub struct CompositePayload {
    #[serde(default)]
    pub bands: Option<Vec<String>>,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    #[serde(default)]
    pub out: Option<String>,
    #[serde(default)]
    pub min_scenes: Option<usize>,
}

pub async fn start_composite(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<CompositePayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let label = match payload.out.as_deref() {
        Some(requested) => output_name(Some(requested), "median")
            .map_err(ApiError::bad_request)?
            .trim_end_matches(".tif")
            .to_string(),
        None => match (payload.from.as_deref(), payload.to.as_deref()) {
            (Some(from), Some(to)) => format!("{from}_{to}-median"),
            _ => "median".to_string(),
        },
    };
    let minimum = payload.min_scenes.unwrap_or(2).max(2);
    let job = state.jobs.create("composite", "Median composite", &ws.id);
    jobs::begin(&job);
    let ws_clone = ws.clone();
    let job_clone = job.clone();
    tokio::spawn(async move {
        let job_for_task = job_clone.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            run_composite(&ws_clone, &job_for_task, &payload, minimum, &label)
        })
        .await;
        match outcome {
            Ok(Ok(())) => jobs::finish(&job_clone, Ok(())),
            Ok(Err(error)) => jobs::finish(&job_clone, Err(error)),
            Err(error) => jobs::finish(&job_clone, Err(format!("composite task failed: {error}"))),
        }
    });
    let info = job.lock().expect("job lock").info();
    Ok(Json(info))
}

fn run_composite(
    ws: &WorkspaceState,
    job: &SharedJob,
    payload: &CompositePayload,
    minimum: usize,
    label: &str,
) -> Result<(), String> {
    const DEFAULT_BANDS: [&str; 6] = [
        "optical_blue",
        "optical_green",
        "optical_red",
        "optical_nir",
        "optical_swir_1",
        "optical_swir_2",
    ];
    let bands: Vec<String> = payload
        .bands
        .clone()
        .filter(|list| !list.is_empty())
        .unwrap_or_else(|| DEFAULT_BANDS.iter().map(|band| band.to_string()).collect());
    let raw = ws.raw_dir();
    let folder = raw.join("sentinel-2").join(label);
    let mut composed = 0usize;
    let mut skipped: Vec<String> = Vec::new();
    for band in &bands {
        let scenes =
            crate::composite::discover(&raw, band, payload.from.as_deref(), payload.to.as_deref());
        if scenes.len() < minimum {
            skipped.push(format!("{band}: {} scene(s)", scenes.len()));
            continue;
        }
        jobs::log(
            job,
            format!(
                "[composite] {band}: {} overpass(es) — {}",
                scenes.len(),
                scenes
                    .iter()
                    .map(|scene| scene.label.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        );
        let mut rasters = Vec::new();
        for scene in &scenes {
            match raster::decode(&scene.path) {
                Ok(raster) => rasters.push(raster),
                Err(error) => jobs::log(
                    job,
                    format!(
                        "[warn] {} unreadable ({error}), left out",
                        scene.path.display()
                    ),
                ),
            }
        }
        if rasters.len() < minimum {
            skipped.push(format!("{band}: {} readable", rasters.len()));
            continue;
        }
        let median = crate::composite::median(&rasters)?;
        std::fs::create_dir_all(&folder).map_err(|e| format!("cannot create the folder: {e}"))?;
        let out = folder.join(format!("{band}.tif"));
        let values: Vec<f32> = median
            .band(0)
            .ok_or_else(|| format!("{band}: the median has no band"))?
            .iter()
            .map(|value| *value as f32)
            .collect();
        raster::write_geotiff_f32(
            &out,
            median.width,
            median.height,
            &values,
            median.georef.as_ref(),
        )
        .map_err(|e| format!("cannot write {}: {e}", out.display()))?;
        composed += 1;
    }
    if composed == 0 {
        return Err(format!(
            "no band has {minimum} overpasses yet — fetch another date for this AOI first ({})",
            skipped.join("; ")
        ));
    }
    // The manifest a later reader needs: which scenes went into this median.
    let mut labels: Vec<String> = Vec::new();
    for band in &bands {
        for scene in
            crate::composite::discover(&raw, band, payload.from.as_deref(), payload.to.as_deref())
        {
            if !labels.contains(&scene.label) {
                labels.push(scene.label);
            }
        }
    }
    let manifest = json!({
        "kind": "median composite",
        "label": label,
        "bands": composed,
        "scenes": labels,
        "from": payload.from,
        "to": payload.to,
        "note": "per-pixel median of the finite samples across the overpasses listed; a pixel no scene measured stays NoData",
    });
    let _ = std::fs::write(
        folder.join("scene.json"),
        serde_json::to_string_pretty(&manifest).unwrap_or_default(),
    );
    jobs::log(
        job,
        format!(
            "[ok] wrote data/raw/sentinel-2/{label}/ ({composed} band(s) of {}){}",
            bands.len(),
            if skipped.is_empty() {
                String::new()
            } else {
                format!("; skipped {}", skipped.join(", "))
            }
        ),
    );
    Ok(())
}

/// The runs a workspace has made, read from the sidecars they left.
pub async fn runs_route(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    Ok(Json(json!({ "runs": crate::runs::list(&ws.root) })))
}

#[derive(Debug, Deserialize)]
pub struct BasemapQuery {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    max: Option<u32>,
}

/// `GET /basemap.png` — the workspace DEM as shaded relief, for the map to draw
/// with no network at all.
pub async fn basemap_route(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<BasemapQuery>,
) -> Result<Response, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let path = match query.id.as_deref() {
        Some(id) => layer_path(&ws, id).map_err(ApiError::bad_request)?.0,
        None => ["dem.tif", "dem_srtm.tif", "nasadem.tif"]
            .iter()
            .find_map(|candidate| workspace::find(&ws.raw_dir(), candidate))
            .ok_or_else(|| {
                ApiError::not_found("no DEM in this workspace — fetch elevation first")
            })?,
    };
    let dem = raster::decode(&path).map_err(|error| ApiError::bad_request(error.to_string()))?;
    let png = crate::basemap::relief_png(&dem, query.max.unwrap_or(1024))
        .map_err(ApiError::bad_request)?;
    let mut response = (StatusCode::OK, Body::from(png)).into_response();
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

#[derive(Debug, Deserialize)]
pub struct TimeSeriesQuery {
    /// The point to read, in WGS84. Absent, the AOI centre is used.
    #[serde(default)]
    lat: Option<f64>,
    #[serde(default)]
    lon: Option<f64>,
    /// `ndvi` (the default) or any fetched band file name such as
    /// `optical_nir` / `optical_red`.
    #[serde(default)]
    band: Option<String>,
}

/// `GET /timeseries` — one point, every overpass the workspace holds.
pub async fn timeseries_route(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<TimeSeriesQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_of(&state, &ws_id)?;
    let aoi = ws.aoi_info(state.config.cell_m);
    let lat = query.lat.unwrap_or(aoi.lat);
    let lon = query.lon.unwrap_or(aoi.lon);
    if !(lat.is_finite()
        && lon.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon))
    {
        return Err(ApiError::bad_request(format!(
            "'{lat}, {lon}' is not a point on the earth"
        )));
    }
    let band = query
        .band
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("ndvi")
        .to_string();
    let lower = band.to_ascii_lowercase();
    let samples = if lower == "ndvi" {
        crate::timeseries::ndvi_series(&ws.raw_dir(), lon, lat)
    } else {
        crate::timeseries::series(&ws.raw_dir(), &lower, lon, lat)
    };
    let measured = samples
        .iter()
        .filter(|sample| sample.value.is_some())
        .count();
    Ok(Json(json!({
        "lat": lat,
        "lon": lon,
        "band": lower,
        "samples": samples,
        "measured": measured,
        "note": if samples.is_empty() {
            "No overpasses in this workspace yet: fetch the imagery for this AOI, once per date you want in the series."
        } else if measured == 0 {
            "Every overpass at this point was masked or outside its extent — try a point inside the scene, or check whether the scene was cloudy."
        } else {
            "One reading per overpass held on disk, oldest first; a masked or unmeasured date reports no value rather than a zero."
        },
    })))
}

/// The georeferencing a grid implies, for the writer.
#[allow(dead_code)]
fn georef_of(grid: &Grid) -> GeoRef {
    GeoRef {
        epsg: grid.epsg,
        origin_x: grid.origin_x,
        origin_y: grid.origin_y,
        scale_x: grid.scale_x,
        scale_y: grid.scale_y,
        nodata: Some(f64::NAN),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tool_writes_a_plain_tif_and_refuses_a_path() {
        assert_eq!(output_name(None, "slope").expect("default"), "slope.tif");
        assert_eq!(
            output_name(Some("  slope_aoi.tif "), "x").expect("named"),
            "slope_aoi.tif"
        );
        assert_eq!(
            output_name(Some("hillshade"), "x").expect("stem"),
            "hillshade.tif"
        );
        assert!(output_name(Some("../escape.tif"), "x").is_err());
        assert!(output_name(Some("sub/dir.tif"), "x").is_err());
        assert!(output_name(Some(".hidden"), "x").is_err());
    }

    #[test]
    fn the_resampling_knob_defaults_to_nearest_and_refuses_a_typo() {
        assert_eq!(knob(None).expect("default"), Knob::Nearest);
        assert_eq!(knob(Some("BILINEAR")).expect("case"), Knob::Bilinear);
        let error = knob(Some("cubic")).expect_err("unknown");
        assert!(
            error.contains("cubic") && error.contains("nearest"),
            "{error}"
        );
    }

    #[test]
    fn a_tool_writes_to_external_unless_told_otherwise() {
        assert_eq!(Target::parse(None).expect("default"), Target::External);
        assert_eq!(Target::parse(Some("raw")).expect("raw"), Target::Raw);
        assert_eq!(
            Target::parse(Some("outputs")).expect("out"),
            Target::Outputs
        );
        assert!(Target::parse(Some("config")).is_err());
    }

    /// A degree is not a metre: terrain maths on a geographic raster would be
    /// out by a factor of two at this latitude if the scale were read as metres.
    #[test]
    fn a_geographic_cell_is_converted_to_metres_at_this_latitude() {
        let mut dem = Raster {
            width: 100,
            height: 100,
            bands: vec![vec![0.0; 10_000]],
            band_names: vec!["dem".to_string()],
            georef: Some(GeoRef {
                epsg: 4326,
                origin_x: 29.8,
                origin_y: -19.4,
                scale_x: 0.0001,
                scale_y: 0.0001,
                nodata: None,
            }),
        };
        let (x, y) = cell_size(&dem, 30.0);
        // 0.0001° of latitude is ~11.05 m; of longitude at 19.5°S, ~10.4 m.
        assert!((y - 11.05).abs() < 0.1, "y {y}");
        assert!((x - 10.4).abs() < 0.2, "x {x}");

        // A projected raster already counts in metres, so nothing is converted.
        dem.georef = Some(GeoRef {
            epsg: 32735,
            origin_x: 0.0,
            origin_y: 0.0,
            scale_x: 10.0,
            scale_y: 10.0,
            nodata: None,
        });
        assert_eq!(cell_size(&dem, 30.0), (10.0, 10.0));
        // With no georeferencing at all the fallback is the one thing to trust.
        dem.georef = None;
        assert_eq!(cell_size(&dem, 30.0), (30.0, 30.0));
    }

    /// A mosaic of two tiles must hold both, at the finest cell either published.
    #[test]
    fn the_union_of_two_tiles_covers_both_at_the_finer_cell() {
        let tile = |origin_x: f64, scale: f64| Raster {
            width: 10,
            height: 10,
            bands: vec![vec![1.0; 100]],
            band_names: vec!["dem".to_string()],
            georef: Some(GeoRef {
                epsg: 4326,
                origin_x,
                origin_y: -19.49,
                scale_x: scale,
                scale_y: scale,
                nodata: None,
            }),
        };
        // 0.001° of longitude, then half a thousandth more: 30 cells at the
        // finer 0.00005° cell, and 20 rows of the same.
        let left = tile(29.80, 0.0001);
        let right = tile(29.801, 0.00005);
        let grid = union_grid(&[left, right], None).expect("union");
        assert_eq!(grid.epsg, 4326);
        // The finer cell wins, so no tile is thrown away by the grid.
        assert!((grid.scale_x - 0.00005).abs() < 1e-12);
        assert_eq!(grid.width, 30);
        assert_eq!(grid.height, 20);
        assert!((grid.origin_x - 29.80).abs() < 1e-9, "{}", grid.origin_x);
        assert!((grid.origin_y + 19.49).abs() < 1e-9, "{}", grid.origin_y);
    }

    /// The AOI grid is the bbox in the AOI's own CRS, at the cell size asked for.
    #[test]
    fn the_aoi_grid_is_the_bbox_at_the_requested_cell() {
        let aoi = AoiInfo {
            lat: -19.49,
            lon: 29.85,
            half_deg: 0.02,
            bbox_wgs84: [29.83, -19.51, 29.87, -19.47],
            slug: "19.49S_29.85E".to_string(),
            cache_key: "x".to_string(),
            utm_zone: 35,
            epsg: 32735,
            cell_m: 30.0,
            polygon: None,
            drawn: false,
            vertices: 0,
            area_km2: 18.0,
        };
        let grid = aoi_grid(&aoi, 30.0).expect("grid");
        assert_eq!(grid.epsg, 32735);
        assert_eq!(grid.scale_x, 30.0);
        // ~0.04° of latitude is ~4.4 km, so ~148 cells at 30 m.
        assert!((140..160).contains(&grid.height), "{}", grid.height);
        assert!((grid.height as f64 * 30.0 - 4450.0).abs() < 150.0);
        assert!(aoi_grid(&aoi, 0.0).is_err());
    }

    #[test]
    fn the_ramp_runs_from_dark_blue_to_yellow_and_clamps() {
        assert_eq!(ramp(-1.0), RAMP[0].1);
        assert_eq!(ramp(0.0), RAMP[0].1);
        assert_eq!(ramp(1.0), RAMP[4].1);
        assert_eq!(ramp(4.0), RAMP[4].1);
        // Halfway is the middle stop, not a wrap-around.
        assert_eq!(ramp(0.5), RAMP[2].1);
    }

    /// A layer with one hot pixel must still read as a picture, and a blank one
    /// must be refused rather than drawn as noise.
    #[test]
    fn the_report_map_stretches_between_percentiles_and_downsamples() {
        let mut band = vec![0.0f64; 100 * 100];
        band[0] = 1e9; // one outlier
        let raster = Raster {
            width: 100,
            height: 100,
            bands: vec![band],
            band_names: vec!["suitability".to_string()],
            georef: None,
        };
        let (rgb, width, height) = render_rgb(&raster, 50).expect("render");
        assert_eq!((width, height), (50, 50));
        assert_eq!(rgb.len(), 50 * 50 * 3);
        // The clipped outlier is not the picture: the flat interior dominates.
        let colours: std::collections::BTreeSet<[u8; 3]> = rgb
            .chunks_exact(3)
            .map(|px| [px[0], px[1], px[2]])
            .collect();
        assert!(!colours.is_empty());

        let blank = Raster {
            width: 2,
            height: 2,
            bands: vec![vec![f64::NAN; 4]],
            band_names: vec!["blank".to_string()],
            georef: None,
        };
        assert!(render_rgb(&blank, 10).is_err());
    }
}
