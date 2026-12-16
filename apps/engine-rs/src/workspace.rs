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
///
/// `path` is where the file sits inside the folder that was scanned — fetched
/// imagery is arranged by product and acquisition, so `optical_red.tif` is
/// reported as `sentinel-2/2023-06-05/optical_red.tif` and a client that hands
/// back only the `name` would ask for the wrong file.
#[derive(Debug, Clone, Serialize)]
pub struct Artifact {
    pub name: String,
    pub path: String,
    /// The path without the file name: `sentinel-2/2023-06-05`, or `""` at the
    /// top of the folder.
    pub folder: String,
    pub kind: String,
    pub size_bytes: u64,
    pub mtime: i64,
}

/// How deep the file panel looks below one folder. Every delivered layout is
/// two levels (`data/raw/sentinel-2/2023-06-05/…`); the cap only stops a
/// pathological tree from being walked forever.
pub const MAX_ARTIFACT_DEPTH: usize = 4;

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

/// Every file in one folder tree, for the `/files` panel.
///
/// The walk is recursive because the engine arranges what it fetches: one
/// folder per product, and inside it one folder per acquisition. A client that
/// only listed the top level would show the DEM and none of the imagery.
pub fn artifacts(directory: &Path) -> Vec<Artifact> {
    let mut found = Vec::new();
    collect_artifacts(directory, directory, 0, &mut found);
    // Newest first, which is the order a survey reads: the scene just fetched
    // is at the top. Ties break on the path so the list never jitters.
    found.sort_by(|left, right| {
        right
            .mtime
            .cmp(&left.mtime)
            .then_with(|| left.path.cmp(&right.path))
    });
    found
}

fn collect_artifacts(root: &Path, directory: &Path, depth: usize, found: &mut Vec<Artifact>) {
    if depth > MAX_ARTIFACT_DEPTH {
        return;
    }
    let Ok(read) = std::fs::read_dir(directory) else {
        return;
    };
    for item in read.flatten() {
        let path = item.path();
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = item.metadata() else {
            continue;
        };
        if meta.is_dir() {
            collect_artifacts(root, &path, depth + 1, found);
            continue;
        }
        let relative_path = relative(root, &path);
        let folder = match relative_path.rsplit_once('/') {
            Some((folder, _)) => folder.to_string(),
            None => String::new(),
        };
        found.push(Artifact {
            kind: kind_of(&path).to_string(),
            name,
            path: relative_path,
            folder,
            size_bytes: meta.len(),
            mtime: mtime_of(&path),
        });
    }
}

/// The file a name means inside one folder, whether it sits at the top or in a
/// product folder below it.
///
/// The engine writes in folders (`data/raw/sentinel-2/2023-06-05/optical_red.tif`,
/// `data/raw/dem/dem.tif`) and still reads a flat file an operator dropped
/// (`data/raw/optical_red.tif`), because a workspace is theirs to arrange. The
/// top level wins so a deliberate hand-placed file is never shadowed; below it
/// the last match in path order wins. Acquisition folders are named by date, so
/// that is the newest acquisition — and unlike a modification time it does not
/// change when a workspace is copied. This is a name match and nothing more:
/// the run still refuses a grid it cannot use.
pub fn find(directory: &Path, name: &str) -> Option<PathBuf> {
    let flat = directory.join(name);
    if flat.is_file() {
        return Some(flat);
    }
    let mut candidates = Vec::new();
    collect_named(directory, name, 0, &mut candidates);
    candidates.into_iter().max()
}

fn collect_named(directory: &Path, name: &str, depth: usize, found: &mut Vec<PathBuf>) {
    if depth > MAX_ARTIFACT_DEPTH {
        return;
    }
    let Ok(read) = std::fs::read_dir(directory) else {
        return;
    };
    for item in read.flatten() {
        let path = item.path();
        let file_name = item.file_name().to_string_lossy().to_string();
        if file_name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect_named(&path, name, depth + 1, found);
        } else if file_name.eq_ignore_ascii_case(name) {
            found.push(path);
        }
    }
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

    /// Fetched imagery is arranged by product and acquisition, so the panel's
    /// walk has to reach into those folders — and report a path a client can
    /// hand back to the download endpoint.
    #[test]
    fn the_file_panel_walks_into_product_folders() {
        let root = workspace();
        let raw = root.join("data").join("raw");
        std::fs::create_dir_all(raw.join("sentinel-2").join("2023-06-05")).expect("scene");
        std::fs::create_dir_all(raw.join("dem")).expect("dem");
        std::fs::write(raw.join("sentinel-2/2023-06-05/optical_red.tif"), b"x").expect("band");
        std::fs::write(raw.join("sentinel-2/2023-06-05/scene.json"), b"{}").expect("manifest");
        std::fs::write(raw.join("dem/dem.tif"), b"x").expect("dem");
        std::fs::write(raw.join("flat.tif"), b"x").expect("flat");

        let listed = artifacts(&raw);
        let mut paths: Vec<&str> = listed.iter().map(|item| item.path.as_str()).collect();
        paths.sort_unstable();
        assert_eq!(
            paths,
            vec![
                "dem/dem.tif",
                "flat.tif",
                "sentinel-2/2023-06-05/optical_red.tif",
                "sentinel-2/2023-06-05/scene.json",
            ]
        );
        let band = listed
            .iter()
            .find(|item| item.name == "optical_red.tif")
            .expect("band");
        assert_eq!(band.folder, "sentinel-2/2023-06-05");
        assert_eq!(band.kind, "raster");
        let flat = listed
            .iter()
            .find(|item| item.name == "flat.tif")
            .expect("flat");
        assert_eq!(flat.folder, "");

        std::fs::remove_dir_all(root).ok();
    }

    /// A reader names a file, not a folder: `dem.tif` is the fetched DEM under
    /// `data/raw/dem/` and the one an operator dropped flat, and a scene band is
    /// found in the newest acquisition folder.
    #[test]
    fn a_named_file_is_found_flat_or_in_its_product_folder() {
        let root = workspace();
        let raw = root.join("data").join("raw");
        std::fs::create_dir_all(raw.join("sentinel-2/2023-06-05")).expect("older");
        std::fs::create_dir_all(raw.join("sentinel-2/2024-08-11")).expect("newer");
        for folder in ["sentinel-2/2023-06-05", "sentinel-2/2024-08-11"] {
            std::fs::write(raw.join(folder).join("optical_nir.tif"), b"x").expect("nir");
        }
        std::fs::create_dir_all(raw.join("dem")).expect("dem folder");
        std::fs::write(raw.join("dem/dem.tif"), b"x").expect("dem");

        let found = find(&raw, "dem.tif").expect("dem");
        assert!(found.ends_with("dem/dem.tif"), "{}", found.display());

        let band = find(&raw, "optical_nir.tif").expect("band");
        assert!(
            band.ends_with("sentinel-2/2024-08-11/optical_nir.tif"),
            "{}",
            band.display()
        );

        // The top level wins: what the operator put there is what a run reads.
        std::fs::write(raw.join("dem.tif"), b"x").expect("flat dem");
        assert_eq!(find(&raw, "dem.tif").expect("flat"), raw.join("dem.tif"));

        assert!(find(&raw, "nothing.tif").is_none());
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
