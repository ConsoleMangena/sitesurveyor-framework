//! Geodetic overlays: satellite measurements, soft-fail by design.
//!
//! A geodetic reading cross-checks the imagery; it must never fail a survey
//! or a sidebar check. Every source therefore answers with a reading —
//! labelled not-judged — when its credential, network or grid is missing,
//! which is the contract `geodeticReadings.ts` was written against.
//!
//! Sources ported here: ICESat-2 ATL06 via SlideRule (needs the workspace's
//! `sliderule_api_key`), SWOT and GRACE-FO coverage via anonymous CMR
//! granule counts, GOCO06s from a provisioned
//! `data/external/geodetic_goco06s_freeair.tif` grid when present, and
//! Copernicus DEM centre elevation from the workspace DEM when fetched.

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::api::ApiError;
use crate::fetch::de_africa_token;
use crate::state::{self, AppState, WorkspaceId, WorkspaceState};

pub struct OverlaySource {
    pub id: &'static str,
    pub label: &'static str,
    pub provider: &'static str,
    pub resolution: &'static str,
    pub revisit: &'static str,
    pub cross_checks: &'static str,
}

pub const OVERLAYS: &[OverlaySource] = &[
    OverlaySource {
        id: "swot",
        label: "SWOT surface water height & extent",
        provider: "NASA · CNES · UKSA · CSA",
        resolution: "~50 m at nadir, rivers >= 100 m wide",
        revisit: "21 days",
        cross_checks: "water",
    },
    OverlaySource {
        id: "grace-fo",
        label: "GRACE-FO groundwater storage anomaly",
        provider: "NASA · GFZ",
        resolution: "~300 km (regional context only)",
        revisit: "monthly",
        cross_checks: "water",
    },
    OverlaySource {
        id: "goco06s",
        label: "GOCO06s satellite free-air gravity (regional trend)",
        provider: "ESA · GFZ · TU Graz",
        resolution: "~60 km half-wavelength — regional trend only",
        revisit: "static (multi-year mean field)",
        cross_checks: "minerals",
    },
    OverlaySource {
        id: "icesat2",
        label: "ICESat-2 laser altimetry",
        provider: "NASA",
        resolution: "~3 m along track, photon cloud",
        revisit: "91 days",
        cross_checks: "terrain & canopy",
    },
    OverlaySource {
        id: "cop-dem-12",
        label: "Copernicus DEM (COG mirror cross-check)",
        provider: "ESA · Airbus",
        resolution: "30 m COG on the public AWS open-data mirror",
        revisit: "static",
        cross_checks: "all categories",
    },
];

fn source_json(source: &OverlaySource) -> Value {
    json!({
        "id": source.id,
        "label": source.label,
        "provider": source.provider,
        "resolution": source.resolution,
        "revisit": source.revisit,
        "cross_checks": source.cross_checks,
    })
}

fn reading(
    source: &str,
    metric: &str,
    value: Option<f64>,
    unit: &str,
    datum: &str,
    note: &str,
) -> Value {
    json!({
        "source": source,
        "metric": metric,
        "value": value,
        "unit": unit,
        "datum": datum,
        "consistent_with_imagery": Value::Null,
        "note": note,
    })
}

fn saved_secret(ws: &WorkspaceState, key: &str) -> Option<String> {
    let saved = state::read_json(&ws.secrets_path()).unwrap_or(Value::Null);
    if let Some(v) = saved
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(v.to_string());
    }
    for env_key in [
        key.to_uppercase(),
        format!("SITESURVEYOR_{}", key.to_uppercase()),
    ] {
        if let Ok(value) = std::env::var(&env_key) {
            if !value.trim().is_empty() {
                return Some(value);
            }
        }
    }
    None
}

fn sliderule_key(ws: &WorkspaceState) -> Option<String> {
    saved_secret(ws, "sliderule_api_key").or_else(|| saved_secret(ws, "sliderule"))
}

async fn icesat2_readings(
    client: &reqwest::Client,
    ws: &WorkspaceState,
    bbox: [f64; 4],
) -> Vec<Value> {
    let metric = "ATL06 land height in AOI";
    let datum = "WGS84 ellipsoid heights (SlideRule h_li); geoid not removed";
    let Some(key) = sliderule_key(ws) else {
        return vec![reading(
            "icesat2",
            metric,
            None,
            "m",
            datum,
            "SlideRule API key not configured — add sliderule_api_key in Settings → Secrets (free from slideruleearth.io)",
        )];
    };
    let base = std::env::var("SITESURVEYOR_SLIDERULE_URL")
        .unwrap_or_else(|_| "https://slideruleearth.io".to_string());
    let url = format!("{}/source/atl06p", base.trim_end_matches('/'));
    let [west, south, east, north] = bbox;
    let payload = json!({
        "asset": "icesat2",
        "parms": {
            "poly": [
                {"lat": south, "lon": west},
                {"lat": south, "lon": east},
                {"lat": north, "lon": east},
                {"lat": north, "lon": west},
            ],
            "max": 200,
        }
    });
    let response = client
        .post(&url)
        .header("Authorization", format!("Bearer {key}"))
        .json(&payload)
        .send()
        .await;
    let response = match response {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            return vec![reading(
                "icesat2",
                metric,
                None,
                "m",
                datum,
                &format!(
                    "SlideRule answered HTTP {} — check the key in Settings → Secrets",
                    r.status()
                ),
            )]
        }
        Err(e) => {
            return vec![reading(
                "icesat2",
                metric,
                None,
                "m",
                datum,
                &format!("SlideRule unreachable: {e}"),
            )]
        }
    };
    let raw: Value = match response.json().await {
        Ok(v) => v,
        Err(e) => {
            return vec![reading(
                "icesat2",
                metric,
                None,
                "m",
                datum,
                &format!("SlideRule answer did not parse: {e}"),
            )]
        }
    };
    let records = if let Some(list) = raw.as_array() {
        list.clone()
    } else {
        raw.get("data")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let heights: Vec<f64> = records
        .iter()
        .filter_map(|record| {
            record
                .get("h_li")
                .or_else(|| record.get("h"))
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
        })
        .collect();
    if heights.is_empty() {
        return vec![reading(
            "icesat2",
            metric,
            None,
            "m",
            datum,
            "SlideRule returned no ATL06 points inside this AOI",
        )];
    }
    let mut sorted = heights.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = sorted[sorted.len() / 2];
    vec![
        reading(
            "icesat2",
            "ATL06 points in AOI",
            Some(heights.len() as f64),
            "points",
            datum,
            "median height follows; points are along-track, not a grid",
        ),
        reading(
            "icesat2",
            metric,
            Some(median),
            "m",
            datum,
            "median of h_li; compare with the DEM only after removing geoid undulation",
        ),
    ]
}

#[allow(clippy::too_many_arguments)] // one labelled reading, passed whole
async fn cmr_count_reading(
    client: &reqwest::Client,
    source: &str,
    short_name: &str,
    metric: &str,
    unit: &str,
    datum: &str,
    note: &str,
    bbox: [f64; 4],
) -> Value {
    let url = "https://cmr.earthdata.nasa.gov/search/granules.json";
    let bbox_param = format!("{},{},{},{}", bbox[0], bbox[1], bbox[2], bbox[3]);
    let response = client
        .get(url)
        .query(&[
            ("short_name", short_name),
            ("bounding_box", &bbox_param),
            ("page_size", "1"),
        ])
        .send()
        .await;
    match response {
        Ok(r) if r.status().is_success() => match r.json::<Value>().await {
            Ok(payload) => {
                let hits = payload["hits"]["count"].as_u64();
                match hits {
                    Some(count) => reading(source, metric, Some(count as f64), unit, datum, note),
                    None => reading(
                        source,
                        metric,
                        None,
                        unit,
                        datum,
                        "CMR answer carried no hit count",
                    ),
                }
            }
            Err(e) => reading(
                source,
                metric,
                None,
                unit,
                datum,
                &format!("CMR answer did not parse: {e}"),
            ),
        },
        Ok(r) => reading(
            source,
            metric,
            None,
            unit,
            datum,
            &format!("CMR answered HTTP {}", r.status()),
        ),
        Err(e) => reading(
            source,
            metric,
            None,
            unit,
            datum,
            &format!("CMR unreachable: {e}"),
        ),
    }
}

fn goco_reading(ws: &WorkspaceState, lat: f64, lon: f64) -> Value {
    let path = ws.external_dir().join("geodetic_goco06s_freeair.tif");
    let datum = "GOCO06s satellite free-air, WGS84 ellipsoid (no terrain correction)";
    if !path.exists() {
        return reading(
            "goco06s",
            "free-air gravity anomaly at AOI centre",
            None,
            "mGal",
            datum,
            "no provisioned gravity grid in data/external (expected geodetic_goco06s_freeair.tif)",
        );
    }
    match sample_raster_at(&path, lat, lon) {
        Some(value) => reading(
            "goco06s",
            "free-air gravity anomaly at AOI centre",
            Some(value),
            "mGal",
            datum,
            "regional trend only; never judged against site detections",
        ),
        None => reading(
            "goco06s",
            "free-air gravity anomaly at AOI centre",
            None,
            "mGal",
            datum,
            "gravity grid has no value at the AOI centre",
        ),
    }
}

fn cop_dem_reading(ws: &WorkspaceState, lat: f64, lon: f64) -> Value {
    let datum = "EGM2008 orthometric (Copernicus DEM)";
    for candidate in ["dem.tif", "dem_srtm.tif", "nasadem.tif"] {
        let path = ws.raw_dir().join(candidate);
        if path.exists() {
            if let Some(value) = sample_raster_at(&path, lat, lon) {
                return reading(
                    "cop-dem-12",
                    "DEM elevation at AOI centre",
                    Some(value),
                    "m",
                    datum,
                    "from the fetched workspace DEM; an independent check needs the COG mirror tile for this AOI",
                );
            }
        }
    }
    reading(
        "cop-dem-12",
        "DEM elevation at AOI centre",
        None,
        "m",
        datum,
        "no DEM fetched yet — run Fetch missing (or set a DE Africa token) and check again",
    )
}

fn sample_raster_at(path: &std::path::Path, lat: f64, lon: f64) -> Option<f64> {
    let raster = crate::raster::decode(path).ok()?;
    let georef = raster.georef.clone()?;
    let (x, y) = crate::geo_conv::from_lonlat(georef.epsg, lon, lat).ok()?;
    let (col, row) = georef.to_pixel(x, y);
    raster.sample(0, col.round() as i64, row.round() as i64)
}

#[derive(Debug, Deserialize)]
pub struct GeodeticQuery {
    #[serde(default)]
    pub overlays: Option<String>,
}

/// `GET /geodetic?overlays=icesat2,swot` — soft-fail readings for the AOI.
pub async fn geodetic(
    State(state): State<Arc<AppState>>,
    ws_id: axum::extract::Extension<WorkspaceId>,
    Query(query): Query<GeodeticQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = state
        .workspace(&ws_id.0 .0)
        .map_err(|e| ApiError::internal(e.to_string()))?;
    let aoi = ws.aoi.read().expect("aoi lock").clone();
    let bbox = aoi.bbox();
    let wanted: Vec<String> = query
        .overlays
        .clone()
        .unwrap_or_else(|| "icesat2,cop-dem-12".to_string())
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let mut recognized: Vec<Value> = Vec::new();
    let mut unknown: Vec<String> = Vec::new();
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(45))
        .build()
        .unwrap_or_default();
    let _ = de_africa_token(&ws); // read for symmetry with /coverage; CMR needs none
    let mut readings: Vec<Value> = Vec::new();
    for id in &wanted {
        let Some(source) = OVERLAYS.iter().find(|s| s.id == id) else {
            unknown.push(id.clone());
            continue;
        };
        recognized.push(source_json(source));
        match id.as_str() {
            "icesat2" => readings.extend(icesat2_readings(&client, &ws, bbox).await),
            "swot" => {
                readings.push(
                    cmr_count_reading(
                        &client,
                        "swot",
                        "SWOT_L2_HR_RiverSP_2.0",
                        "SWOT RiverSP granules intersecting AOI",
                        "granules",
                        "CMR collection coverage (no elevation values)",
                        "coverage count only; water-surface elevations need an Earthdata token via Harmony",
                        bbox,
                    )
                    .await,
                )
            }
            "grace-fo" => {
                readings.push(
                    cmr_count_reading(
                        &client,
                        "grace-fo",
                        "GRACE-FO_MASCON_CRI_GRID_RL06_V3",
                        "GRACE-FO mascon granules intersecting AOI",
                        "granules",
                        "CMR collection coverage (regional context)",
                        "basin-scale coverage; regional groundwater context only, never judged",
                        bbox,
                    )
                    .await,
                )
            }
            "goco06s" => readings.push(goco_reading(&ws, aoi.lat, aoi.lon)),
            "cop-dem-12" => readings.push(cop_dem_reading(&ws, aoi.lat, aoi.lon)),
            _ => {}
        }
    }
    Ok(Json(json!({
        "aoi": { "lat": aoi.lat, "lon": aoi.lon, "half_deg": aoi.half_deg },
        "overlays": recognized,
        "unknown": unknown,
        "readings": readings,
    })))
}
