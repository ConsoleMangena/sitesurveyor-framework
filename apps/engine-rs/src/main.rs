//! SiteSurveyor Earth Observation engine.
//!
//! The engine is the workspace behind the Sandbox: folders, layers, the survey
//! settings a project keeps, and the endpoints the web client calls. It is a
//! single Rust service — the Python pipeline it replaced needed a GDAL/PROJ
//! installation beside it, which meant an installer could never carry it.
//!
//! What this service answers today is the half that needs no raster maths:
//! health, the layer index, the workspace file manager, settings and secrets,
//! the weight catalogue, and field outcomes. The processing endpoints (fetch,
//! run, tiles, dossiers) answer `501` with a message naming what is missing, so
//! the Sandbox says so instead of showing an empty result.
//!
//! Configuration is environment only:
//!
//! | variable | meaning |
//! | --- | --- |
//! | `ENGINE_PORT` | port to bind, default `8642` |
//! | `ENGINE_STATE_DIR` | workspace root, default `./state` |
//! | `ENGINE_API_TOKEN` | shared secret; when set, every route but `/health` needs it |
//! | `ENGINE_CORS_ORIGIN` | allowed origin, default `*` (a browser Sandbox) |
//! | `RUST_LOG` | tracing filter, default `info` |

mod analysis;
mod api;
mod auth;
mod catalogue;
mod geo;
mod state;
mod workspace;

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

    let addr = SocketAddr::from(([0, 0, 0, 0], state.config.port));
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
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("sitesurveyor-engine stopping");
}
