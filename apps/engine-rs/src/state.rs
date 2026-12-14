//! Engine state: where the workspace lives, and the survey settings in force.
//!
//! One process serves one workspace root. The settings a project can change —
//! the AOI on the map, the overlay weights, the tokens a workspace saved — are
//! held here and mirrored to JSON under `<root>/config`, so a restart keeps the
//! workspace as the analyst left it and a file is the record of what a survey
//! ran with.

use std::path::{Path, PathBuf};
use std::sync::RwLock;

use serde_json::{Map, Value};

use crate::auth::Verifier;
use crate::geo::Aoi;

/// Where an operator placed the workspace, and how requests are trusted.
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
            .unwrap_or_else(|| "*".to_string());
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
}

/// The engine's mutable state.
pub struct AppState {
    pub config: Config,
    pub aoi: RwLock<Aoi>,
    pub weights: RwLock<Value>,
    pub verifier: Verifier,
}

impl AppState {
    pub fn from_env() -> anyhow::Result<Self> {
        let config = Config::from_env()?;
        for directory in config.dirs() {
            std::fs::create_dir_all(&directory).map_err(|error| {
                anyhow::anyhow!("cannot create {}: {error}", directory.display())
            })?;
        }

        let aoi = Aoi::default();
        let weights =
            read_json(&config.weights_path()).unwrap_or_else(crate::catalogue::default_weights);

        let verifier = Verifier::new(&config.supabase_url, &config.jwt_audience);
        Ok(Self {
            config,
            aoi: RwLock::new(aoi),
            weights: RwLock::new(weights),
            verifier,
        })
    }

    /// The AOI as the client renders it.
    pub fn aoi_info(&self) -> crate::geo::AoiInfo {
        let aoi = self.aoi.read().expect("aoi lock");
        aoi.info(self.config.cell_m)
    }

    /// The four overlay weight sets, category -> input -> weight.
    pub fn weight_sets(&self) -> Value {
        self.weights.read().expect("weights lock").clone()
    }
}

impl Config {
    /// `<root>/data/raw`, `<root>/data/external`, `<root>/outputs`, `<root>/config`.
    pub fn dirs(&self) -> Vec<PathBuf> {
        vec![
            self.raw_dir(),
            self.external_dir(),
            self.out_dir(),
            self.config_dir(),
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

    pub fn scripts_dir(&self) -> PathBuf {
        self.root.join("scripts")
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
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, format!("{value}\n"))?;
    std::fs::rename(&temporary, path)
}

/// A JSON object's keys, for the catalogue's fixed shapes.
pub fn as_object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}
