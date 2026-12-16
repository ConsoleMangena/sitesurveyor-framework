//! The file manager: the workspace's folders, and the files a survey wrote.
//!
//! Everything here is a filesystem operation inside one root, named by the
//! client as a relative path (see `workspace::resolve`). Two rules the UI
//! depends on: creating a text file never overwrites one, and saving one never
//! creates one — so a mistyped name is refused instead of replacing a file.

use std::path::Path as FsPath;
use std::sync::Arc;

use axum::body::{Body, Bytes};
use axum::extract::{Extension, Multipart, Path as AxumPath, Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use super::ApiError;
use crate::state::{AppState, WorkspaceId, WorkspaceState};

fn ws_for(state: &Arc<AppState>, ws_id: &WorkspaceId) -> Result<Arc<WorkspaceState>, ApiError> {
    state
        .workspace(&ws_id.0)
        .map_err(|e| ApiError::internal(e.to_string()))
}
use crate::workspace;

/// Text files the editor will open. A survey writes CSV and GeoJSON too, so the
/// cap is generous; it is there to stop a raster being read into a string.
const MAX_TEXT_BYTES: u64 = 8 * 1024 * 1024;

fn content_type(name: &str) -> &'static str {
    let extension = FsPath::new(name)
        .extension()
        .and_then(|raw| raw.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "json" | "geojson" => "application/json",
        "csv" => "text/csv",
        "txt" | "md" => "text/plain; charset=utf-8",
        "tif" | "tiff" => "image/tiff",
        "kml" => "application/vnd.google-earth.kml+xml",
        "kmz" => "application/vnd.google-earth.kmz",
        _ => "application/octet-stream",
    }
}

#[derive(Debug, Deserialize)]
pub struct DirectoryQuery {
    #[serde(default)]
    dir: Option<String>,
}

/// `/files?dir=out|raw` — the files in one engine folder.
pub async fn list(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<DirectoryQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let name = query.dir.unwrap_or_else(|| "out".to_string());
    let directory = ws
        .named_dir(&name)
        .ok_or_else(|| ApiError::bad_request(format!("'{name}' is not an engine folder")))?;
    Ok(Json(json!(workspace::artifacts(&directory))))
}

/// `/files/:name?dir=out|raw` — one file, as bytes.
pub async fn download(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    AxumPath(name): AxumPath<String>,
    Query(query): Query<DirectoryQuery>,
) -> Result<Response, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    // Axum's Path extractor already percent-decoded `name` once.

    let directory = query.dir.unwrap_or_else(|| "out".to_string());
    let root = ws
        .named_dir(&directory)
        .ok_or_else(|| ApiError::bad_request(format!("'{directory}' is not an engine folder")))?;
    let path = workspace::resolve(&root, &name)?;
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|error| ApiError::not_found(format!("no file '{name}': {error}")))?;

    let mut response = (StatusCode::OK, Body::from(bytes)).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(content_type(&name)),
    );
    Ok(response)
}

#[derive(Debug, Deserialize)]
pub struct PathQuery {
    #[serde(default)]
    path: String,
    #[serde(default)]
    recursive: bool,
}

/// `/ws?path=` — one folder of the workspace.
pub async fn ws_listing(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<PathQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let listing = workspace::listing(&ws.root, &query.path)?;
    Ok(Json(json!(listing)))
}

/// `DELETE /ws?path=&recursive=` — remove a file, or a folder when allowed.
pub async fn ws_delete(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<PathQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    if query.path.trim().is_empty() {
        return Err(ApiError::bad_request(
            "the workspace root cannot be deleted",
        ));
    }
    let path = workspace::resolve(&ws.root, &query.path)?;
    let meta = std::fs::symlink_metadata(&path)
        .map_err(|error| ApiError::not_found(format!("no entry '{}': {error}", query.path)))?;

    let removed = if meta.is_dir() {
        if !query.recursive {
            std::fs::remove_dir(&path).map_err(|error| {
                ApiError::bad_request(format!("'{}' is not empty: {error}", query.path))
            })?;
            "dir"
        } else {
            std::fs::remove_dir_all(&path).map_err(ApiError::internal)?;
            "tree"
        }
    } else {
        std::fs::remove_file(&path).map_err(ApiError::internal)?;
        "file"
    };
    Ok(Json(json!({ "removed": query.path, "kind": removed })))
}

#[derive(Debug, Deserialize)]
pub struct FolderPayload {
    path: String,
}

/// `POST /ws/folder` — make a folder, parents included.
pub async fn ws_folder(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<FolderPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let path = workspace::resolve(&ws.root, &payload.path)?;
    std::fs::create_dir_all(&path).map_err(ApiError::internal)?;
    Ok(Json(json!({ "path": payload.path })))
}

#[derive(Debug, Deserialize)]
pub struct RenamePayload {
    path: String,
    name: String,
}

/// A rename may only land on one plain file name, so the answer is the name
/// itself or the reason it is not one.
///
/// The path rules are the obvious ones; the rest are Windows', because the
/// installers ship there: `:` opens an NTFS alternate data stream, so
/// `note.txt:stream` writes bytes beside the file that the manager can never
/// list, open or delete, and a reserved device name is not a file at all —
/// renaming onto `CON` reaches a console, not the folder.
fn plain_name(name: &str) -> Result<&str, ApiError> {
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err(ApiError::bad_request("a name is one file name, not a path"));
    }
    // NUL and its neighbours end the name at the syscall boundary, so `a\0b`
    // would be stored as `a` and then never resolve by the name it was given.
    if name.contains(':') || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request(
            "a name cannot carry ':' or a control character",
        ));
    }
    if is_reserved_device(name) {
        return Err(ApiError::bad_request(format!(
            "'{name}' is a Windows device name, not a file name"
        )));
    }
    Ok(name)
}

/// Windows reserves `CON`, `PRN`, `AUX`, `NUL` and `COM1`-`COM9`, `LPT1`-
/// `LPT9` whatever the extension and the case (`NUL.csv` is the null device
/// too), so the check runs on the stem. `COM0` and `COM10` are ordinary files
/// and stay allowed.
fn is_reserved_device(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// `POST /ws/rename` — rename in place.
pub async fn ws_rename(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<RenamePayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let name = plain_name(payload.name.trim())?;
    let from = workspace::resolve(&ws.root, &payload.path)?;
    let to = from
        .parent()
        .ok_or_else(|| ApiError::bad_request("the workspace root cannot be renamed"))?
        .join(name);
    if to.exists() {
        return Err(ApiError::bad_request(format!("'{name}' already exists")));
    }
    std::fs::rename(&from, &to).map_err(ApiError::internal)?;
    Ok(Json(json!({
        "path": workspace::relative(&ws.root, &to),
    })))
}

#[derive(Debug, Deserialize)]
pub struct TransferPayload {
    path: String,
    to: String,
}

fn copy_tree(from: &FsPath, to: &FsPath) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir_all(to)?;
        for item in std::fs::read_dir(from)?.flatten() {
            copy_tree(&item.path(), &to.join(item.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// `POST /ws/move` — move an entry into another folder, keeping its name.
pub async fn ws_move(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<TransferPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let root = &ws.root;
    let from = workspace::resolve(root, &payload.path)?;
    let into = workspace::resolve(root, &payload.to)?;
    let name = from
        .file_name()
        .ok_or_else(|| ApiError::bad_request("the workspace root cannot be moved"))?;
    if !into.is_dir() {
        return Err(ApiError::bad_request(format!(
            "'{}' is not a folder",
            payload.to
        )));
    }
    let to = into.join(name);
    if to.exists() {
        return Err(ApiError::bad_request(format!(
            "'{}' already holds '{}'",
            payload.to,
            name.to_string_lossy()
        )));
    }
    std::fs::rename(&from, &to).map_err(ApiError::internal)?;
    Ok(Json(json!({ "path": workspace::relative(root, &to) })))
}

/// `POST /ws/copy` — copy a file, or a folder with its tree.
pub async fn ws_copy(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<TransferPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let root = &ws.root;
    let from = workspace::resolve(root, &payload.path)?;
    let into = workspace::resolve(root, &payload.to)?;
    let name = from
        .file_name()
        .ok_or_else(|| ApiError::bad_request("the workspace root cannot be copied"))?;
    if !into.is_dir() {
        return Err(ApiError::bad_request(format!(
            "'{}' is not a folder",
            payload.to
        )));
    }
    let to = into.join(name);
    if to.exists() {
        return Err(ApiError::bad_request(format!(
            "'{}' already holds '{}'",
            payload.to,
            name.to_string_lossy()
        )));
    }
    copy_tree(&from, &to).map_err(ApiError::internal)?;
    Ok(Json(json!({ "path": workspace::relative(root, &to) })))
}

/// Uploads are capped: the engine runs in a memory-capped container, so a
/// whole-file read must never be allowed to OOM it.
pub(crate) const MAX_UPLOAD_BYTES: u64 = 512 * 1024 * 1024;

pub(crate) fn reject_oversized(headers: &axum::http::HeaderMap) -> Result<(), ApiError> {
    if let Some(len) = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
    {
        if len > MAX_UPLOAD_BYTES {
            return Err(ApiError::too_large(format!(
                "the upload declares {len} bytes; the engine accepts up to {MAX_UPLOAD_BYTES}"
            )));
        }
    }
    Ok(())
}

/// Read a multipart field with a hard byte cap, so a lying Content-Length
/// cannot buffer the whole file in memory.
pub(crate) async fn read_capped(
    mut field: axum::extract::multipart::Field<'_>,
) -> Result<Bytes, ApiError> {
    let mut buffer = Vec::new();
    while let Some(chunk) = field
        .chunk()
        .await
        .map_err(|error| ApiError::bad_request(format!("the upload did not arrive: {error}")))?
    {
        buffer.extend_from_slice(&chunk);
        if buffer.len() as u64 > MAX_UPLOAD_BYTES {
            return Err(ApiError::too_large(format!(
                "the upload exceeded {MAX_UPLOAD_BYTES} bytes"
            )));
        }
    }
    Ok(buffer.into())
}

/// `POST /ws/upload?path=<folder>` — a browser upload into that folder.
pub async fn ws_upload(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<PathQuery>,
    headers: axum::http::HeaderMap,
    mut multipart: Multipart,
) -> Result<Json<Value>, ApiError> {
    reject_oversized(&headers)?;
    let ws = ws_for(&state, &ws_id)?;
    let folder = workspace::resolve(&ws.root, &query.path)?;
    if !folder.is_dir() {
        return Err(ApiError::bad_request(format!(
            "'{}' is not a folder",
            query.path
        )));
    }

    let field = multipart
        .next_field()
        .await
        .map_err(|error| ApiError::bad_request(format!("the upload did not parse: {error}")))?
        .ok_or_else(|| ApiError::bad_request("the upload carried no file"))?;

    let submitted = field
        .file_name()
        .map(str::to_string)
        .unwrap_or_else(|| "upload.bin".to_string());
    let name = FsPath::new(&submitted)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "upload.bin".to_string());
    let bytes = read_capped(field).await?;

    let target = folder.join(&name);
    if target.exists() {
        return Err(ApiError::bad_request(format!("'{name}' already exists")));
    }
    std::fs::write(&target, &bytes).map_err(ApiError::internal)?;
    Ok(Json(json!({
        "name": name,
        "path": workspace::relative(&ws.root, &target),
        "bytes": bytes.len(),
    })))
}

/// `GET /ws/text?path=` — a text file, for the editor and the preview pane.
pub async fn ws_text(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<PathQuery>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let path = workspace::resolve(&ws.root, &query.path)?;
    let meta = std::fs::metadata(&path)
        .map_err(|error| ApiError::not_found(format!("no file '{}': {error}", query.path)))?;
    if meta.len() > MAX_TEXT_BYTES {
        return Err(ApiError::bad_request(format!(
            "'{}' is {} bytes; the editor opens files up to {}",
            query.path,
            meta.len(),
            MAX_TEXT_BYTES
        )));
    }
    let text = std::fs::read_to_string(&path)
        .map_err(|error| ApiError::bad_request(format!("'{}' is not text: {error}", query.path)))?;
    Ok(Json(json!({
        "path": query.path,
        "text": text,
        "size_bytes": meta.len(),
    })))
}

#[derive(Debug, Deserialize)]
pub struct TextPayload {
    path: String,
    #[serde(default)]
    text: String,
}

/// `POST /ws/text` — create a text file, never over one.
pub async fn ws_create_text(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<TextPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let path = workspace::resolve(&ws.root, &payload.path)?;
    if path.exists() {
        return Err(ApiError::bad_request(format!(
            "'{}' already exists",
            payload.path
        )));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(ApiError::internal)?;
    }
    std::fs::write(&path, &payload.text).map_err(ApiError::internal)?;
    Ok(Json(
        json!({ "path": payload.path, "bytes": payload.text.len() }),
    ))
}

/// `PUT /ws/text` — save a file that is already there.
pub async fn ws_save_text(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<TextPayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let path = workspace::resolve(&ws.root, &payload.path)?;
    if !path.is_file() {
        return Err(ApiError::not_found(format!(
            "'{}' does not exist; create it first",
            payload.path
        )));
    }
    std::fs::write(&path, &payload.text).map_err(ApiError::internal)?;
    Ok(Json(
        json!({ "path": payload.path, "bytes": payload.text.len() }),
    ))
}

/// `GET /ws/download?path=` — one workspace file, as bytes (the preview
/// pane's image and the manager's download link both land here).
pub async fn ws_download(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Query(query): Query<PathQuery>,
) -> Result<Response, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let path = workspace::resolve(&ws.root, &query.path)?;
    if !path.is_file() {
        return Err(ApiError::not_found(format!("no file '{}'", query.path)));
    }
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|error| ApiError::not_found(format!("no file '{}': {error}", query.path)))?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut response = (StatusCode::OK, Body::from(bytes)).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(content_type(&query.path)),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("inline; filename=\"{name}\""))
            .unwrap_or_else(|_| HeaderValue::from_static("inline")),
    );
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// axum refuses any body over 2 MB unless a route lifts the cap. Both
    /// upload routes lift it (see `api::upload_routes`) to this very number,
    /// so a ceiling that fell to or under the default would type-check, pass
    /// review, and then refuse every real GeoTIFF inside axum. It is written
    /// as a constant assertion because the comparison is between two
    /// constants — inside a `#[test]` clippy reads that as a dead check and
    /// fails the build, which is the same gate one step earlier.
    const _: () = assert!(
        MAX_UPLOAD_BYTES > 2_097_152,
        "MAX_UPLOAD_BYTES must stay above axum's 2 MB default"
    );

    fn declaring(bytes: u64) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            header::CONTENT_LENGTH,
            HeaderValue::from_str(&bytes.to_string()).expect("a length"),
        );
        headers
    }

    /// Three megabytes is a small GeoTIFF and past axum's 2 MB default: the
    /// engine's own ceiling must not be the thing that refuses it.
    #[test]
    fn the_engine_takes_a_body_past_axums_default() {
        let three_megabytes = 3 * 1024 * 1024;
        assert!(reject_oversized(&declaring(three_megabytes)).is_ok());
    }

    /// The engine's own ceiling, and its own wording. The wider axum limit on
    /// the upload routes is sized to reach this check first, so a request that
    /// declares too much is refused with a sentence explaining what the engine
    /// accepts — not with axum's bare "Failed to buffer the request body".
    #[tokio::test]
    async fn an_upload_that_declares_too_much_is_the_engines_413() {
        assert!(reject_oversized(&declaring(MAX_UPLOAD_BYTES)).is_ok());
        assert!(reject_oversized(&axum::http::HeaderMap::new()).is_ok());

        let refusal = reject_oversized(&declaring(MAX_UPLOAD_BYTES + 1))
            .expect_err("one byte past the ceiling")
            .into_response();
        assert_eq!(refusal.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let body = axum::body::to_bytes(refusal.into_body(), 4096)
            .await
            .expect("the refusal body");
        let detail = String::from_utf8_lossy(&body);
        assert!(
            detail.contains("the engine accepts up to"),
            "the message must be the engine's own: {detail}"
        );
    }

    /// The bug this pins: `/ws/upload` was capped at axum's 2 MB default while
    /// `reject_oversized` advertised 512 MB, so a real upload died inside axum
    /// before a handler saw it. 3 MB is small enough to build here and over the
    /// default, so the day the limit goes missing this test answers 413.
    /// `/layers/upload` shares the one sub-router, so it is covered by
    /// construction; this drives the file route, which needs no GeoTIFF.
    #[tokio::test]
    async fn an_upload_past_axums_default_reaches_the_handler() {
        let root = std::env::temp_dir().join(format!(
            "engine-upload-{}-{:?}",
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
        let app = crate::api::router(state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve");
        });
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::new();

        // Merging the upload router into `guarded` must not have put the wide
        // limit in front of the guard.
        let anonymous = client
            .post(format!("{base}/ws/upload?path=outputs"))
            .body("whatever the body is")
            .send()
            .await
            .expect("anonymous upload");
        assert_eq!(
            anonymous.status().as_u16(),
            401,
            "the upload routes stay behind require_token"
        );

        let boundary = "upload-boundary";
        let payload = "a".repeat(3 * 1024 * 1024);
        let body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"big.txt\"\r\nContent-Type: text/plain\r\n\r\n{payload}\r\n--{boundary}--\r\n"
        );
        let uploaded: Value = client
            .post(format!("{base}/ws/upload?path=outputs"))
            .bearer_auth("test-token")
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
        assert_eq!(uploaded["name"], json!("big.txt"));
        assert_eq!(uploaded["bytes"], json!(payload.len()));

        // And the wider limit stayed on those two routes: a JSON route still
        // refuses three megabytes. It refuses either with a 413 or, while the
        // client is still writing, by hanging up on the rest of the body —
        // both mean the route stopped reading at axum's 2 MB cap. A 200 here
        // would mean the wider limit had leaked onto every route.
        let refused = client
            .post(format!("{base}/ws/text"))
            .bearer_auth("test-token")
            .json(&json!({ "path": "outputs/wide.txt", "text": "b".repeat(3 * 1024 * 1024) }))
            .send()
            .await;
        match refused {
            Ok(response) => assert_eq!(
                response.status().as_u16(),
                413,
                "a JSON route keeps axum's 2 MB cap"
            ),
            Err(error) => assert!(
                error.is_request(),
                "the route stopped reading the body early instead of buffering it: {error}"
            ),
        }

        server.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    /// How a client encodes a nested relative path: one path segment, with `/`
    /// sent as `%2F` so the router never splits it.
    fn urlencode(path: &str) -> String {
        path.replace('/', "%2F")
    }

    /// A fetched product is filed under its product and acquisition
    /// (`data/raw/sentinel-2/2023-06-05/optical_red.tif`), so the panel has to
    /// be able to list it and the download route has to serve it by the nested
    /// relative path the listing reported — one segment, percent-encoded, which
    /// axum decodes after matching.
    #[tokio::test]
    async fn a_filed_fetch_is_listed_and_downloaded_by_its_relative_path() {
        let root = std::env::temp_dir().join(format!(
            "engine-files-nested-{}-{:?}",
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
        let app = crate::api::router(state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.expect("serve");
        });
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::new();

        let scene = root.join("data/raw/sentinel-2/2023-06-05");
        std::fs::create_dir_all(&scene).expect("scene folder");
        std::fs::write(scene.join("optical_red.tif"), b"band bytes").expect("band");
        std::fs::write(scene.join("scene.json"), b"{}").expect("manifest");

        let listed: Value = client
            .get(format!("{base}/files?dir=raw"))
            .bearer_auth("test-token")
            .send()
            .await
            .expect("list")
            .json()
            .await
            .expect("list json");
        let rows = listed.as_array().expect("rows");
        let band = rows
            .iter()
            .find(|row| row["name"] == json!("optical_red.tif"))
            .expect("the band is listed");
        assert_eq!(band["path"], json!("sentinel-2/2023-06-05/optical_red.tif"));
        assert_eq!(band["folder"], json!("sentinel-2/2023-06-05"));
        assert_eq!(band["kind"], json!("raster"));

        let path = band["path"].as_str().expect("path");
        let downloaded = client
            .get(format!("{base}/files/{}?dir=raw", urlencode(path)))
            .bearer_auth("test-token")
            .send()
            .await
            .expect("download");
        assert_eq!(downloaded.status().as_u16(), 200, "{}", downloaded.status());
        assert_eq!(
            downloaded.bytes().await.expect("bytes").as_ref(),
            b"band bytes"
        );

        server.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_plain_name_is_one_file_name() {
        assert_eq!(plain_name("site.tif").expect("a name"), "site.tif");
        assert_eq!(plain_name("no extension").expect("a name"), "no extension");
        assert_eq!(plain_name("CONSOLE.log").expect("a name"), "CONSOLE.log");
        assert_eq!(plain_name("COM10.csv").expect("a name"), "COM10.csv");
        assert_eq!(plain_name("COM0").expect("a name"), "COM0");
    }

    #[test]
    fn a_path_is_never_a_name() {
        for name in [
            "",
            ".",
            "..",
            "outputs/site.tif",
            r"..\secrets.env",
            "a/../b",
        ] {
            assert!(plain_name(name).is_err(), "{name:?} is a path");
        }
    }

    /// `note.txt:stream` is not a file with a colon in it: on Windows it opens
    /// an alternate data stream beside the file, which the manager cannot list
    /// and therefore cannot show, download or delete.
    #[test]
    fn a_colon_cannot_open_an_alternate_data_stream() {
        assert!(plain_name("note.txt:stream").is_err());
        assert!(plain_name("C:file.txt").is_err());
        assert!(plain_name(":stream").is_err());
    }

    #[test]
    fn a_control_character_has_no_place_in_a_name() {
        assert!(plain_name("a\0b.txt").is_err(), "NUL");
        assert!(plain_name("a\nb.txt").is_err(), "newline");
        assert!(plain_name("a\tb.txt").is_err(), "tab");
        assert!(plain_name("a\u{7f}b.txt").is_err(), "DEL");
    }

    #[test]
    fn a_windows_device_name_is_not_a_file() {
        for name in [
            "CON", "con.txt", "PRN", "AUX.csv", "NUL", "nul", "COM1", "LPT9.tif",
        ] {
            assert!(is_reserved_device(name), "{name:?} is a device");
            assert!(plain_name(name).is_err(), "{name:?} is a device");
        }
        for name in ["console.log", "auxiliary.txt", "nulled.csv", "LPT", "COM"] {
            assert!(plain_name(name).is_ok(), "{name:?} is a file name");
        }
    }
}
