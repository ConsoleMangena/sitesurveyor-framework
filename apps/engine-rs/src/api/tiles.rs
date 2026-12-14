//! Map tiles and point identification: the raster pipeline's display half.
//!
//! Slippy-map tiles are rendered from the decoded raster and its own
//! georeferencing: tile (z, x, y) in EPSG:3857 → lon/lat → the raster's CRS
//! → fractional pixel → nearest sample. Stretch is the caller's `vmin`/`vmax`
//! or the `clip` percentiles ("2,98" is the client's default), colour is a
//! named stop-table approximation of the matplotlib map of the same name.
//! Rasters without georeferencing tags cannot be placed, and say so (400)
//! instead of drawing at the AOI — the fallback the layer index reports is
//! for display text, not for pixels.

use std::sync::Arc;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{json, Value};

use super::ApiError;
use crate::geo_conv;
use crate::png;
use crate::raster::{GeoRef, Raster};
use crate::state::{AppState, WorkspaceId, WorkspaceState};
use crate::workspace;

pub const TILE_SIZE: u32 = 256;

#[derive(Debug, Deserialize)]
pub struct TileQuery {
    #[serde(default)]
    pub cmap: Option<String>,
    #[serde(default)]
    pub clip: Option<String>,
    #[serde(default)]
    pub band: Option<String>,
    #[serde(default)]
    pub bands: Option<String>,
    #[serde(default)]
    pub vmin: Option<f64>,
    #[serde(default)]
    pub vmax: Option<f64>,
}

fn workspace_of(state: &Arc<AppState>, id: &WorkspaceId) -> Result<Arc<WorkspaceState>, ApiError> {
    state
        .workspace(&id.0)
        .map_err(|e| ApiError::internal(e.to_string()))
}

fn load_raster(
    state: &Arc<AppState>,
    ws: &WorkspaceState,
    layer_id: &str,
) -> Result<(Raster, GeoRef), ApiError> {
    // `layer_id` is already percent-decoded by axum's Path extractor.
    let id = layer_id;
    let path = workspace::resolve(&ws.root, id).map_err(ApiError::bad_request)?;
    let raster = state.cached_raster(&path).map_err(ApiError::bad_request)?;
    let georef = raster.georef.clone().ok_or_else(|| {
        ApiError::bad_request(format!(
            "'{id}' has no GeoTIFF georeferencing (pixel scale / tiepoint / CRS), so it cannot be placed on the map"
        ))
    })?;
    // Clone out of the cache so rendering holds no lock.
    Ok(((*raster).clone(), georef))
}

/// Slippy tile bounds in EPSG:3857 (metres).
fn tile_bounds_3857(z: u32, x: u32, y: u32) -> (f64, f64, f64, f64) {
    let n = 2f64.powi(z as i32);
    let size = 2.0 * std::f64::consts::PI * 6_378_137.0 / n;
    let min_x = -std::f64::consts::PI * 6_378_137.0 + x as f64 * size;
    let max_y = std::f64::consts::PI * 6_378_137.0 - y as f64 * size;
    (min_x, max_y - size, min_x + size, max_y)
}

fn percentile(sorted: &[f64], pct: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let index = ((pct / 100.0) * sorted.len() as f64) as usize;
    sorted[index.min(sorted.len() - 1)]
}

/// Stretch bounds for a band: explicit vmin/vmax, else the clip percentiles.
fn stretch_bounds(raster: &Raster, band: usize, query: &TileQuery) -> (f64, f64) {
    if let (Some(vmin), Some(vmax)) = (query.vmin, query.vmax) {
        if vmax > vmin {
            return (vmin, vmax);
        }
    }
    let values = raster.band(band).unwrap_or(&[]);
    let step = (values.len() / 200_000).max(1);
    let mut sampled: Vec<f64> = values
        .iter()
        .step_by(step)
        .copied()
        .filter(|v| !raster.is_nodata(*v))
        .collect();
    if sampled.is_empty() {
        return (0.0, 1.0);
    }
    sampled.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let (lo_pct, hi_pct) = parse_clip(query.clip.as_deref());
    let lo = percentile(&sampled, lo_pct);
    let hi = percentile(&sampled, hi_pct);
    if hi > lo {
        (lo, hi)
    } else {
        (sampled[0], sampled[sampled.len() - 1].max(sampled[0] + 1.0))
    }
}

fn parse_clip(clip: Option<&str>) -> (f64, f64) {
    if let Some(raw) = clip {
        let mut parts = raw.split(',').filter_map(|p| p.trim().parse::<f64>().ok());
        if let (Some(lo), Some(hi)) = (parts.next(), parts.next()) {
            if (0.0..100.0).contains(&lo) && (0.0..100.0).contains(&hi) && hi > lo {
                return (lo, hi);
            }
        }
    }
    (2.0, 98.0)
}

// Colormap stop tables: [position, (r,g,b)] approximations of the named
// matplotlib maps, enough for a screen rendering to read as that map.
type Stops = &'static [(f64, (u8, u8, u8))];
const VIRIDIS: Stops = &[
    (0.0, (68, 1, 84)),
    (0.25, (59, 82, 139)),
    (0.5, (33, 145, 140)),
    (0.75, (93, 200, 99)),
    (1.0, (253, 231, 37)),
];
const MAGMA: Stops = &[
    (0.0, (0, 0, 4)),
    (0.25, (87, 16, 110)),
    (0.5, (188, 55, 84)),
    (0.75, (249, 142, 9)),
    (1.0, (252, 255, 164)),
];
const PLASMA: Stops = &[
    (0.0, (13, 8, 135)),
    (0.25, (126, 3, 168)),
    (0.5, (204, 71, 120)),
    (0.75, (248, 149, 64)),
    (1.0, (240, 249, 33)),
];
const INFERNO: Stops = &[
    (0.0, (0, 0, 4)),
    (0.25, (87, 16, 110)),
    (0.5, (170, 10, 74)),
    (0.75, (249, 142, 9)),
    (1.0, (252, 255, 164)),
];
const TERRAIN: Stops = &[
    (0.0, (0, 0, 127)),
    (0.25, (0, 128, 255)),
    (0.5, (0, 200, 120)),
    (0.7, (200, 180, 110)),
    (0.85, (140, 100, 60)),
    (1.0, (255, 255, 255)),
];
const TURBO: Stops = &[
    (0.0, (48, 18, 59)),
    (0.3, (70, 98, 215)),
    (0.5, (27, 208, 165)),
    (0.7, (138, 221, 58)),
    (1.0, (122, 4, 3)),
];
const RDYLGN: Stops = &[
    (0.0, (165, 0, 38)),
    (0.25, (244, 109, 67)),
    (0.5, (255, 255, 191)),
    (0.75, (102, 189, 99)),
    (1.0, (0, 104, 55)),
];
const RDBU: Stops = &[
    (0.0, (103, 0, 31)),
    (0.25, (244, 165, 130)),
    (0.5, (247, 247, 247)),
    (0.75, (146, 197, 222)),
    (1.0, (5, 48, 97)),
];
const GRAY: Stops = &[(0.0, (0, 0, 0)), (1.0, (255, 255, 255))];
const YLORBR: Stops = &[
    (0.0, (255, 255, 229)),
    (0.5, (254, 196, 79)),
    (1.0, (127, 39, 4)),
];
const ORRD: Stops = &[
    (0.0, (255, 247, 236)),
    (0.5, (253, 187, 132)),
    (1.0, (127, 39, 4)),
];
const BLUES: Stops = &[
    (0.0, (247, 251, 255)),
    (0.5, (107, 174, 214)),
    (1.0, (8, 48, 107)),
];

fn colormap(name: &str) -> Stops {
    match name.to_ascii_lowercase().as_str() {
        "magma" => MAGMA,
        "plasma" => PLASMA,
        "inferno" => INFERNO,
        "terrain" => TERRAIN,
        "turbo" => TURBO,
        "rdylgn" => RDYLGN,
        "rdbu" => RDBU,
        "gray" | "grey" => GRAY,
        "ylorbr" => YLORBR,
        "orrd" => ORRD,
        "blues" => BLUES,
        _ => VIRIDIS,
    }
}

fn cmap_color(stops: Stops, t: f64) -> (u8, u8, u8) {
    let t = t.clamp(0.0, 1.0);
    for window in stops.windows(2) {
        let (t0, c0) = window[0];
        let (t1, c1) = window[1];
        if t <= t1 || t1 == stops.last().map(|s| s.0).unwrap_or(1.0) {
            let f = if t1 > t0 { (t - t0) / (t1 - t0) } else { 0.0 };
            let mix = |a: u8, b: u8| (a as f64 + (b as f64 - a as f64) * f).round() as u8;
            return (mix(c0.0, c1.0), mix(c0.1, c1.1), mix(c0.2, c1.2));
        }
    }
    stops.last().map(|s| s.1).unwrap_or((0, 0, 0))
}

struct TileGrid {
    /// Fractional pixel (col,row) for each output pixel centre, row-major.
    cols: Vec<f64>,
    rows: Vec<f64>,
}

fn tile_grid(georef: &GeoRef, z: u32, x: u32, y: u32) -> Result<TileGrid, ApiError> {
    let (min_x, min_y, max_x, max_y) = tile_bounds_3857(z, x, y);
    let mut cols = Vec::with_capacity(TILE_SIZE as usize * TILE_SIZE as usize);
    let mut rows = Vec::with_capacity(TILE_SIZE as usize * TILE_SIZE as usize);
    for row in 0..TILE_SIZE as usize {
        let my = max_y - (row as f64 + 0.5) * (max_y - min_y) / TILE_SIZE as f64;
        for col in 0..TILE_SIZE as usize {
            let mx = min_x + (col as f64 + 0.5) * (max_x - min_x) / TILE_SIZE as f64;
            let (lon, lat) = geo_conv::mercator_inverse(mx, my);
            let (model_x, model_y) =
                geo_conv::from_lonlat(georef.epsg, lon, lat).map_err(ApiError::bad_request)?;
            let (col_f, row_f) = georef.to_pixel(model_x, model_y);
            cols.push(col_f);
            rows.push(row_f);
        }
    }
    Ok(TileGrid { cols, rows })
}

fn render_single(
    raster: &Raster,
    grid: &TileGrid,
    band: usize,
    stops: Stops,
    lo: f64,
    hi: f64,
) -> Vec<u8> {
    let mut rgba = vec![0u8; (TILE_SIZE * TILE_SIZE * 4) as usize];
    for index in 0..(TILE_SIZE * TILE_SIZE) as usize {
        let col = grid.cols[index].round() as i64;
        let row = grid.rows[index].round() as i64;
        let Some(value) = raster.sample(band, col, row) else {
            continue;
        };
        let t = if hi > lo {
            (value - lo) / (hi - lo)
        } else {
            0.0
        };
        let (r, g, b) = cmap_color(stops, t);
        let off = index * 4;
        rgba[off] = r;
        rgba[off + 1] = g;
        rgba[off + 2] = b;
        rgba[off + 3] = 255;
    }
    rgba
}

fn render_rgb(
    raster: &Raster,
    grid: &TileGrid,
    band_indices: [usize; 3],
    bounds: [(f64, f64); 3],
) -> Vec<u8> {
    let mut rgba = vec![0u8; (TILE_SIZE * TILE_SIZE * 4) as usize];
    for index in 0..(TILE_SIZE * TILE_SIZE) as usize {
        let col = grid.cols[index].round() as i64;
        let row = grid.rows[index].round() as i64;
        let mut values = [0f64; 3];
        let mut ok = true;
        for (slot, &band) in band_indices.iter().enumerate() {
            match raster.sample(band, col, row) {
                Some(v) => values[slot] = v,
                None => {
                    ok = false;
                    break;
                }
            }
        }
        if !ok {
            continue;
        }
        let off = index * 4;
        for (slot, &(lo, hi)) in bounds.iter().enumerate() {
            let t = if hi > lo {
                (values[slot] - lo) / (hi - lo)
            } else {
                0.0
            };
            rgba[off + slot] = (t.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
        rgba[off + 3] = 255;
    }
    rgba
}

fn png_response(rgba: Vec<u8>) -> Response {
    let bytes = png::encode_rgba(TILE_SIZE, TILE_SIZE, &rgba);
    let mut response = (StatusCode::OK, bytes).into_response();
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=300"),
    );
    response
}

fn parse_tile_y(raw: &str) -> Result<u32, ApiError> {
    let stripped = raw.strip_suffix(".png").unwrap_or(raw);
    stripped
        .parse::<u32>()
        .map_err(|_| ApiError::bad_request(format!("tile coordinate '{raw}' is not a number")))
}

/// `GET /tiles/:layer/:z/:x/:y.png` — one band, colormapped.
pub async fn tile(
    State(state): State<Arc<AppState>>,
    ws_id: axum::extract::Extension<WorkspaceId>,
    AxumPath((layer, z, x, y)): AxumPath<(String, u32, u32, String)>,
    Query(query): Query<TileQuery>,
) -> Result<Response, ApiError> {
    let ws = workspace_of(&state, &ws_id)?;
    let (raster, georef) = load_raster(&state, &ws, &layer)?;
    let y = parse_tile_y(&y)?;
    let band = match query.band.as_deref() {
        Some(name) => raster.band_index(name).ok_or_else(|| {
            ApiError::bad_request(format!(
                "layer has no band '{name}'; bands are {}",
                raster.band_names.join(", ")
            ))
        })?,
        None => 0,
    };
    let grid = tile_grid(&georef, z, x, y)?;
    let (lo, hi) = stretch_bounds(&raster, band, &query);
    let stops = colormap(query.cmap.as_deref().unwrap_or("viridis"));
    Ok(png_response(render_single(
        &raster, &grid, band, stops, lo, hi,
    )))
}

/// `GET /tiles-rgb/:layer/:z/:x/:y.png?bands=red,green,blue` — true colour.
pub async fn tile_rgb(
    State(state): State<Arc<AppState>>,
    ws_id: axum::extract::Extension<WorkspaceId>,
    AxumPath((layer, z, x, y)): AxumPath<(String, u32, u32, String)>,
    Query(query): Query<TileQuery>,
) -> Result<Response, ApiError> {
    let ws = workspace_of(&state, &ws_id)?;
    let (raster, georef) = load_raster(&state, &ws, &layer)?;
    let y = parse_tile_y(&y)?;
    let names = query
        .bands
        .clone()
        .unwrap_or_else(|| "red,green,blue".to_string());
    let mut indices = [0usize; 3];
    for (slot, name) in names.split(',').take(3).enumerate() {
        indices[slot] = raster.band_index(name.trim()).ok_or_else(|| {
            ApiError::bad_request(format!(
                "layer has no band '{name}'; bands are {}",
                raster.band_names.join(", ")
            ))
        })?;
    }
    let grid = tile_grid(&georef, z, x, y)?;
    let bounds = [
        stretch_bounds(&raster, indices[0], &query),
        stretch_bounds(&raster, indices[1], &query),
        stretch_bounds(&raster, indices[2], &query),
    ];
    Ok(png_response(render_rgb(&raster, &grid, indices, bounds)))
}

#[derive(Debug, Deserialize)]
pub struct IdentifyQuery {
    #[serde(default)]
    pub layers: String,
    pub lat: f64,
    pub lon: f64,
}

/// `GET /identify?layers=a,b&lat=&lon=` — the value under the cursor.
pub async fn identify(
    State(state): State<Arc<AppState>>,
    ws_id: axum::extract::Extension<WorkspaceId>,
    Query(query): Query<IdentifyQuery>,
) -> Result<axum::Json<Vec<Value>>, ApiError> {
    let ws = workspace_of(&state, &ws_id)?;
    let mut results = Vec::new();
    for layer_id in query
        .layers
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        // A layer that cannot be sampled (ungeoreferenced, outside) is
        // simply not under the cursor; naming it with a null would invent
        // a reading the file does not support.
        let Ok((raster, georef)) = load_raster(&state, &ws, layer_id) else {
            continue;
        };
        let Ok((model_x, model_y)) = geo_conv::from_lonlat(georef.epsg, query.lon, query.lat)
        else {
            continue;
        };
        let (col_f, row_f) = georef.to_pixel(model_x, model_y);
        let Some(value) = raster.sample(0, col_f.round() as i64, row_f.round() as i64) else {
            continue;
        };
        results.push(json!({
            "id": layer_id,
            "name": raster.band_names.first().cloned().unwrap_or_else(|| layer_id.to_string()),
            "value": value,
        }));
    }
    Ok(axum::Json(results))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_coordinates_cover_the_world_in_order() {
        let (min_x, min_y, max_x, max_y) = tile_bounds_3857(0, 0, 0);
        assert!(max_x > min_x && max_y > min_y);
        let (_, _, _, top) = tile_bounds_3857(1, 0, 0);
        let (_, _, _, bottom) = tile_bounds_3857(1, 0, 1);
        assert!(top > bottom);
    }

    #[test]
    fn a_y_coordinate_may_carry_the_png_suffix_leaflet_adds() {
        assert_eq!(parse_tile_y("12.png").expect("y"), 12);
        assert_eq!(parse_tile_y("12").expect("y"), 12);
        assert!(parse_tile_y("x.png").is_err());
    }

    #[test]
    fn clip_percentiles_parse_and_default() {
        assert_eq!(parse_clip(Some("2,98")), (2.0, 98.0));
        assert_eq!(parse_clip(Some("5,95")), (5.0, 95.0));
        assert_eq!(parse_clip(None), (2.0, 98.0));
        assert_eq!(parse_clip(Some("nonsense")), (2.0, 98.0));
    }

    #[test]
    fn colormaps_clamp_at_their_ends() {
        assert_eq!(cmap_color(VIRIDIS, -1.0), VIRIDIS[0].1);
        assert_eq!(cmap_color(VIRIDIS, 2.0), VIRIDIS.last().expect("last").1);
        assert_eq!(colormap("nope"), VIRIDIS);
    }
}
