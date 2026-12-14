//! The workspace: the folders the Sandbox browses and the files a survey writes.
//!
//! Every path a client sends is relative to the workspace root and is checked
//! here before it touches the filesystem. A request may not name an absolute
//! path, climb out with `..`, or reach a symlink that leaves the root — the
//! engine serves one workspace, and that boundary is the whole tenancy model a
//! local install has.

use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

/// What a file is, for the icons and the preview pane.
pub fn kind_of(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|raw| raw.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "pdf" | "doc" | "docx" | "odt" | "md" | "txt" | "rtf" | "html" => "document",
        "png" | "jpg" | "jpeg" | "svg" | "webp" | "gif" | "bmp" => "image",
        "csv" | "tsv" | "xlsx" | "xls" | "json" | "parquet" => "table",
        "geojson" | "kml" | "kmz" | "gpkg" | "shp" | "gpx" => "gis",
        "tif" | "tiff" | "vrt" | "nc" | "hdf" | "img" => "raster",
        _ => "other",
    }
}

/// One row of the file manager.
#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub name: String,
    pub path: String,
    #[serde(rename = "type")]
    pub entry_type: &'static str,
    pub kind: String,
    pub size_bytes: u64,
    pub mtime: i64,
}

/// One folder, with the breadcrumb that leads back to it.
#[derive(Debug, Clone, Serialize)]
pub struct Listing {
    pub path: String,
    pub parent: Option<String>,
    pub parts: Vec<Crumb>,
    pub entries: Vec<Entry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Crumb {
    pub name: String,
    pub path: String,
}

/// A file the `/files` panel can offer for download.
#[derive(Debug, Clone, Serialize)]
pub struct Artifact {
    pub name: String,
    pub kind: String,
    pub size_bytes: u64,
    pub mtime: i64,
}

/// Turn a client-supplied relative path into a real one inside `root`.
///
/// The path is normalised lexically: a `..` is refused rather than resolved, so
/// no input can address a folder above the workspace, whatever the filesystem
/// would have done with it.
pub fn resolve(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let trimmed = relative.trim().replace('\\', "/");
    if trimmed.contains('\0') {
        return Err("a path may not contain a null byte".to_string());
    }
    // A Windows drive path (`C:/...`) is absolute there but a plain relative
    // path on unix; refuse it on every platform so the check is portable.
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return Err(format!("'{relative}' is not a workspace path"));
    }

    let mut resolved = PathBuf::from(root);
    for component in Path::new(&trimmed).components() {
        match component {
            Component::Normal(part) => resolved.push(part),
            Component::CurDir => {}
            Component::ParentDir => {
                return Err(format!("'{}' leaves the workspace", relative));
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(format!("'{}' is not a workspace path", relative));
            }
        }
    }

    // Containment must hold even when the target does not exist yet (the
    // write case): walk up with symlink_metadata (which does NOT follow
    // links) to the deepest existing ancestor, canonicalize that, and also
    // refuse any dangling symlink on the way — a link that cannot be
    // resolved is exactly the escape hatch.
    let real_root = root
        .canonicalize()
        .map_err(|error| format!("workspace root is not readable: {error}"))?;
    let mut ancestor = resolved.clone();
    loop {
        match std::fs::symlink_metadata(&ancestor) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    let target = std::fs::canonicalize(&ancestor).map_err(|_| {
                        format!("'{relative}' reaches a symlink that cannot be resolved")
                    })?;
                    if !target.starts_with(&real_root) {
                        return Err(format!("'{relative}' leaves the workspace"));
                    }
                    break;
                }
                if meta.is_dir() {
                    break;
                }
                // An existing non-dir, non-symlink file: fine, use it.
                break;
            }
            Err(_) => match ancestor.parent() {
                Some(parent) => ancestor = parent.to_path_buf(),
                None => break,
            },
        }
    }
    let real = ancestor.canonicalize().map_err(|error| {
        format!("'{relative}' cannot be checked against the workspace root: {error}")
    })?;
    if !real.starts_with(&real_root) {
        return Err(format!("'{relative}' leaves the workspace",));
    }
    Ok(resolved)
}

/// A workspace-relative path, POSIX style, for anything we hand back.
pub fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .map(|component| component.as_os_str().to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn mtime_of(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

/// One folder of the workspace, folders first and then files by name.
pub fn listing(root: &Path, relative_path: &str) -> Result<Listing, String> {
    let directory = resolve(root, relative_path)?;
    let read = std::fs::read_dir(&directory)
        .map_err(|error| format!("cannot read '{}': {error}", relative_path.trim()))?;

    let mut entries = Vec::new();
    for item in read.flatten() {
        let path = item.path();
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let meta = match item.metadata() {
            Ok(meta) => meta,
            Err(_) => continue,
        };
        let is_dir = meta.is_dir();
        entries.push(Entry {
            name,
            path: relative(root, &path),
            entry_type: if is_dir { "dir" } else { "file" },
            kind: if is_dir {
                "dir".to_string()
            } else {
                kind_of(&path).to_string()
            },
            size_bytes: if is_dir { 0 } else { meta.len() },
            mtime: mtime_of(&path),
        });
    }

    entries.sort_by(|left, right| {
        let left_dir = left.entry_type == "dir";
        let right_dir = right.entry_type == "dir";
        right_dir
            .cmp(&left_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });

    let normalised = relative(root, &resolve(root, relative_path)?);
    let mut parts = Vec::new();
    let mut walked = String::new();
    for part in normalised.split('/').filter(|part| !part.is_empty()) {
        if !walked.is_empty() {
            walked.push('/');
        }
        walked.push_str(part);
        parts.push(Crumb {
            name: part.to_string(),
            path: walked.clone(),
        });
    }
    let parent = if normalised.is_empty() {
        None
    } else {
        let mut pieces: Vec<&str> = normalised.split('/').collect();
        pieces.pop();
        Some(pieces.join("/"))
    };

    Ok(Listing {
        path: normalised,
        parent,
        parts,
        entries,
    })
}

/// Every file in one directory, for the `/files` panel.
pub fn artifacts(directory: &Path) -> Vec<Artifact> {
    let mut found = Vec::new();
    if let Ok(read) = std::fs::read_dir(directory) {
        for item in read.flatten() {
            let path = item.path();
            let meta = match item.metadata() {
                Ok(meta) if meta.is_file() => meta,
                _ => continue,
            };
            let name = item.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            found.push(Artifact {
                kind: kind_of(&path).to_string(),
                name,
                size_bytes: meta.len(),
                mtime: mtime_of(&path),
            });
        }
    }
    found.sort_by_key(|artifact| std::cmp::Reverse(artifact.mtime));
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace() -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "sitesurveyor-engine-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(root.join("outputs")).expect("workspace");
        root
    }

    #[test]
    fn a_path_above_the_workspace_is_refused() {
        let root = workspace();
        assert!(resolve(&root, "../secrets.env").is_err());
        assert!(resolve(&root, "outputs/../../etc/passwd").is_err());
        assert!(resolve(&root, "C:/Windows/System32").is_err());
        assert!(resolve(&root, "/etc/passwd").is_err());
        assert!(resolve(&root, "outputs/report.pdf").is_ok());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_listing_names_its_breadcrumb_folders_first() {
        let root = workspace();
        std::fs::write(root.join("outputs").join("map.png"), b"x").expect("file");
        std::fs::create_dir_all(root.join("outputs").join("scripts")).expect("dir");

        let listed = listing(&root, "outputs").expect("listing");
        assert_eq!(listed.path, "outputs");
        assert_eq!(listed.parent.as_deref(), Some(""));
        assert_eq!(listed.parts.len(), 1);
        assert_eq!(listed.entries[0].name, "scripts");
        assert_eq!(listed.entries[0].entry_type, "dir");
        assert_eq!(listed.entries[1].kind, "image");
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn a_file_kind_follows_its_extension() {
        assert_eq!(kind_of(Path::new("a/b/site.tif")), "raster");
        assert_eq!(kind_of(Path::new("a/b/site.TIFF")), "raster");
        assert_eq!(kind_of(Path::new("a/b/boundary.geojson")), "gis");
        assert_eq!(kind_of(Path::new("a/b/table.csv")), "table");
        assert_eq!(kind_of(Path::new("a/b/dossier.pdf")), "document");
        assert_eq!(kind_of(Path::new("a/b/notes")), "other");
    }
}
