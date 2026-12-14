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

/// `POST /ws/rename` — rename in place.
pub async fn ws_rename(
    State(state): State<Arc<AppState>>,
    ws_id: Extension<WorkspaceId>,
    Json(payload): Json<RenamePayload>,
) -> Result<Json<Value>, ApiError> {
    let ws = ws_for(&state, &ws_id)?;
    let name = payload.name.trim();
    if name.is_empty() || name.contains('/') || name.contains('\\') || name == ".." || name == "." {
        return Err(ApiError::bad_request("a name is one file name, not a path"));
    }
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
