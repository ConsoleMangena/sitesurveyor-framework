//! SiteSurveyor Earth Observation engine.
//!
//! The engine is the workspace behind the Sandbox: folders, layers, the survey
//! settings a project keeps, and the endpoints the web client calls. It is a
//! single Rust service — the Python pipeline it replaced needed a GDAL/PROJ
//! installation beside it, which meant an installer could never carry it.
//!
//! What this service answers: health (with a capabilities map), the layer
//! index with real georeferencing, slippy tiles and point identification,
//! the workspace file manager, settings and secrets, the weight catalogue,
//! field outcomes, weighted-overlay runs for every catalogue category, and
//! background jobs (fetch via DE Africa WCS with a public-STAC fallback,
//! time-series inventory, dossier) streamed over SSE. The one route that
//! still answers `501` is artifact restore without a Supabase service key
//! on the engine — the Sandbox panel restores those itself.
//!
//! Configuration is environment only:
//!
//! | variable | meaning |
//! | --- | --- |
//! | `ENGINE_PORT` | port to bind, default `8642` |
//! | `ENGINE_STATE_DIR` | workspace root, default `./state` |
//! | `ENGINE_BIND` | address to bind, default `127.0.0.1` (`0.0.0.0` to expose) |
//! | `ENGINE_API_TOKEN` | shared secret; when set, every route but `/health` needs it |
//! | `ENGINE_CORS_ORIGIN` | allowed origin(s), comma-separated; default is the Tauri/Vite origin list, `*` opts back in |
//! | `RUST_LOG` | tracing filter, default `info` |

mod align;
mod analysis;
mod api;
mod auth;
mod basemap;
mod catalogue;
mod clip;
mod composite;
mod criteria;
mod delta;
mod derive;
mod fetch;
mod geo;
mod geo_conv;
mod geodetic;
mod indices;
mod jobs;
mod mask;
mod methods;
mod png;
mod raster;
mod report;
mod runs;
mod state;
mod timeseries;
mod uncertainty;
mod unpredict;
mod workspace;
mod zip;

use std::net::SocketAddr;
use std::sync::Arc;

use tracing_subscriber::EnvFilter;

use crate::state::AppState;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_target(false)
        .init();

    let state = Arc::new(AppState::from_env()?);
    let app = api::router(state.clone());

    // Loopback by default: the desktop publishes the container port to
    // 127.0.0.1, and a standalone run must not expose the engine on every
    // interface. ENGINE_BIND=0.0.0.0 opts back in for a deliberate host.
    let bind = std::env::var("ENGINE_BIND")
        .ok()
        .map(|raw| raw.trim().to_string())
        .filter(|raw| !raw.is_empty())
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let bind_ip: std::net::IpAddr = bind
        .parse()
        .map_err(|_| anyhow::anyhow!("ENGINE_BIND={bind} is not an IP address"))?;
    let addr = SocketAddr::new(bind_ip, state.config.port);
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(
        "sitesurveyor-engine {} listening on {addr} (workspace {})",
        env!("CARGO_PKG_VERSION"),
        state.config.root.display()
    );
    // The line the desktop shell and deployment health checks wait for.
    println!("ENGINE_READY port={}", state.config.port);

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        // `docker stop` sends SIGTERM first; handle it too so the container
        // shuts down gracefully instead of being SIGKILLed mid-write.
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = term.recv() => {},
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
    tracing::info!("sitesurveyor-engine stopping");
}
