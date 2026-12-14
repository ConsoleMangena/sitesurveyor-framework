//! Coverage fetching: DE Africa WCS first, public STAC second.
//!
//! The Python pipeline warped every download onto one analysis grid with
//! GDAL; this engine stores each coverage as it arrives, with its own
//! georeferencing, and the tile renderer places it from its tags. That is
//! the trade that removes GDAL from the installer: fetched layers are
//! viewable and identifiable immediately, and derived products (indices,
//! composites) remain the overlay/script layer's work over named inputs.
//!
//! Provenance is kept the old way: a `<name>.src` sidecar holding
//! "<coverage> <stamp>", so a cached file is only reused for the request
//! that produced it.

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::jobs::{self, SharedJob};
use crate::state::{self, AppState, WorkspaceState};

const DEFAULT_WCS_URL: &str = "https://ows.digitalearth.africa/wcs";
const DEFAULT_STAC_URL: &str = "https://earth-search.aws.element84.com/v1/search";
/// The five analysis bands, asked for by name so a product swap cannot
/// renumber wavelengths under the maths.
const OPTICAL_BANDS: [&str; 6] = ["blue", "green", "red", "nir", "swir_1", "swir_2"];
const STAC_BAND_KEYS: [(&str, &str); 6] = [
    ("blue", "blue"),
    ("green", "green"),
    ("red", "red"),
    ("nir", "nir"),
    ("swir_1", "swir1"),
    ("swir_2", "swir2"),
];

#[derive(Debug, Deserialize, Clone)]
pub struct FetchPayload {
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub force: Option<bool>,
    #[serde(default)]
    pub sources: Option<Map<String, Value>>,
    #[serde(default)]
    pub composite: Option<Value>,
    #[serde(default)]
    pub layers: Option<Vec<String>>,
    #[serde(default)]
    pub years: Option<Vec<i64>>,
}

struct LayerSpec {
    name: String,
    coverage: String,
    stamp: Option<String>,
    bands: Option<Vec<String>>,
}

enum Outcome {
    Fetched,
    Cached,
    Failed(String),
}

fn source_default(key: &str, fallback: &str) -> String {
    crate::catalogue::sources()["data_sources"][key]["default"]
        .as_str()
        .unwrap_or(fallback)
        .to_string()
}

fn payload_source(payload: &FetchPayload, key: &str, fallback: &str) -> String {
    payload
        .sources
        .as_ref()
        .and_then(|sources| sources.get(key))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| source_default(key, fallback))
}

fn composite_year(payload: &FetchPayload) -> i64 {
    payload
        .composite
        .as_ref()
        .and_then(|c| c.get("year"))
        .and_then(Value::as_i64)
        .unwrap_or(2023)
}

fn composite_window(payload: &FetchPayload) -> String {
    payload
        .composite
        .as_ref()
        .and_then(|c| c.get("window"))
        .and_then(Value::as_str)
        .unwrap_or("annual")
        .to_string()
}

/// (year, month) spans for a composite window, crossing the new year when
/// the season does (a southern wet season labelled 2023 is Nov 2023–Apr 2024).
fn window_spans(year: i64, window: &str, lat: f64) -> Vec<(i64, u32)> {
    let southern = lat < 0.0;
    let months: Vec<u32> = match window {
        "dry" if southern => (4..=10).collect(),
        "dry" => vec![11, 12, 1, 2, 3, 4],
        "wet" if southern => vec![11, 12, 1, 2, 3, 4],
        "wet" => (5..=10).collect(),
        _ => (1..=12).collect(),
    };
    let mut spans = Vec::new();
    let mut offset = 0i64;
    let mut prev = 0u32;
    for month in months {
        if month < prev {
            offset += 1;
        }
        prev = month;
        spans.push((year + offset, month));
    }
    spans
}

fn window_range(year: i64, window: &str, lat: f64) -> String {
    let spans = window_spans(year, window, lat);
    let (fy, fm) = spans.first().copied().unwrap_or((year, 1));
    let (ly, lm) = spans.last().copied().unwrap_or((year, 12));
    format!("{fy}-{fm:02}-01T00:00:00Z/{ly}-{lm:02}-28T23:59:59Z")
}

pub fn de_africa_token(ws: &WorkspaceState) -> Option<String> {
    let saved = state::read_json(&ws.secrets_path()).unwrap_or(Value::Null);
    if let Some(token) = saved
        .get("de_africa_token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        return Some(token.to_string());
    }
    std::env::var("DEAFRICA_SANDBOX_API_KEY")
        .ok()
        .filter(|t| !t.trim().is_empty())
}

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .unwrap_or_default()
}

fn sanitize_file_part(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect()
}

fn ows_reason(body: &[u8]) -> String {
    let text = String::from_utf8_lossy(&body[..body.len().min(2048)]);
    if let Some(start) = text.find("ExceptionText") {
        let rest = &text[start..];
        if let Some(gt) = rest.find('>') {
            if let Some(lt) = rest[gt..].find('<') {
                let sentence = rest[gt + 1..gt + lt]
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ");
                if !sentence.is_empty() {
                    // exceptionCode rides on the opening Exception tag.
                    if let Some(code_pos) = text.find("exceptionCode") {
                        let code = &text[code_pos..];
                        let code = code.split(['"', '\'']).nth(1).unwrap_or("");
                        if !code.is_empty() {
                            return format!("{code}: {sentence}");
                        }
                    }
                    return sentence;
                }
            }
        }
    }
    let stripped = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if stripped.starts_with('<') || stripped.is_empty() {
        String::new()
    } else {
        stripped.chars().take(160).collect()
    }
}

/// Earth Search hands out `s3://bucket/key` hrefs for the AWS-hosted
/// collections (Copernicus DEM); the same objects are public over HTTPS.
fn http_href(href: &str) -> String {
    if let Some(rest) = href.strip_prefix("s3://") {
        let (bucket, key) = rest.split_once('/').unwrap_or((rest, ""));
        return format!("https://{bucket}.s3.amazonaws.com/{key}");
    }
    href.to_string()
}

/// Download to `<out>.part`, validate as a readable TIFF, rename into place.
async fn download_validated(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
    out: &Path,
) -> Result<(), String> {
    let part = out.with_extension("tif.part");
    let mut request = client.get(url);
    if let Some(token) = token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("request failed: {e}"))?;
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("download interrupted: {e}"))?;
    if !status.is_success() {
        let reason = ows_reason(&bytes);
        return Err(if reason.is_empty() {
            format!("HTTP {status}")
        } else {
            format!("HTTP {status}: {reason}")
        });
    }
    if bytes.len() <= 4 || !matches!(&bytes[0..2], b"II" | b"MM") {
        return Err(format!(
            "not a GeoTIFF ({} bytes; starts {:?})",
            bytes.len(),
            String::from_utf8_lossy(&bytes[..bytes.len().min(120)])
        ));
    }
    std::fs::write(&part, &bytes).map_err(|e| format!("cannot write {}: {e}", part.display()))?;
    if crate::raster::probe(&part).is_none() {
        let _ = std::fs::remove_file(&part);
        return Err("downloaded file does not parse as a TIFF".to_string());
    }
    std::fs::rename(&part, out).map_err(|e| format!("cannot store {}: {e}", out.display()))?;
    Ok(())
}

fn wcs_url(spec: &LayerSpec, bbox: [f64; 4]) -> String {
    let base =
        std::env::var("ENGINE_DEAFRICA_WCS_URL").unwrap_or_else(|_| DEFAULT_WCS_URL.to_string());
    let mut params = vec![
        "service=WCS".to_string(),
        "version=2.1.0".to_string(),
        "request=GetCoverage".to_string(),
        format!("coverageid={}", spec.coverage),
        format!("subset=Lat({:.6},{:.6})", bbox[1], bbox[3]),
        format!("subset=Long({:.6},{:.6})", bbox[0], bbox[2]),
    ];
    if let Some(stamp) = &spec.stamp {
        params.push(format!("subset=time(%22{stamp}%22)"));
    }
    if let Some(bands) = &spec.bands {
        params.push(format!("rangesubset={}", bands.join("%2C")));
    }
    params.push("format=image/geotiff".to_string());
    format!("{base}?{}", params.join("&"))
}

fn wanted_provenance(spec: &LayerSpec) -> String {
    match &spec.stamp {
        Some(stamp) => format!("{} {}", spec.coverage, stamp),
        None => spec.coverage.clone(),
    }
}

fn is_cached(raw_dir: &Path, spec: &LayerSpec) -> bool {
    let out = raw_dir.join(format!("{}.tif", spec.name));
    if !out.exists() || crate::raster::probe(&out).is_none() {
        return false;
    }
    let sidecar = raw_dir.join(format!("{}.src", spec.name));
    std::fs::read_to_string(&sidecar)
        .map(|text| text.trim() == wanted_provenance(spec))
        .unwrap_or(false)
}

#[derive(Debug, Clone)]
struct StacItem {
    id: String,
    cloud: f64,
    assets: HashMap<String, String>,
}

async fn stac_search(
    client: &reqwest::Client,
    collection: &str,
    bbox: [f64; 4],
    datetime: &str,
    limit: u32,
) -> Result<Vec<StacItem>, String> {
    let url =
        std::env::var("ENGINE_STAC_SEARCH_URL").unwrap_or_else(|_| DEFAULT_STAC_URL.to_string());
    let body = json!({
        "collections": [collection],
        "bbox": bbox,
        "datetime": datetime,
        "limit": limit,
    });
    let response = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("STAC search failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("STAC search answered HTTP {}", response.status()));
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|e| format!("STAC search did not parse: {e}"))?;
    let mut items = Vec::new();
    for feature in payload
        .get("features")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
    {
        let props = feature.get("properties").cloned().unwrap_or(Value::Null);
        let cloud = props
            .get("eo:cloud_cover")
            .and_then(Value::as_f64)
            .unwrap_or(100.0);
        let mut assets = HashMap::new();
        if let Some(asset_map) = feature.get("assets").and_then(Value::as_object) {
            for (key, asset) in asset_map {
                if let Some(href) = asset.get("href").and_then(Value::as_str) {
                    assets.insert(key.clone(), href.to_string());
                }
            }
        }
        items.push(StacItem {
            id: feature
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            cloud,
            assets,
        });
    }
    Ok(items)
}

/// STAC fallback per layer name. Files land as downloaded (their own
/// georeferencing places them); DEM/landcover tiles keep their tile ids.
#[allow(clippy::too_many_arguments)] // one job context, passed whole
async fn fetch_stac(
    client: &reqwest::Client,
    ws: &WorkspaceState,
    job: &SharedJob,
    spec: &LayerSpec,
    bbox: [f64; 4],
    year: i64,
    window: &str,
    lat: f64,
) -> Result<(), String> {
    let raw = ws.raw_dir();
    match spec.name.as_str() {
        "dem" => {
            let items = stac_search(
                client,
                "cop-dem-glo-30",
                bbox,
                "2000-01-01T00:00:00Z/2030-01-01T00:00:00Z",
                8,
            )
            .await?;
            let mut stored = 0;
            for item in &items {
                if let Some(href) = item.assets.get("data") {
                    let out = raw.join(format!("dem_{}.tif", sanitize_file_part(&item.id)));
                    match download_validated(client, &http_href(href), None, &out).await {
                        Ok(()) => stored += 1,
                        Err(e) => jobs::log(
                            job,
                            format!("[warn] DEM tile {} unreadable ({e}), skipping", item.id),
                        ),
                    }
                }
            }
            if stored == 0 {
                return Err(
                    "no Copernicus DEM tiles could be read via STAC for this AOI".to_string(),
                );
            }
            jobs::log(job, format!("[ok] dem           STAC Copernicus GLO-30 ({stored} tile(s), stored as dem_<tile>.tif)"));
            Ok(())
        }
        "landcover" => {
            let items = stac_search(
                client,
                "esa-worldcover",
                bbox,
                "2020-01-01T00:00:00Z/2022-12-31T23:59:59Z",
                8,
            )
            .await?;
            let mut stored = 0;
            for item in &items {
                if let Some(href) = item.assets.get("map") {
                    let out = raw.join(format!("landcover_{}.tif", sanitize_file_part(&item.id)));
                    match download_validated(client, &http_href(href), None, &out).await {
                        Ok(()) => stored += 1,
                        Err(e) => jobs::log(
                            job,
                            format!(
                                "[warn] landcover tile {} unreadable ({e}), skipping",
                                item.id
                            ),
                        ),
                    }
                }
            }
            if stored == 0 {
                return Err(
                    "no ESA WorldCover tiles could be read via STAC for this AOI".to_string(),
                );
            }
            jobs::log(job, format!("[ok] landcover     STAC ESA WorldCover ({stored} tile(s), stored as landcover_<tile>.tif)"));
            Ok(())
        }
        "optical" => {
            let range = window_range(year, window, lat);
            let mut items = stac_search(client, "sentinel-2-l2a", bbox, &range, 30).await?;
            items.sort_by(|a, b| {
                a.cloud
                    .partial_cmp(&b.cloud)
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            let item = items
                .into_iter()
                .next()
                .ok_or_else(|| format!("no Sentinel-2 L2A scenes in {range}"))?;
            let mut stored = 0;
            for (dea_name, stac_key) in STAC_BAND_KEYS {
                if let Some(href) = item.assets.get(stac_key) {
                    let out = raw.join(format!("optical_{dea_name}.tif"));
                    match download_validated(client, &http_href(href), None, &out).await {
                        Ok(()) => stored += 1,
                        Err(e) => {
                            jobs::log(job, format!("[warn] optical band {dea_name} failed ({e})"))
                        }
                    }
                }
            }
            if stored == 0 {
                return Err(format!("scene {} carried no readable bands", item.id));
            }
            jobs::log(
                job,
                format!("[ok] optical       STAC Sentinel-2 L2A scene {} ({stored}/6 bands as optical_<band>.tif, cloud {:.1}%)", item.id, item.cloud),
            );
            Ok(())
        }
        _ => Err(format!("no STAC equivalent for '{}'", spec.name)),
    }
}

#[allow(clippy::too_many_arguments)] // one job context, passed whole
async fn fetch_one(
    client: &reqwest::Client,
    ws: &WorkspaceState,
    job: &SharedJob,
    spec: &LayerSpec,
    bbox: [f64; 4],
    use_cache: bool,
    token: Option<&str>,
    year: i64,
    window: &str,
    lat: f64,
) -> Outcome {
    let raw = ws.raw_dir();
    if use_cache && is_cached(&raw, spec) {
        let out = raw.join(format!("{}.tif", spec.name));
        let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
        jobs::log(
            job,
            format!(
                "[cache] {:12} ({:.1} MB)",
                spec.name,
                size as f64 / 1_048_576.0
            ),
        );
        return Outcome::Cached;
    }
    let is_s2_l2a = spec.name == "optical" && spec.coverage == "s2_l2a";
    if let Some(token) = token {
        if !is_s2_l2a {
            let out = raw.join(format!("{}.tif", spec.name));
            let url = wcs_url(spec, bbox);
            match download_validated(client, &url, Some(token), &out).await {
                Ok(()) => {
                    let _ = std::fs::write(
                        raw.join(format!("{}.src", spec.name)),
                        wanted_provenance(spec),
                    );
                    let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
                    jobs::log(
                        job,
                        format!(
                            "[ok] {:12} ({:.1} MB) from {}",
                            spec.name,
                            size as f64 / 1_048_576.0,
                            spec.coverage
                        ),
                    );
                    return Outcome::Fetched;
                }
                Err(e) => {
                    jobs::log(
                        job,
                        format!(
                            "[warn] DE Africa {} failed ({e}); trying STAC fallback",
                            spec.name
                        ),
                    );
                }
            }
        }
    }
    match fetch_stac(client, ws, job, spec, bbox, year, window, lat).await {
        Ok(()) => Outcome::Fetched,
        Err(e) => Outcome::Failed(e),
    }
}

/// The 24-month CHIRPS rainfall mean: monthly WCS subsets averaged cellwise,
/// exactly the reduction the Python pipeline published as `rain_mean.tif`.
async fn fetch_rainfall_mean(
    client: &reqwest::Client,
    ws: &WorkspaceState,
    job: &SharedJob,
    bbox: [f64; 4],
    use_cache: bool,
    token: Option<&str>,
    composite_year: i64,
) -> Outcome {
    let raw = ws.raw_dir();
    let mean_out = raw.join("rain_mean.tif");
    if use_cache && mean_out.exists() && crate::raster::probe(&mean_out).is_some() {
        jobs::log(job, "[cache] rain_mean    already fetched");
        return Outcome::Cached;
    }
    let Some(token) = token else {
        return Outcome::Failed(
            "rainfall comes from DE Africa WCS and needs the workspace token".to_string(),
        );
    };
    let mut cube: Vec<Vec<f32>> = Vec::new();
    let mut months_used: Vec<String> = Vec::new();
    let mut georef: Option<crate::raster::GeoRef> = None;
    let (mut width, mut height) = (0u32, 0u32);
    for year in [composite_year - 1, composite_year] {
        for month in 1..=12u32 {
            let name = format!("rain_{year}{month:02}");
            let spec = LayerSpec {
                name: name.clone(),
                coverage: "rainfall_chirps_monthly".to_string(),
                stamp: Some(format!("{year}-{month:02}-01T00:00:00.000Z")),
                bands: None,
            };
            let out = raw.join(format!("{name}.tif"));
            let result = if use_cache && out.exists() && crate::raster::probe(&out).is_some() {
                Ok(())
            } else {
                download_validated(client, &wcs_url(&spec, bbox), Some(token), &out).await
            };
            if let Err(e) = result {
                jobs::log(job, format!("[skip] {name}: {e}"));
                continue;
            }
            match crate::raster::decode(&out) {
                Ok(raster) => {
                    if cube.is_empty() {
                        width = raster.width;
                        height = raster.height;
                        georef = raster.georef.clone();
                    }
                    if raster.width != width || raster.height != height {
                        jobs::log(
                            job,
                            format!("[warn] {name} grid differs; excluded from the mean"),
                        );
                        continue;
                    }
                    cube.push(
                        raster.bands[0]
                            .iter()
                            .map(|v| {
                                if raster.is_nodata(*v) {
                                    f32::NAN
                                } else {
                                    *v as f32
                                }
                            })
                            .collect(),
                    );
                    months_used.push(format!("{year}-{month:02}"));
                }
                Err(e) => jobs::log(job, format!("[warn] {name} unreadable ({e}); excluded")),
            }
        }
    }
    if cube.is_empty() {
        return Outcome::Failed("no CHIRPS months could be fetched for this AOI".to_string());
    }
    let count = cube[0].len();
    let mut mean = vec![f32::NAN; count];
    for pixel in 0..count {
        let (mut sum, mut n) = (0f64, 0u32);
        for layer in &cube {
            let value = layer[pixel];
            if value.is_finite() {
                sum += value as f64;
                n += 1;
            }
        }
        if n > 0 {
            mean[pixel] = (sum / n as f64) as f32;
        }
    }
    if let Err(e) =
        crate::raster::write_geotiff_f32(&mean_out, width, height, &mean, georef.as_ref())
    {
        return Outcome::Failed(format!("cannot write rain_mean.tif: {e}"));
    }
    let _ = std::fs::write(
        raw.join("rain_mean.src"),
        format!(
            "rainfall_chirps_monthly included_months={} requested_months=24 reduction=observed_monthly_mean",
            months_used.join(",")
        ),
    );
    jobs::log(
        job,
        format!(
            "[ok] rain_mean    aggregated {}/24 months",
            months_used.len()
        ),
    );
    Outcome::Fetched
}

pub async fn run_fetch_job(
    _state: Arc<AppState>,
    ws: Arc<WorkspaceState>,
    job: SharedJob,
    payload: FetchPayload,
) {
    let client = http_client();
    let aoi = ws.aoi.read().expect("aoi lock").clone();
    let bbox = aoi.bbox();
    let token = de_africa_token(&ws);
    let use_cache = payload.mode.as_deref() != Some("all") && !payload.force.unwrap_or(false);
    let year = composite_year(&payload);
    let window = composite_window(&payload);
    let dem_cov = payload_source(&payload, "dem", "dem_cop_30");
    let landcover_cov = payload_source(&payload, "landcover", "esa_worldcover_2021");
    let optical_cov = payload_source(&payload, "optical", "gm_s2_annual");

    jobs::log(
        &job,
        format!(
            "SiteSurveyor AI — Data Acquisition [{}]",
            crate::geo::slug(aoi.lat, aoi.lon)
        ),
    );
    jobs::log(
        &job,
        format!(
            "Center: {:.5}, {:.5}  BBOX: {:?}",
            aoi.lat,
            aoi.lon,
            bbox.iter()
                .map(|v| (v * 1e6).round() / 1e6)
                .collect::<Vec<_>>()
        ),
    );
    jobs::log(
        &job,
        if token.is_some() {
            "API Key: SET — DE Africa WCS first, STAC fallback"
        } else {
            "API Key: NOT SET — STAC fallback only (add a DE Africa token in Settings for calibrated coverages)"
        },
    );

    let mut specs: Vec<LayerSpec> = vec![
        LayerSpec {
            name: "dem".into(),
            coverage: dem_cov,
            stamp: None,
            bands: None,
        },
        LayerSpec {
            name: "landcover".into(),
            coverage: landcover_cov,
            stamp: None,
            bands: None,
        },
        LayerSpec {
            name: "optical".into(),
            coverage: optical_cov.clone(),
            stamp: Some(format!("{year}-01-01T00:00:00.000Z")),
            bands: Some(OPTICAL_BANDS.iter().map(|s| s.to_string()).collect()),
        },
        LayerSpec {
            name: "alos".into(),
            coverage: "alos_palsar_mosaic".into(),
            stamp: Some("2007-01-01T00:00:00.000Z".into()),
            bands: None,
        },
        LayerSpec {
            name: "wofs".into(),
            coverage: "wofs_ls_summary_alltime".into(),
            stamp: None,
            bands: None,
        },
        LayerSpec {
            name: "crop_mask".into(),
            coverage: "crop_mask".into(),
            stamp: Some("2019-01-01T00:00:00.000Z".into()),
            bands: None,
        },
        LayerSpec {
            name: "fc_ls_2023".into(),
            coverage: "fc_ls_summary_annual".into(),
            stamp: Some(format!("{year}-01-01T00:00:00.000Z")),
            bands: None,
        },
    ];
    if let Some(wanted) = &payload.layers {
        specs.retain(|s| wanted.contains(&s.name));
    }

    let mut successes = 0u32;
    let mut failures: Vec<String> = Vec::new();
    for spec in &specs {
        match fetch_one(
            &client,
            &ws,
            &job,
            spec,
            bbox,
            use_cache,
            token.as_deref(),
            year,
            &window,
            aoi.lat,
        )
        .await
        {
            Outcome::Fetched | Outcome::Cached => successes += 1,
            Outcome::Failed(e) => {
                jobs::log(&job, format!("[warn] {} unavailable: {e}", spec.name));
                failures.push(format!("{}: {e}", spec.name));
            }
        }
    }
    if payload.layers.as_ref().map_or(true, |w| {
        w.is_empty() || w.iter().any(|n| n == "rainfall" || n == "rain_mean")
    }) {
        match fetch_rainfall_mean(&client, &ws, &job, bbox, use_cache, token.as_deref(), year).await
        {
            Outcome::Fetched | Outcome::Cached => successes += 1,
            Outcome::Failed(e) => {
                jobs::log(&job, format!("[warn] rain_mean unavailable: {e}"));
                failures.push(format!("rain_mean: {e}"));
            }
        }
    }

    if successes > 0 {
        if !failures.is_empty() {
            jobs::log(
                &job,
                format!(
                    "fetch finished with {} layer(s); {} unavailable: {}",
                    successes,
                    failures.len(),
                    failures.join("; ")
                ),
            );
        }
        jobs::finish(&job, Ok(()));
    } else {
        jobs::finish(
            &job,
            Err(format!(
                "no layers could be fetched for this AOI ({})",
                failures.join("; ")
            )),
        );
    }
}

/// Time-series inventory: scenes per year from the STAC fallback catalogue.
pub async fn run_timeseries_job(
    _state: Arc<AppState>,
    ws: Arc<WorkspaceState>,
    job: SharedJob,
    payload: FetchPayload,
) {
    let client = http_client();
    let aoi = ws.aoi.read().expect("aoi lock").clone();
    let bbox = aoi.bbox();
    let base_year = composite_year(&payload);
    let years: Vec<i64> = payload
        .years
        .clone()
        .filter(|ys| !ys.is_empty())
        .unwrap_or_else(|| vec![base_year - 2, base_year - 1, base_year]);
    let mut rows = Vec::new();
    for year in &years {
        let range = format!("{year}-01-01T00:00:00Z/{year}-12-31T23:59:59Z");
        match stac_search(&client, "sentinel-2-l2a", bbox, &range, 50).await {
            Ok(items) => {
                let mut clouds: Vec<f64> = items.iter().map(|i| i.cloud).collect();
                clouds.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                let median = if clouds.is_empty() {
                    Value::Null
                } else {
                    json!(clouds[clouds.len() / 2])
                };
                jobs::log(
                    &job,
                    format!(
                        "[ok] {year}      {} scene(s), median cloud {}",
                        items.len(),
                        median
                    ),
                );
                rows.push(
                    json!({ "year": year, "scenes": items.len(), "median_cloud_cover": median }),
                );
            }
            Err(e) => {
                jobs::log(&job, format!("[warn] {year}      STAC search failed: {e}"));
                rows.push(json!({ "year": year, "scenes": 0, "error": e }));
            }
        }
    }
    let out = ws.out_dir().join("timeseries.json");
    let payload_json = json!({ "provider": "earth-search", "years": rows });
    if let Err(e) = std::fs::write(&out, format!("{payload_json}\n")) {
        jobs::finish(&job, Err(format!("cannot write timeseries.json: {e}")));
        return;
    }
    jobs::log(
        &job,
        format!(
            "time-series inventory written to outputs/timeseries.json ({})",
            out.display()
        ),
    );
    jobs::finish(&job, Ok(()));
}
