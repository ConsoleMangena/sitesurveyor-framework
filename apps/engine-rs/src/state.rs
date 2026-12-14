//! Engine state: where workspaces live, and the settings each one keeps.
//!
//! One process serves many workspace roots. The desktop engine serves exactly
//! one (the `default` workspace, whose root is `ENGINE_STATE_DIR` itself so an
//! existing install's folders keep their meaning); a request carrying a
//! workspace id — `X-Workspace-Id` under the shared secret, or the verified
//! Supabase subject under a session token — gets `<root>/workspaces/<id>`.
//! A workspace's settings (AOI, weights, secrets) live in its own root's
//! `config` folder, so tenants never share a secrets file by accident.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use serde_json::{Map, Value};

use crate::auth::Verifier;
use crate::geo::Aoi;
use crate::jobs::JobStore;
use crate::raster::Raster;

/// Where an operator placed the engine, and how requests are trusted.
pub struct Config {
    pub port: u16,
    pub root: PathBuf,
    /// Shared secret. Unset means this engine runs on someone's own machine and
    /// answers without a bearer token; a deployment always sets it.
    pub token: Option<String>,
    pub cors_origin: String,
    /// Ground sample distance of the survey grid, in metres.
    pub cell_m: f64,
    /// The Supabase project whose sessions this engine trusts, and the audience
    /// those sessions are issued for.
    pub supabase_url: String,
    pub jwt_audience: String,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let port = std::env::var("ENGINE_PORT")
            .ok()
            .and_then(|raw| raw.trim().parse::<u16>().ok())
            .unwrap_or(8642);
        let root = std::env::var("ENGINE_STATE_DIR")
            .ok()
            .map(|raw| raw.trim().to_string())
            .filter(|raw| !raw.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("state"));
        let token = std::env::var("ENGINE_API_TOKEN")
            .ok()
            .map(|raw| raw.trim().to_string())
            .filter(|raw| !raw.is_empty());
        let cors_origin = std::env::var("ENGINE_CORS_ORIGIN")
            .ok()
            .map(|raw| raw.trim().to_string())
            .filter(|raw| !raw.is_empty())
            .unwrap_or_else(|| DEFAULT_CORS_ORIGINS.to_string());
        let supabase_url = std::env::var("ENGINE_SUPABASE_URL")
            .ok()
            .map(|raw| raw.trim().to_string())
            .filter(|raw| !raw.is_empty())
            .unwrap_or_else(|| "https://synjfveewyoyuwytaasr.supabase.co".to_string());
        let jwt_audience = std::env::var("ENGINE_JWT_AUDIENCE")
            .ok()
            .map(|raw| raw.trim().to_string())
            .filter(|raw| !raw.is_empty())
            .unwrap_or_else(|| "authenticated".to_string());

        Ok(Self {
            port,
            root,
            token,
            cors_origin,
            cell_m: 30.0,
            supabase_url,
            jwt_audience,
        })
    }

    /// `<root>/workspaces/<id>`, except the default workspace, which *is* the
    /// root: existing state dirs keep working unchanged.
    pub fn workspace_root(&self, workspace_id: &str) -> PathBuf {
        let id = sanitize_workspace_id(workspace_id);
        if id == "default" {
            self.root.clone()
        } else {
            self.root.join("workspaces").join(id)
        }
    }
}

/// The workspace id a request is scoped to, resolved by the auth middleware
/// and carried to handlers as an extension.
#[derive(Debug, Clone)]
pub struct WorkspaceId(pub String);

impl Default for WorkspaceId {
    fn default() -> Self {
        Self("default".to_string())
    }
}

/// Origins the engine answers cross-origin by default: the Tauri webviews
/// and the Vite dev server. `ENGINE_CORS_ORIGIN=*` opts back into anything.
pub const DEFAULT_CORS_ORIGINS: &str =
    "http://tauri.localhost,tauri://localhost,http://localhost:5174,http://127.0.0.1:5174";

/// Make an arbitrary id safe to use as one folder name. Anything outside a
/// conservative set becomes `-`; `..`, `.` and the empty string are the
/// default workspace, never a climb out of the state dir.
pub fn sanitize_workspace_id(raw: &str) -> String {
    let raw = raw.trim();
    if raw.is_empty() || raw.contains('/') || raw.contains('\\') || raw.contains("..") {
        return "default".to_string();
    }
    let cleaned: String = raw
        .trim()
        .chars()
        .take(64)
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let cleaned = cleaned.trim_matches('.').to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "default".to_string()
    } else {
        cleaned
    }
}

/// One workspace: its root on disk and the settings in force for it.
pub struct WorkspaceState {
    pub id: String,
    pub root: PathBuf,
    pub aoi: RwLock<Aoi>,
    pub weights: RwLock<Value>,
}

impl WorkspaceState {
    pub fn new(id: &str, root: PathBuf) -> std::io::Result<Arc<Self>> {
        for directory in Self::dirs_for(&root) {
            std::fs::create_dir_all(&directory)?;
        }
        let weights = read_json(&root.join("config").join("weights.json"))
            .unwrap_or_else(crate::catalogue::default_weights);
        Ok(Arc::new(Self {
            id: sanitize_workspace_id(id),
            root,
            aoi: RwLock::new(Aoi::default()),
            weights: RwLock::new(weights),
        }))
    }

    /// `<root>/data/raw`, `<root>/data/external`, `<root>/outputs`, `<root>/config`.
    pub fn dirs_for(root: &Path) -> Vec<PathBuf> {
        vec![
            root.join("data").join("raw"),
            root.join("data").join("external"),
            root.join("outputs"),
            root.join("config"),
        ]
    }

    pub fn raw_dir(&self) -> PathBuf {
        self.root.join("data").join("raw")
    }

    pub fn external_dir(&self) -> PathBuf {
        self.root.join("data").join("external")
    }

    pub fn out_dir(&self) -> PathBuf {
        self.root.join("outputs")
    }

    pub fn config_dir(&self) -> PathBuf {
        self.root.join("config")
    }

    pub fn weights_path(&self) -> PathBuf {
        self.config_dir().join("weights.json")
    }

    pub fn secrets_path(&self) -> PathBuf {
        self.config_dir().join("secrets.json")
    }

    pub fn outcomes_path(&self) -> PathBuf {
        self.root.join("data").join("outcomes.jsonl")
    }

    /// The finished-job log `GET /jobs` reads, appended on every job finish.
    pub fn jobs_path(&self) -> PathBuf {
        self.root.join("jobs.json")
    }

    /// A directory the workspace exposes by name, never a path from a request.
    pub fn named_dir(&self, name: &str) -> Option<PathBuf> {
        match name {
            "raw" => Some(self.raw_dir()),
            "out" | "outputs" => Some(self.out_dir()),
            "external" => Some(self.external_dir()),
            _ => None,
        }
    }

    /// The AOI as the client renders it.
    pub fn aoi_info(&self, cell_m: f64) -> crate::geo::AoiInfo {
        let aoi = self.aoi.read().expect("aoi lock");
        aoi.info(cell_m)
    }

    /// The four overlay weight sets, category -> input -> weight.
    pub fn weight_sets(&self) -> Value {
        self.weights.read().expect("weights lock").clone()
    }
}

/// The engine's mutable state: config, the workspace registry, the job store
/// and a small decoded-raster cache for tile rendering.
pub struct AppState {
    pub config: Config,
    pub verifier: Verifier,
    pub jobs: JobStore,
    workspaces: Mutex<HashMap<String, Arc<WorkspaceState>>>,
    raster_cache: Mutex<Vec<(PathBuf, String, Arc<Raster>)>>,
}

impl AppState {
    pub fn from_env() -> anyhow::Result<Self> {
        Self::new(Config::from_env()?)
    }

    pub fn new(config: Config) -> anyhow::Result<Self> {
        let state = Self {
            verifier: Verifier::new(&config.supabase_url, &config.jwt_audience),
            jobs: JobStore::default(),
            workspaces: Mutex::new(HashMap::new()),
            raster_cache: Mutex::new(Vec::new()),
            config,
        };
        // The default workspace's folders exist before the first request.
        state.workspace("default")?;
        Ok(state)
    }

    /// The workspace for an id, created (folders included) on first use.
    pub fn workspace(&self, workspace_id: &str) -> anyhow::Result<Arc<WorkspaceState>> {
        let id = sanitize_workspace_id(workspace_id);
        // Finished jobs of this workspace append to <root>/jobs.json.
        self.jobs
            .register_workspace(&id, &self.config.workspace_root(&id));
        if let Some(found) = self.workspaces.lock().expect("workspaces lock").get(&id) {
            return Ok(found.clone());
        }
        let created = WorkspaceState::new(&id, self.config.workspace_root(&id))
            .map_err(|error| anyhow::anyhow!("cannot create workspace {id}: {error}"))?;
        self.workspaces
            .lock()
            .expect("workspaces lock")
            .insert(id, created.clone());
        Ok(created)
    }

    pub fn default_workspace(&self) -> Arc<WorkspaceState> {
        self.workspace("default").expect("default workspace")
    }

    /// A decoded raster, reused while the file's size and mtime are unchanged.
    /// Tile rendering asks for the same file hundreds of times per pan; without
    /// this every tile re-decodes the whole GeoTIFF.
    pub fn cached_raster(&self, path: &Path) -> Result<Arc<Raster>, String> {
        let meta = std::fs::metadata(path)
            .map_err(|error| format!("cannot stat {}: {error}", path.display()))?;
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| (d.as_secs(), d.subsec_nanos()))
            .unwrap_or((0, 0));
        let key = format!("{}:{}:{}", meta.len(), mtime.0, mtime.1);
        {
            let cache = self.raster_cache.lock().expect("raster cache lock");
            for (cached_path, cached_key, raster) in cache.iter() {
                if cached_path == path && *cached_key == key {
                    return Ok(raster.clone());
                }
            }
        }
        let raster = Arc::new(crate::raster::decode(path)?);
        let mut cache = self.raster_cache.lock().expect("raster cache lock");
        cache.push((path.to_path_buf(), key, raster.clone()));
        while cache.len() > 4 {
            cache.remove(0);
        }
        Ok(raster)
    }
}

/// Read a JSON file, or `None` when it is absent or unreadable.
pub fn read_json(path: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Write JSON through a temporary file, so a torn write cannot leave a
/// half-valid settings file behind for the next start to read.
pub fn write_json(path: &Path, value: &Value) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // A unique temp name per writer: two concurrent saves must not interleave
    // into one tmp file before the rename.
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temporary = path.with_extension(format!("json.{}.{seq}.tmp", std::process::id()));
    std::fs::write(&temporary, format!("{value}\n"))?;
    std::fs::rename(&temporary, path)
}

/// A JSON object's keys, for the catalogue's fixed shapes.
pub fn as_object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_cannot_climb_out_of_the_state_dir() {
        assert_eq!(sanitize_workspace_id("../../etc"), "default");
        assert_eq!(sanitize_workspace_id(".."), "default");
        assert_eq!(sanitize_workspace_id(""), "default");
        assert_eq!(sanitize_workspace_id("  "), "default");
        assert_eq!(
            sanitize_workspace_id("550e8400-e29b-41d4-a716-446655440000"),
            "550e8400-e29b-41d4-a716-446655440000"
        );
        assert!(!sanitize_workspace_id("a/b\\c:d").contains('/'));
    }

    #[test]
    fn the_default_workspace_is_the_root_itself() {
        let dir = std::env::temp_dir().join(format!("engine-ws-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let config = Config {
            port: 0,
            root: dir.clone(),
            token: None,
            cors_origin: DEFAULT_CORS_ORIGINS.to_string(),
            cell_m: 30.0,
            supabase_url: "https://example.supabase.co".into(),
            jwt_audience: "authenticated".into(),
        };
        let state = AppState::new(config).expect("state");
        assert_eq!(state.default_workspace().root, dir);
        assert!(dir.join("data/raw").is_dir());
        let other = state.workspace("team-a").expect("workspace");
        assert_eq!(other.root, dir.join("workspaces").join("team-a"));
        assert!(other.raw_dir().is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
