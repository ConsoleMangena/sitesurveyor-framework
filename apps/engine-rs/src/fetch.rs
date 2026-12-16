//! Imagery fetching: DE Africa's WCS for the satellite product, public STAC
//! second, and the two base grids the methods read.
//!
//! This is a remote-sensing engine, so what it fetches is imagery and the
//! terrain/cover grids that give imagery its context — not DE Africa's derived
//! thematic products (water observations, cropland extent, fractional cover,
//! radar mosaic, rainfall climatology). Those are someone else's analysis of
//! the imagery, and a sandbox that ships them as "coverage" is quietly answering
//! a question the operator did not ask.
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
use crate::state::{AppState, WorkspaceState};

const DEFAULT_WCS_URL: &str = "https://ows.digitalearth.africa/wcs";
const DEFAULT_STAC_URL: &str = "https://earth-search.aws.element84.com/v1/search";
/// The five analysis bands, asked for by name so a product swap cannot
/// renumber wavelengths under the maths.
const OPTICAL_BANDS: [&str; 6] = ["blue", "green", "red", "nir", "swir_1", "swir_2"];
/// The field DE Africa carries the provider's own cloud/shadow flags in.
const OPTICAL_MASK: &str = "mask";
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
    /// What to bring in. Required: a fetch that guesses is a fetch that
    /// downloads coverages nobody asked for.
    #[serde(default)]
    pub layers: Option<Vec<String>>,
    /// One overpass, `YYYY-MM-DD`, instead of choosing the clearest in a season.
    #[serde(default)]
    pub date: Option<String>,
    /// The highest cloud cover, in percent, an overpass may have to be chosen.
    #[serde(default, rename = "maxCloud", alias = "max_cloud")]
    pub max_cloud: Option<f64>,
    /// Which fields of the imagery to keep: the subset actually needed.
    #[serde(default)]
    pub bands: Option<Vec<String>>,
}

/// The coverages a fetch can be asked for, and nothing else.
pub const FETCH_LAYERS: [&str; 3] = ["dem", "landcover", "optical"];

/// The fields a Sentinel-2 scene can be fetched as, in the order they land.
pub const OPTICAL_FIELDS: [&str; 7] = [
    "blue",
    "green",
    "red",
    "nir",
    "swir_1",
    "swir_2",
    OPTICAL_MASK,
];

/// Check a fetch request before a job claims it.
///
/// Every rule here exists because the alternative is a job that downloads more
/// than it was asked for, or fails halfway through: a misspelt layer would
/// otherwise be ignored silently.
pub fn validate(payload: &FetchPayload) -> Result<(), String> {
    let layers = match payload.layers.as_deref() {
        Some(layers) if !layers.is_empty() => layers,
        Some(_) => return Err("name at least one layer: dem, landcover, optical".to_string()),
        None => {
            return Err(format!(
                "name the layers to fetch — choose from {}",
                FETCH_LAYERS.join(", ")
            ))
        }
    };
    for layer in layers {
        if !FETCH_LAYERS.contains(&layer.as_str()) {
            return Err(format!(
                "'{layer}' is not a layer this engine fetches; choose from {}",
                FETCH_LAYERS.join(", ")
            ));
        }
    }

    let optical = layers.iter().any(|layer| layer == "optical");
    if let Some(date) = payload.date.as_deref() {
        if !optical {
            return Err("'date' names an overpass, which only the optical layer has".to_string());
        }
        let shaped = date.len() == 10
            && date.as_bytes()[4] == b'-'
            && date.as_bytes()[7] == b'-'
            && date[..4].chars().all(|c| c.is_ascii_digit())
            && date[5..7].chars().all(|c| c.is_ascii_digit())
            && date[8..].chars().all(|c| c.is_ascii_digit());
        if !shaped {
            return Err(format!("'{date}' is not a date — send YYYY-MM-DD"));
        }
    }
    if let Some(bands) = payload.bands.as_deref() {
        if !optical {
            return Err(
                "'bands' describes the optical layer, which is not being fetched".to_string(),
            );
        }
        if bands.is_empty() {
            return Err(
                "name at least one band, or leave 'bands' out to keep all of them".to_string(),
            );
        }
        for band in bands {
            if !OPTICAL_FIELDS.contains(&band.as_str()) {
                return Err(format!(
                    "'{band}' is not a Sentinel-2 field; choose from {}",
                    OPTICAL_FIELDS.join(", ")
                ));
            }
        }
        // A composite has no mask: the provider already removed what it would
        // have marked.
        if bands.iter().any(|band| band == OPTICAL_MASK)
            && payload_source(payload, "optical", "s2_l2a") != "s2_l2a"
        {
            return Err(
                "only a single Sentinel-2 scene carries a mask; a composite has none".to_string(),
            );
        }
    }
    if let Some(cloud) = payload.max_cloud {
        if !(0.0..=100.0).contains(&cloud) {
            return Err(format!(
                "'maxCloud' is a percentage between 0 and 100, not {cloud}"
            ));
        }
    }
    let year = composite_year(payload);
    if !(1984..=2100).contains(&year) {
        return Err(format!("{year} is not a year this engine can fetch"));
    }
    Ok(())
}

#[derive(Debug, Clone)]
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
async fn download_validated(client: &reqwest::Client, url: &str, out: &Path) -> Result<(), String> {
    let part = out.with_extension("tif.part");
    let response = client
        .get(url)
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

/// The CRS the subsets are expressed in.
///
/// Every DE Africa coverage is stored on an `x y time` grid in EPSG:6933
/// (equal-area metres), so a `Lat`/`Long` subset is only meaningful when the
/// request says which CRS those axis names belong to. Without it the server
/// answers `InvalidSubsetting: The requested spatio-temporal subsets return no
/// data` for every coverage — which reads like "no data over your AOI" and is
/// not: it is a subset asked for in an axis system the coverage does not have.
const SUBSETTING_CRS: &str = "http://www.opengis.net/def/crs/EPSG/0/4326";

fn wcs_url(spec: &LayerSpec, bbox: [f64; 4]) -> String {
    let base =
        std::env::var("ENGINE_DEAFRICA_WCS_URL").unwrap_or_else(|_| DEFAULT_WCS_URL.to_string());
    let mut params = vec![
        "service=WCS".to_string(),
        "version=2.1.0".to_string(),
        "request=GetCoverage".to_string(),
        format!("coverageid={}", spec.coverage),
        format!("subsettingCrs={SUBSETTING_CRS}"),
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

/// What a fetched field's sidecar says it is.
///
/// The extent is part of it: the same coverage over the same date cut for a
/// different AOI is a different file, and a workspace that moves its target
/// must not keep tiles from the last one.
fn wanted_provenance(spec: &LayerSpec, aoi_key: &str) -> String {
    match &spec.stamp {
        Some(stamp) => format!("{} {} {}", spec.coverage, stamp, aoi_key),
        None => format!("{} {}", spec.coverage, aoi_key),
    }
}

/// The range fields a spec is fetched one at a time, when it names any.
///
/// DE Africa serves several products as multi-sample GeoTIFFs — optical (6),
/// `alos` (5), `wofs` (3), `fc_ls` (10) — and the decoder has no shape for a
/// file with more than four samples, so such a file is neither validated nor
/// read. Asking for one field per request gives single-band files instead,
/// which is also the only shape the rest of the pipeline speaks: a criterion
/// reads one band, and an index reads `optical_nir.tif` by name.
/// The fields one optical product is fetched as.
///
/// `s2_l2a` is a real acquisition, one overpass date per timestep, and it
/// carries the provider's own `mask` — snow, cloud, shadow, saturation. The
/// GeoMAD products are annual medians, cloud-free by construction, so they
/// need neither a date to choose nor a mask to honour.
fn optical_fields(coverage: &str) -> Vec<String> {
    let mut fields: Vec<String> = OPTICAL_BANDS.iter().map(|band| band.to_string()).collect();
    if coverage == "s2_l2a" {
        fields.push(OPTICAL_MASK.to_string());
    }
    fields
}

/// The fields to fetch, narrowed to the ones the request names.
///
/// Band order is the product's, not the request's, so a workspace always lays
/// its scene out the same way however the subset was asked for.
fn requested_fields(coverage: &str, bands: Option<&[String]>) -> Vec<String> {
    let all = optical_fields(coverage);
    match bands {
        Some(wanted) if !wanted.is_empty() => all
            .into_iter()
            .filter(|field| wanted.iter().any(|wanted| wanted == field))
            .collect(),
        _ => all,
    }
}

/// The folder inside `data/raw` the engine keeps Sentinel-2 in. One product per
/// folder, one acquisition per folder below it.
const OPTICAL_FOLDER: &str = "sentinel-2";

/// The folder a fetched product lands in, relative to `data/raw`.
///
/// Imagery is arranged the way it is taken: `sentinel-2/2023-06-05/` for one
/// overpass, `sentinel-2/2023-annual/` for a median composite, and one folder
/// per static coverage (`dem/`, `landcover/`). The names of the files inside
/// do not change, so every reader that names `optical_red.tif` still finds it
/// through `workspace::find`.
fn product_folder(spec: &LayerSpec, year: i64, window: &str) -> String {
    if spec.name != "optical" {
        return crate::fetch::sanitize_file_part(&spec.name);
    }
    let stamp = spec.stamp.as_deref().unwrap_or_default();
    let acquisition = if spec.coverage == "s2_l2a" && stamp.len() >= 10 {
        // A real overpass: the date is the scene.
        stamp[..10].to_string()
    } else {
        format!("{year}-{}", sanitize_file_part(window))
    };
    format!("{OPTICAL_FOLDER}/{acquisition}")
}

/// The real folder for a spec, created if needed.
fn product_dir(raw: &Path, spec: &LayerSpec, year: i64, window: &str) -> std::path::PathBuf {
    let dir = raw.join(product_folder(spec, year, window));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// The folder holding one Sentinel-2 acquisition, by its date or its label.
fn optical_dir(raw: &Path, acquisition: &str) -> std::path::PathBuf {
    let dir = raw.join(OPTICAL_FOLDER).join(acquisition);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// The sidecar that records where one field came from.
fn band_sidecar(dir: &Path, spec: &LayerSpec, band: &str) -> std::path::PathBuf {
    dir.join(band_output_name(spec, band).replace(".tif", ".src"))
}

fn bands_of(spec: &LayerSpec) -> Option<&[String]> {
    spec.bands.as_deref().filter(|bands| !bands.is_empty())
}

/// Where one field of a product lands.
///
/// A field-bearing product always names each file after its field —
/// `optical_nir.tif` — even when the request narrowed it to one field:
/// `optical.tif` is not a band, and every index looks for the band by name. A
/// product fetched whole keeps its own name.
fn band_output_name(spec: &LayerSpec, band: &str) -> String {
    match bands_of(spec) {
        Some(_) => format!("{}_{}.tif", spec.name, band),
        None => format!("{}.tif", spec.name),
    }
}

fn band_output(dir: &Path, spec: &LayerSpec, band: &str) -> std::path::PathBuf {
    dir.join(band_output_name(spec, band))
}

fn is_cached(dir: &Path, spec: &LayerSpec, aoi_key: &str) -> bool {
    // A band-by-band product is cached when every field it names is on disk and
    // readable: there is no single file to test. A dated one (a single scene)
    // is only cached for the date it holds — the sidecar says which, so a
    // different scene refetches instead of keeping yesterday's pixels.
    if let Some(bands) = bands_of(spec) {
        return bands.iter().all(|band| {
            let out = band_output(dir, spec, band);
            if !out.exists() || crate::raster::probe(&out).is_none() {
                return false;
            }
            if spec.stamp.is_none() {
                return true;
            }
            let wanted = format!("{} {}", wanted_provenance(spec, aoi_key), band);
            std::fs::read_to_string(band_sidecar(dir, spec, band))
                .map(|text| text.trim() == wanted)
                .unwrap_or(false)
        });
    }
    let out = dir.join(format!("{}.tif", spec.name));
    if !out.exists() || crate::raster::probe(&out).is_none() {
        return false;
    }
    let sidecar = dir.join(format!("{}.src", spec.name));
    std::fs::read_to_string(&sidecar)
        .map(|text| text.trim() == wanted_provenance(spec, aoi_key))
        .unwrap_or(false)
}

#[derive(Debug, Clone)]
pub(crate) struct StacItem {
    id: String,
    cloud: f64,
    /// The overpass time, as the catalogue gives it (`2023-10-28T08:31:19Z`).
    datetime: String,
    assets: HashMap<String, String>,
}

/// The acquisition a workspace should read: the least-cloudy Sentinel-2 L2A
/// overpass in the window.
///
/// DE Africa's `s2_l2a` is not a composite — one request answers with one
/// overpass date — so the date *is* the scene, and it has to be chosen before
/// the imagery can be asked for. The catalogue knows which dates exist and how
/// much of each is cloud, so the choice is made there and then quoted back in
/// the job log and in every field's provenance.
async fn pick_scene(
    client: &reqwest::Client,
    bbox: [f64; 4],
    year: i64,
    window: &str,
    lat: f64,
    max_cloud: Option<f64>,
) -> Result<StacItem, String> {
    let range = window_range(year, window, lat);
    let mut items = stac_search(client, "sentinel-2-l2a", bbox, &range, 40).await?;
    items.retain(|item| item.datetime.len() >= 10);
    if items.is_empty() {
        return Err(format!("no Sentinel-2 L2A overpass in {range}"));
    }
    items.sort_by(|a, b| {
        a.cloud
            .partial_cmp(&b.cloud)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    if let Some(ceiling) = max_cloud {
        let clearest = items[0].cloud;
        let kept: Vec<StacItem> = items
            .into_iter()
            .filter(|item| item.cloud <= ceiling)
            .collect();
        if kept.is_empty() {
            return Err(format!(
                "every overpass in {range} is above the {ceiling}% cloud ceiling (the clearest is {clearest:.1}%)"
            ));
        }
        return Ok(kept.into_iter().next().expect("non-empty"));
    }
    Ok(items.into_iter().next().expect("non-empty"))
}

/// One overpass, as a picker reads it.
pub(crate) fn scene_row(scene: &StacItem) -> Value {
    json!({
        "id": scene.id,
        "datetime": scene.datetime,
        "date": scene.datetime.get(..10).unwrap_or(""),
        "cloud_cover_percent": scene.cloud,
    })
}

/// The overpasses this AOI actually has in a season, clearest first.
///
/// A date field asks the operator to guess when a satellite flew over their
/// plot, which nobody can. This is the list they should be choosing from.
pub(crate) async fn list_scenes(
    client: &reqwest::Client,
    bbox: [f64; 4],
    year: i64,
    window: &str,
    lat: f64,
) -> Result<Vec<StacItem>, String> {
    let range = window_range(year, window, lat);
    let mut items = stac_search(client, "sentinel-2-l2a", bbox, &range, 100).await?;
    items.retain(|item| item.datetime.len() >= 10);
    items.sort_by(|a, b| {
        a.cloud
            .partial_cmp(&b.cloud)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(items)
}

/// The dates nearest a named one, when that one has no overpass.
async fn nearest_dates(client: &reqwest::Client, bbox: [f64; 4], date: &str) -> Vec<String> {
    // A season-wide search: the point is to answer "what is close?", and the
    // caller already knows the date they wanted does not exist.
    let Some(year) = date.get(..4).and_then(|year| year.parse::<i64>().ok()) else {
        return Vec::new();
    };
    let range = format!("{}-01-01T00:00:00Z/{}-12-31T23:59:59Z", year, year);
    let Ok(items) = stac_search(client, "sentinel-2-l2a", bbox, &range, 100).await else {
        return Vec::new();
    };
    let key = |value: &str| -> i64 {
        let y = value
            .get(..4)
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(0);
        let m = value
            .get(5..7)
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(1);
        let d = value
            .get(8..10)
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(1);
        y * 372 + m * 31 + d
    };
    let wanted = key(date);
    let mut dates: Vec<String> = items
        .iter()
        .filter_map(|item| item.datetime.get(..10).map(str::to_string))
        .collect();
    dates.sort();
    dates.dedup();
    // The closest few by calendar distance, then back in order.
    dates.sort_by_key(|candidate| (key(candidate) - wanted).abs());
    dates.truncate(3);
    dates.sort();
    dates
}

/// The overpass a request named: `Ok(None)` when the catalogue says there is
/// no such acquisition over this AOI, `Err` when the catalogue itself failed —
/// a provider outage must not be read as "that date does not exist".
async fn scene_on(
    client: &reqwest::Client,
    bbox: [f64; 4],
    date: &str,
) -> Result<Option<StacItem>, String> {
    let range = format!("{date}T00:00:00Z/{date}T23:59:59Z");
    let items = stac_search(client, "sentinel-2-l2a", bbox, &range, 10).await?;
    Ok(items.into_iter().min_by(|a, b| {
        a.cloud
            .partial_cmp(&b.cloud)
            .unwrap_or(std::cmp::Ordering::Equal)
    }))
}

/// What the scene manifest beside the fields records.
///
/// A workspace that holds one overpass holds a measurement, so it also has to
/// say which measurement: the scene id and its overpass time are the difference
/// between imagery and pixels. The mask's code table rides along because
/// `optical_mask.tif` is only useful to someone who knows which numbers mean
/// cloud.
fn write_scene_manifest(
    raw_dir: &Path,
    scene: &StacItem,
    coverage: &str,
    fields: &[String],
    aoi_key: &str,
    bbox: [f64; 4],
) {
    let date = scene.datetime.get(..10).unwrap_or("");
    let manifest = json!({
        "coverage": coverage,
        "product": "Sentinel-2 Level-2A surface reflectance, one overpass — no compositing, no cloud removal",
        "scene": scene.id,
        "datetime": scene.datetime,
        "date": date,
        "cloud_cover_percent": scene.cloud,
        "reflectance_scale": 0.0001,
        "aoi": { "cache_key": aoi_key, "bbox_wgs84": bbox },
        "fields": fields,
        "mask": {
            "file": "optical_mask.tif",
            "meaning": "DE Africa scene classification: 3 cloud shadow, 4 vegetation, 5 bare soil, 6 water, 7-10 cloud, 11 snow/ice",
        },
    });
    let path = raw_dir.join("scene.json");
    if let Err(e) = std::fs::write(
        &path,
        serde_json::to_string_pretty(&manifest).unwrap_or_default(),
    ) {
        eprintln!("cannot write {}: {e}", path.display());
    }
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
            datetime: props
                .get("datetime")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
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
    // The fallback writes into the same folder the WCS route would, so a
    // workspace has one arrangement whether a coverage came from DE Africa or
    // from the public catalogue.
    let dir = product_dir(&raw, spec, year, window);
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
                    let out = dir.join(format!("dem_{}.tif", sanitize_file_part(&item.id)));
                    match download_validated(client, &http_href(href), &out).await {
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
                    let out = dir.join(format!("landcover_{}.tif", sanitize_file_part(&item.id)));
                    match download_validated(client, &http_href(href), &out).await {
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
                    let out = dir.join(format!("optical_{dea_name}.tif"));
                    match download_validated(client, &http_href(href), &out).await {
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

/// How many fields of one product are in flight at once.
///
/// A six-band scene fetched a field per round trip is six waits end to end;
/// three at a time is two. Three is also the politest number that helps: the
/// WCS answers anonymously and for free, so the engine takes a little of the
/// parallelism it is offered and no more.
const FIELD_CONCURRENCY: usize = 3;

/// The batches a product's fields are fetched in: the product's own order, at
/// most `limit` fields per batch.
///
/// Fixed batches rather than a sliding window. A window would start the next
/// field the moment one lands, which is marginally faster and impossible to
/// describe in the log: the fields would arrive in whatever order the network
/// finished them. Batches keep the outcomes puttable-back in the product's
/// order without re-sorting, so the `[ok]` line and the file list read the same
/// on every run. A limit of zero means one at a time — a fetch still finishes,
/// it just never overlaps.
fn field_batches(fields: &[String], limit: usize) -> Vec<&[String]> {
    fields.chunks(limit.max(1)).collect()
}

/// Fetch a product's fields in bounded concurrent batches, one outcome per
/// field, in the order the product names them.
///
/// The download is injected rather than reached for: the caller passes what one
/// field needs (client, URL, destination) as a closure, which leaves this the
/// only place that knows about concurrency, and lets a test fail one field
/// without a provider to fail it.
///
/// A field that fails is one failed field. Its batch-mates were already in
/// flight and are collected anyway, because the caller's rule is that a product
/// with at least one field is a product, not a failure.
async fn fetch_fields<F, Fut>(
    fields: &[String],
    limit: usize,
    fetch: F,
) -> Vec<(String, Result<(), String>)>
where
    F: Fn(String) -> Fut + Clone + Send + 'static,
    Fut: std::future::Future<Output = Result<(), String>> + Send + 'static,
{
    let mut outcomes = Vec::with_capacity(fields.len());
    for batch in field_batches(fields, limit) {
        let mut set = tokio::task::JoinSet::new();
        for (index, field) in batch.iter().enumerate() {
            let fetch = fetch.clone();
            let field = field.clone();
            set.spawn(async move { (index, fetch(field).await) });
        }
        // Completion order is the network's business, not the log's: each
        // result is put back in the slot its field was asked for.
        let mut slots: Vec<Option<Result<(), String>>> = batch.iter().map(|_| None).collect();
        let mut abandoned = String::new();
        while let Some(joined) = set.join_next().await {
            match joined {
                Ok((index, outcome)) => slots[index] = Some(outcome),
                // A task that died takes no field with it: the rest of the
                // batch is already running, and the field whose task died is
                // reported as failed rather than quietly dropped from the
                // count.
                Err(e) => abandoned = format!("download task failed: {e}"),
            }
        }
        for (field, slot) in batch.iter().zip(slots) {
            let outcome = slot.unwrap_or_else(|| {
                Err(if abandoned.is_empty() {
                    "download task did not run".to_string()
                } else {
                    abandoned.clone()
                })
            });
            outcomes.push((field.clone(), outcome));
        }
    }
    outcomes
}

#[allow(clippy::too_many_arguments)] // one job context, passed whole
async fn fetch_one(
    client: &reqwest::Client,
    ws: &WorkspaceState,
    job: &SharedJob,
    spec: &LayerSpec,
    bbox: [f64; 4],
    use_cache: bool,
    year: i64,
    window: &str,
    lat: f64,
) -> Outcome {
    let raw = ws.raw_dir();
    let aoi_key = ws.aoi.read().expect("aoi lock").cache_key();
    // Every field of this product lands in its own folder: imagery under
    // `sentinel-2/<date>`, a static coverage under its own name.
    let dir = product_dir(&raw, spec, year, window);
    if use_cache && is_cached(&dir, spec, &aoi_key) {
        // A banded product has no single file to measure: sum the fields it
        // keeps, or the line reads "(0.0 MB)" for six cached bands.
        let size: u64 = match bands_of(spec) {
            Some(bands) => bands
                .iter()
                .map(|band| {
                    std::fs::metadata(band_output(&dir, spec, band))
                        .map(|m| m.len())
                        .unwrap_or(0)
                })
                .sum(),
            None => std::fs::metadata(dir.join(format!("{}.tif", spec.name)))
                .map(|m| m.len())
                .unwrap_or(0),
        };
        jobs::log(
            job,
            format!(
                "[cache] {:12} ({:.1} MB) {}",
                spec.name,
                size as f64 / 1_048_576.0,
                product_folder(spec, year, window)
            ),
        );
        return Outcome::Cached;
    }
    // DE Africa's WCS answers anonymous GetCoverage requests: no account, no
    // key, nothing to configure before a survey can fetch its imagery.
    {
        // A multi-sample product comes back one field per request: the
        // workspace keeps one single-band file per field, which is the only
        // shape the decoder and the methods can read. The requests overlap —
        // three at a time — because one band per round trip is what made a
        // six-band scene feel like six downloads; what lands, where, and in
        // which order it is logged is unchanged.
        if let Some(bands) = bands_of(spec).map(|bands| bands.to_vec()) {
            let fetch_field = {
                let client = client.clone();
                let dir = dir.clone();
                let spec = spec.clone();
                move |band: String| {
                    let client = client.clone();
                    let dir = dir.clone();
                    let spec = spec.clone();
                    async move {
                        let out = band_output(&dir, &spec, band.as_str());
                        let mut one = spec;
                        one.bands = Some(vec![band]);
                        download_validated(&client, &wcs_url(&one, bbox), &out).await
                    }
                }
            };
            let mut stored = 0usize;
            let mut reasons: Vec<String> = Vec::new();
            // Sidecars are written here rather than in the download task, so a
            // field that never landed never gets provenance claiming it did.
            for (band, outcome) in fetch_fields(&bands, FIELD_CONCURRENCY, fetch_field).await {
                match outcome {
                    Ok(()) => {
                        let _ = std::fs::write(
                            dir.join(band_output_name(spec, &band).replace(".tif", ".src")),
                            format!("{} {band}", wanted_provenance(spec, &aoi_key)),
                        );
                        stored += 1;
                    }
                    Err(e) => {
                        jobs::log(
                            job,
                            format!("[warn] DE Africa {} field {band} failed ({e})", spec.name),
                        );
                        reasons.push(format!("{band}: {e}"));
                    }
                }
            }
            if stored > 0 {
                jobs::log(
                    job,
                    format!(
                        "[ok] {:12} {stored}/{} field(s) from {} ({}/{})",
                        spec.name,
                        bands.len(),
                        spec.coverage,
                        product_folder(spec, year, window),
                        bands
                            .iter()
                            .map(|band| band_output_name(spec, band))
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                );
                return Outcome::Fetched;
            }
            jobs::log(
                job,
                format!(
                    "[warn] DE Africa {} failed ({}); trying STAC fallback",
                    spec.name,
                    reasons.join("; ")
                ),
            );
            return match fetch_stac(client, ws, job, spec, bbox, year, window, lat).await {
                Ok(()) => Outcome::Fetched,
                Err(e) => Outcome::Failed(e),
            };
        }
        let out = dir.join(format!("{}.tif", spec.name));
        let url = wcs_url(spec, bbox);
        match download_validated(client, &url, &out).await {
            Ok(()) => {
                let _ = std::fs::write(
                    dir.join(format!("{}.src", spec.name)),
                    wanted_provenance(spec, &aoi_key),
                );
                let size = std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0);
                jobs::log(
                    job,
                    format!(
                        "[ok] {:12} ({:.1} MB) from {} into {}",
                        spec.name,
                        size as f64 / 1_048_576.0,
                        spec.coverage,
                        product_folder(spec, year, window)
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
    match fetch_stac(client, ws, job, spec, bbox, year, window, lat).await {
        Ok(()) => Outcome::Fetched,
        Err(e) => Outcome::Failed(e),
    }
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
    let use_cache = payload.mode.as_deref() != Some("all") && !payload.force.unwrap_or(false);
    let year = composite_year(&payload);
    let window = composite_window(&payload);
    let dem_cov = payload_source(&payload, "dem", "dem_cop_30");
    let landcover_cov = payload_source(&payload, "landcover", "esa_worldcover_2021");
    let optical_cov = payload_source(&payload, "optical", "s2_l2a");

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
    jobs::log(&job, "Provider: DE Africa WCS (anonymous) — STAC fallback");

    // A single-scene product is fetched one overpass at a time; a GeoMAD is an
    // annual median and takes the year's first day.
    // Only what the request named. A fetch that brings in the other two
    // coverages is a fetch that spent someone's bandwidth on data they did not
    // ask for, so nothing is added behind the request's back.
    let wanted = payload.layers.clone().unwrap_or_default();
    let wants_optical = wanted.iter().any(|layer| layer == "optical");

    let mut optical_stamp = Some(format!("{year}-01-01T00:00:00.000Z"));
    let mut optical_error: Option<String> = None;
    let mut chosen_scene: Option<StacItem> = None;
    // A fetch that did not ask for imagery does not choose an overpass either:
    // no search, no log line, no provider request.
    if wants_optical && optical_cov == "s2_l2a" {
        // An overpass the operator named is the overpass they get: no selection,
        // no surprise. Otherwise the clearest under the ceiling.
        let picked = match payload.date.as_deref() {
            Some(date) => match scene_on(&client, bbox, date).await {
                Ok(Some(scene)) => Ok(scene),
                Ok(None) => {
                    let near = nearest_dates(&client, bbox, date).await;
                    let hint = if near.is_empty() {
                        "leave the date empty and the clearest overpass in the season is used"
                            .to_string()
                    } else {
                        format!("the nearest overpasses are {}", near.join(", "))
                    };
                    Err(format!(
                        "no Sentinel-2 overpass on {date} over this AOI — {hint}"
                    ))
                }
                // The catalogue is down, not the acquisition: ask for the date
                // anyway rather than refuse a scene that probably exists.
                Err(e) => {
                    jobs::log(
                        &job,
                        format!("[scene] {date} named by the request; the catalogue could not confirm it ({e})"),
                    );
                    Ok(StacItem {
                        id: String::new(),
                        cloud: 0.0,
                        datetime: format!("{date}T00:00:00Z"),
                        assets: HashMap::new(),
                    })
                }
            },
            None => pick_scene(&client, bbox, year, &window, aoi.lat, payload.max_cloud).await,
        };
        match picked {
            Ok(scene) => {
                let date = scene.datetime[..10].to_string();
                let id = if scene.id.is_empty() {
                    "unnamed scene"
                } else {
                    scene.id.as_str()
                };
                jobs::log(
                    &job,
                    format!(
                        "[scene] Sentinel-2 L2A {id} {date} — {:.1}% cloud, one overpass, no compositing",
                        scene.cloud
                    ),
                );
                optical_stamp = Some(format!("{date}T00:00:00.000Z"));
                chosen_scene = Some(scene);
            }
            Err(e) => {
                jobs::log(&job, format!("[warn] no Sentinel-2 scene chosen: {e}"));
                optical_error = Some(e);
            }
        }
    }

    let mut specs: Vec<LayerSpec> = Vec::new();
    if wanted.iter().any(|layer| layer == "dem") {
        specs.push(LayerSpec {
            name: "dem".into(),
            coverage: dem_cov,
            stamp: None,
            bands: None,
        });
    }
    if wanted.iter().any(|layer| layer == "landcover") {
        specs.push(LayerSpec {
            name: "landcover".into(),
            coverage: landcover_cov,
            stamp: None,
            bands: None,
        });
    }
    if wants_optical {
        specs.push(LayerSpec {
            name: "optical".into(),
            coverage: optical_cov.clone(),
            stamp: optical_stamp,
            bands: Some(requested_fields(&optical_cov, payload.bands.as_deref())),
        });
    }

    let mut successes = 0u32;
    let mut failures: Vec<String> = Vec::new();
    if let Some(reason) = optical_error {
        specs.retain(|spec| spec.name != "optical");
        failures.push(format!("optical: {reason}"));
    }
    for spec in &specs {
        match fetch_one(
            &client, &ws, &job, spec, bbox, use_cache, year, &window, aoi.lat,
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

    if let Some(scene) = &chosen_scene {
        if !failures.iter().any(|line| line.starts_with("optical")) {
            let fields = requested_fields(&optical_cov, payload.bands.as_deref());
            let aoi_key = ws.aoi.read().expect("aoi lock").cache_key();
            let acquired = scene.datetime.get(..10).unwrap_or("").to_string();
            let folder = optical_dir(&ws.raw_dir(), &acquired);
            write_scene_manifest(&folder, scene, &optical_cov, &fields, &aoi_key, bbox);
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
#[cfg(test)]
mod tests {
    use super::*;

    fn spec(coverage: &str, stamp: Option<&str>, bands: Option<Vec<&str>>) -> LayerSpec {
        named("probe", coverage, stamp, bands)
    }

    /// The same, for a product whose own name decides the file it lands in.
    fn named(
        name: &str,
        coverage: &str,
        stamp: Option<&str>,
        bands: Option<Vec<&str>>,
    ) -> LayerSpec {
        LayerSpec {
            name: name.to_string(),
            coverage: coverage.to_string(),
            stamp: stamp.map(str::to_string),
            bands: bands.map(|list| list.into_iter().map(str::to_string).collect()),
        }
    }

    /// The bug this guards: a `Lat`/`Long` subset with no CRS named is a subset
    /// in axes the coverage does not have, and DE Africa answers every coverage
    /// with `InvalidSubsetting: The requested spatio-temporal subsets return no
    /// data` — which reads like an empty AOI rather than a malformed request.
    /// Sent with `subsettingCrs`, the same bbox answers with a GeoTIFF.
    #[test]
    fn every_wcs_request_names_the_crs_its_subsets_are_in() {
        let url = wcs_url(
            &spec("gm_s2_annual", Some("2023-01-01T00:00:00.000Z"), None),
            [29.844382, -19.497021, 29.856462, -19.488884],
        );

        assert!(
            url.contains("subsettingCrs=http://www.opengis.net/def/crs/EPSG/0/4326"),
            "{url}"
        );
        // Latitude is y: the southern bound comes first.
        assert!(url.contains("subset=Lat(-19.497021,-19.488884)"), "{url}");
        assert!(url.contains("subset=Long(29.844382,29.856462)"), "{url}");
        assert!(url.contains("coverageid=gm_s2_annual"), "{url}");
        assert!(url.contains("format=image/geotiff"), "{url}");
    }

    /// A coverage with no time axis gets no time subset: asking a static product
    /// for a date is the other half of the same `InvalidSubsetting` answer.
    #[test]
    fn a_coverageless_stamp_sends_no_time_subset() {
        let url = wcs_url(
            &spec("wofs_ls_summary_alltime", None, None),
            [0.0, 0.0, 1.0, 1.0],
        );
        assert!(!url.contains("subset=time"), "{url}");
        assert!(url.contains("subsettingCrs="), "{url}");
    }

    /// One file per field, named by the field — and a product with a single
    /// field keeps its own name, so `crop_mask` lands as `crop_mask.tif` rather
    /// than `crop_mask_mask.tif`.
    #[test]
    fn a_field_lands_under_the_name_the_product_gives_it() {
        let optical = named("optical", "gm_s2_annual", None, Some(vec!["nir", "red"]));
        assert_eq!(band_output_name(&optical, "nir"), "optical_nir.tif");

        // One field is still a field: a narrowed request must not land in
        // `optical.tif`, which no index would ever look for.
        let narrowed = named("optical", "s2_l2a", None, Some(vec!["green"]));
        assert_eq!(band_output_name(&narrowed, "green"), "optical_green.tif");

        let fcls = named(
            "fc_ls_2023",
            "fc_ls_summary_annual",
            None,
            Some(vec!["pv_pc_50", "npv_pc_50", "bs_pc_50"]),
        );
        assert_eq!(
            band_output_name(&fcls, "pv_pc_50"),
            "fc_ls_2023_pv_pc_50.tif"
        );

        // A whole product keeps its name.
        let whole = named("landcover", "esa_worldcover_2021", None, None);
        assert_eq!(band_output_name(&whole, "map"), "landcover.tif");
    }

    /// A banded product is cached only when every field it names is readable:
    /// one missing field is a product that has to be fetched again.
    #[test]
    fn a_banded_product_is_cached_only_when_every_field_is_readable() {
        let root = std::env::temp_dir().join(format!("fetch-cache-{}", std::process::id()));
        std::fs::create_dir_all(&root).expect("scratch");
        let alos = named("alos", "alos_palsar_mosaic", None, Some(vec!["hh", "hv"]));

        assert!(!is_cached(&root, &alos, "aoi"), "nothing fetched yet");
        crate::raster::write_geotiff_f32(&root.join("alos_hh.tif"), 2, 2, &[1.0; 4], None)
            .expect("write hh");
        assert!(
            !is_cached(&root, &alos, "aoi"),
            "one field is not the product"
        );
        crate::raster::write_geotiff_f32(&root.join("alos_hv.tif"), 2, 2, &[1.0; 4], None)
            .expect("write hv");
        assert!(is_cached(&root, &alos, "aoi"), "both fields are here");
        std::fs::remove_dir_all(&root).ok();
    }

    /// Bands ride as a range subset, comma-escaped — an unescaped comma ends the
    /// parameter and the server reads the rest as a new one.
    fn payload(layers: Option<Vec<&str>>) -> FetchPayload {
        FetchPayload {
            mode: None,
            force: None,
            sources: None,
            composite: None,
            layers: layers.map(|list| list.into_iter().map(str::to_string).collect()),
            date: None,
            max_cloud: None,
            bands: None,
        }
    }

    /// The bug this guards: a request that names nothing used to fetch every
    /// coverage the engine knows, so asking for imagery brought terrain and
    /// land cover along with it.
    #[test]
    fn a_fetch_must_name_the_layers_it_wants() {
        let error = validate(&payload(None)).expect_err("no layers named");
        assert!(error.contains("dem, landcover, optical"), "{error}");

        let error = validate(&payload(Some(vec![]))).expect_err("an empty list names nothing");
        assert!(error.contains("at least one layer"), "{error}");

        assert!(validate(&payload(Some(vec!["optical"]))).is_ok());
        assert!(validate(&payload(Some(vec!["dem", "optical"]))).is_ok());
    }

    #[test]
    fn an_unknown_layer_is_refused_rather_than_ignored() {
        let error = validate(&payload(Some(vec!["alos"]))).expect_err("alos is not fetched");
        assert!(error.contains("'alos' is not a layer"), "{error}");
        assert!(error.contains("dem, landcover, optical"), "{error}");
    }

    #[test]
    fn the_optical_options_are_checked_before_a_job_starts() {
        let mut request = payload(Some(vec!["optical"]));
        request.date = Some("28/10/2023".to_string());
        assert!(validate(&request)
            .expect_err("not a date")
            .contains("YYYY-MM-DD"));

        let mut request = payload(Some(vec!["optical"]));
        request.date = Some("2023-10-28".to_string());
        assert!(validate(&request).is_ok());

        let mut request = payload(Some(vec!["optical"]));
        request.max_cloud = Some(140.0);
        assert!(validate(&request)
            .expect_err("a percentage")
            .contains("between 0 and 100"));

        let mut request = payload(Some(vec!["optical"]));
        request.bands = Some(vec!["thermal".to_string()]);
        assert!(validate(&request)
            .expect_err("no such field")
            .contains("not a Sentinel-2 field"));

        // A composite has already removed what a mask would mark.
        let mut request = payload(Some(vec!["optical"]));
        request.bands = Some(vec!["mask".to_string()]);
        request.sources = Some(Map::from_iter([(
            "optical".to_string(),
            Value::String("gm_s2_annual".to_string()),
        )]));
        assert!(validate(&request)
            .expect_err("no mask")
            .contains("a composite has none"));

        // Options that describe the imagery cannot ride on a fetch without it.
        let mut request = payload(Some(vec!["dem"]));
        request.date = Some("2023-10-28".to_string());
        assert!(validate(&request)
            .expect_err("dem has no overpass")
            .contains("only the optical layer"));
    }

    /// What the operator ticked is what is asked for, in the product's own
    /// order, and nothing else comes with it.
    #[test]
    fn a_band_subset_keeps_the_products_order_and_its_own_fields() {
        assert_eq!(
            requested_fields("s2_l2a", Some(&["nir".to_string(), "red".to_string()])),
            ["red", "nir"]
        );
        assert_eq!(
            requested_fields("s2_l2a", None),
            ["blue", "green", "red", "nir", "swir_1", "swir_2", "mask"]
        );
        assert_eq!(
            requested_fields("gm_s2_annual", Some(&["mask".to_string()])),
            Vec::<String>::new(),
            "a composite has no mask to ask for"
        );
    }

    /// The row a picker shows: when it flew, how cloudy, and which scene.
    #[test]
    fn a_scene_row_reads_as_the_picker_shows_it() {
        let scene = StacItem {
            id: "S2B_35KQU_20230605_0_L2A".to_string(),
            cloud: 3.25,
            datetime: "2023-06-05T08:15:36.874000Z".to_string(),
            assets: HashMap::new(),
        };
        let row = scene_row(&scene);
        assert_eq!(row["date"], json!("2023-06-05"));
        assert_eq!(row["datetime"], json!("2023-06-05T08:15:36.874000Z"));
        assert_eq!(row["cloud_cover_percent"], json!(3.25));
        assert_eq!(row["id"], json!("S2B_35KQU_20230605_0_L2A"));
    }

    /// A single scene is fetched by field: six bands plus the provider's own
    /// mask, which is the only thing that says which pixels are cloud. A
    /// composite needs neither, and asking for `mask` there would 404.
    #[test]
    fn an_optical_scene_carries_its_mask_and_a_composite_does_not() {
        let scene = optical_fields("s2_l2a");
        assert_eq!(
            scene,
            ["blue", "green", "red", "nir", "swir_1", "swir_2", "mask"]
        );

        let composite = optical_fields("gm_s2_annual");
        assert_eq!(
            composite,
            ["blue", "green", "red", "nir", "swir_1", "swir_2"]
        );
    }

    /// The bug this guards: two overpass dates share one set of file names, so
    /// a date-blind cache hands back the previous scene's pixels while the
    /// provenance claims the new one.
    #[test]
    fn a_dated_scene_is_cached_only_for_the_date_its_sidecars_name() {
        let root = std::env::temp_dir().join(format!("fetch-scene-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("scratch");
        let first = named(
            "optical",
            "s2_l2a",
            Some("2023-10-28T00:00:00.000Z"),
            Some(vec!["red"]),
        );
        let later = named(
            "optical",
            "s2_l2a",
            Some("2024-02-11T00:00:00.000Z"),
            Some(vec!["red"]),
        );

        let out = band_output(&root, &first, "red");
        crate::raster::write_geotiff_f32(&out, 2, 2, &[1.0; 4], None).expect("write red");
        assert!(!is_cached(&root, &first, "aoi"), "no provenance yet");

        std::fs::write(
            band_sidecar(&root, &first, "red"),
            format!("{} red", wanted_provenance(&first, "aoi")),
        )
        .expect("sidecar");
        assert!(is_cached(&root, &first, "aoi"), "the scene it holds");
        assert!(
            !is_cached(&root, &later, "aoi"),
            "a different overpass refetches"
        );
        // The same scene over a different extent is a different file too.
        assert!(
            !is_cached(&root, &first, "another-aoi"),
            "a moved target refetches"
        );

        std::fs::remove_dir_all(&root).ok();
    }

    /// Imagery is arranged the way it is taken: the overpass date for a scene,
    /// the year and window for a composite, and one folder per static coverage.
    #[test]
    fn a_product_lands_in_the_folder_its_acquisition_names() {
        let scene = named("optical", "s2_l2a", Some("2023-06-05T00:00:00.000Z"), None);
        assert_eq!(
            product_folder(&scene, 2023, "annual"),
            "sentinel-2/2023-06-05"
        );

        let composite = named(
            "optical",
            "gm_s2_annual",
            Some("2023-01-01T00:00:00.000Z"),
            None,
        );
        assert_eq!(
            product_folder(&composite, 2023, "annual"),
            "sentinel-2/2023-annual"
        );
        assert_eq!(
            product_folder(&composite, 2024, "dry_season"),
            "sentinel-2/2024-dry_season"
        );

        let dem = named("dem", "dem_cop_30", None, None);
        assert_eq!(product_folder(&dem, 2023, "annual"), "dem");
        let cover = named("landcover", "esa_worldcover_2021", None, None);
        assert_eq!(product_folder(&cover, 2023, "annual"), "landcover");
    }

    /// The cache is checked where the fetch writes: a second run reads the
    /// folder of that acquisition, not a flat file left by an older one.
    #[test]
    fn a_cache_hit_is_looked_for_in_the_acquisition_folder() {
        let raw = std::env::temp_dir().join(format!(
            "engine-fetch-cache-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&raw);
        let scene = named(
            "optical",
            "s2_l2a",
            Some("2023-06-05T00:00:00.000Z"),
            Some(vec!["nir", "red"]),
        );
        // A flat band from an older engine must not read as this scene.
        std::fs::create_dir_all(&raw).expect("raw");
        crate::raster::write_geotiff_f32(&raw.join("optical_nir.tif"), 2, 2, &[1.0; 4], None)
            .expect("flat");
        assert!(!is_cached(&raw, &scene, "abc123"));

        let dir = product_dir(&raw, &scene, 2023, "annual");
        for band in ["nir", "red"] {
            crate::raster::write_geotiff_f32(
                &band_output(&dir, &scene, band),
                2,
                2,
                &[1.0; 4],
                None,
            )
            .expect("band");
            std::fs::write(
                band_sidecar(&dir, &scene, band),
                format!("{} {band}", wanted_provenance(&scene, "abc123")),
            )
            .expect("sidecar");
        }
        assert!(is_cached(&dir, &scene, "abc123"));
        // A different target is a different file.
        assert!(!is_cached(&dir, &scene, "other"));

        std::fs::remove_dir_all(&raw).ok();
    }

    #[test]
    fn bands_ride_as_one_escaped_range_subset() {
        let url = wcs_url(
            &spec(
                "gm_s2_annual",
                None,
                Some(vec!["blue", "green", "red", "nir"]),
            ),
            [0.0, 0.0, 1.0, 1.0],
        );
        assert!(
            url.contains("rangesubset=blue%2Cgreen%2Cred%2Cnir"),
            "{url}"
        );
    }

    /// A scene is two round-trip waits, not six: the bands are cut into batches
    /// of three, and a narrowed request that fits in one batch does not wait for
    /// a second.
    #[test]
    fn a_six_band_scene_is_fetched_in_two_batches_of_three() {
        let bands: Vec<String> = OPTICAL_BANDS.iter().map(|band| band.to_string()).collect();
        let batches = field_batches(&bands, FIELD_CONCURRENCY);
        assert_eq!(
            batches.iter().map(|batch| batch.len()).collect::<Vec<_>>(),
            [3, 3]
        );
        // Cut from the product's order, so what a batch holds is the same on
        // every run — the log names the fields in that order.
        assert_eq!(batches[0].to_vec(), ["blue", "green", "red"]);
        assert_eq!(batches[1].to_vec(), ["nir", "swir_1", "swir_2"]);

        // A whole scene carries the provider's mask as a seventh request, which
        // is a third wait and not a seventh.
        let scene: Vec<String> = OPTICAL_FIELDS.iter().map(|band| band.to_string()).collect();
        let batches = field_batches(&scene, FIELD_CONCURRENCY);
        assert_eq!(
            batches.iter().map(|batch| batch.len()).collect::<Vec<_>>(),
            [3, 3, 1]
        );
        assert_eq!(batches[2].to_vec(), [OPTICAL_MASK]);

        let two = vec!["red".to_string(), "nir".to_string()];
        let batches = field_batches(&two, FIELD_CONCURRENCY);
        assert_eq!(batches.len(), 1, "two fields fit in one batch");
        assert_eq!(batches[0].to_vec(), two);

        // Neither edge may panic a fetch that is already running: no fields is
        // no batch, and a limit of zero falls back to one field at a time.
        assert!(field_batches(&[], FIELD_CONCURRENCY).is_empty());
        assert_eq!(field_batches(&scene, 0).len(), OPTICAL_FIELDS.len());
    }

    /// The reason the batch is worth fetching concurrently: one field the
    /// provider refuses is still one field lost. Its batch-mates land, all six
    /// are attempted, the outcomes come back in the product's order however the
    /// network finished them, and no batch puts more than the limit in flight.
    #[tokio::test]
    async fn a_failed_field_does_not_take_its_batch_with_it() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let fields: Vec<String> = OPTICAL_FIELDS
            .iter()
            .filter(|band| **band != OPTICAL_MASK)
            .map(|band| band.to_string())
            .collect();
        let attempted = Arc::new(AtomicUsize::new(0));
        let in_flight = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));

        let (count, live, high) = (attempted.clone(), in_flight.clone(), peak.clone());
        let outcomes = fetch_fields(&fields, FIELD_CONCURRENCY, move |band: String| {
            let (count, live, high) = (count.clone(), live.clone(), high.clone());
            async move {
                count.fetch_add(1, Ordering::SeqCst);
                let now = live.fetch_add(1, Ordering::SeqCst) + 1;
                high.fetch_max(now, Ordering::SeqCst);
                if band == "blue" {
                    // The first field of the first batch answers last: an
                    // outcome list in completion order would not read the same
                    // twice.
                    tokio::task::yield_now().await;
                }
                live.fetch_sub(1, Ordering::SeqCst);
                if band == "green" {
                    return Err("HTTP 400: rangesubset names no such range".to_string());
                }
                Ok(())
            }
        })
        .await;

        assert_eq!(
            attempted.load(Ordering::SeqCst),
            6,
            "a failed field stops nothing"
        );
        assert!(
            peak.load(Ordering::SeqCst) <= FIELD_CONCURRENCY,
            "{} requests were in flight at once",
            peak.load(Ordering::SeqCst)
        );
        let order: Vec<&str> = outcomes.iter().map(|(band, _)| band.as_str()).collect();
        assert_eq!(order, ["blue", "green", "red", "nir", "swir_1", "swir_2"]);
        let failed: Vec<&str> = outcomes
            .iter()
            .filter(|(_, outcome)| outcome.is_err())
            .map(|(band, _)| band.as_str())
            .collect();
        assert_eq!(failed, ["green"], "one field, not the batch");
        // The caller quotes the provider's own words in the warning line.
        assert!(outcomes[1]
            .1
            .as_ref()
            .expect_err("green failed")
            .contains("names no such range"));
    }
}
