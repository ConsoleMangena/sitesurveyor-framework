//! The Sandbox window, and the local Earth Observation engine it runs.
//!
//! The Sandbox used to be a window onto a Python pipeline shipped beside the
//! shell. That pipeline is gone: the engine (`apps/engine-rs`) is a Rust binary,
//! the Sandbox is a desktop-only feature, and this module owns the whole of its
//! lifecycle — the window, the container that runs the engine, the token it
//! answers to and the port the `/workbench` page connects to.
//!
//! **Why a container.** Shipping the engine inside the installer would mean
//! building the engine into every platform artifact, and the raster work in it
//! still reaches for a Python toolchain. A local container is the only way to
//! hand the user the real engine without an installer that carries a Python
//! runtime: the image is built and published once, the shell pulls it and
//! starts it on this machine, and the engine keeps its own dependencies
//! inside. The trade-off is a container runtime on the user's machine — Kiri
//! (runkiri.com) is the one this shell looks for first, because it is a small
//! Docker-API-compatible runtime rather than a whole desktop suite; Docker
//! Desktop works too. The shell talks to whichever daemon answers through
//! bollard, straight over its socket or named pipe (Kiri's `//./pipe/kiri` on
//! Windows, `~/.kiri/run/docker.sock` on macOS, `/run/kiri/docker.sock` on
//! Linux), so there is no `docker` CLI to install at all. Every status probe
//! pings the daemon and answers with a sentence that says what to do, instead
//! of leaving a Sandbox that silently does nothing.
//!
//! **One capped container, never more.** The shell's own Rust backend already
//! runs in this process, so the container only carries the Earth Observation
//! engine: exactly one container of a fixed name, reused across windows and
//! launches, started with memory/CPU/pid caps and bounded logs so a heavy
//! survey cannot eat the machine the app itself is running on.
//!
//! **Why the token lives in a file.** The container gets the shared secret as
//! `ENGINE_API_TOKEN` at `docker run` time, and a container's environment cannot
//! be changed afterwards. Keeping the token in `<app data>/engine/token` is what
//! lets a later launch, or a second window, still reach a container that is
//! already up: both read the same file, so the token the page presents is the
//! token the engine was started with. A token generated on every launch would
//! lock the page out of its own engine.
//!
//! **Stopped on exit.** A container outlives the process that started it, so
//! `lib.rs` calls [`stop_container`] from `RunEvent::Exit`: quitting the app
//! stops the engine. A crash can leave one stale container behind, which is why
//! `engine_start` removes anything of that name before it runs a new one.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use bollard::auth::DockerCredentials;
use bollard::models::{
    ContainerCreateBody, HostConfig, HostConfigLogConfig, PortBinding, RestartPolicy,
    RestartPolicyNameEnum,
};
use bollard::query_parameters::{
    CreateContainerOptions, CreateImageOptions, InspectContainerOptions, InspectImageOptions,
    LogsOptions, RemoveContainerOptions, StartContainerOptions, StatsOptions,
};
use bollard::{Docker, API_DEFAULT_VERSION};
use futures_util::StreamExt;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// Container name. Fixed, because the name is how a start finds — and an exit
/// removes — the container an earlier run left behind.
const CONTAINER_NAME: &str = "sitesurveyor-engine";

/// The port the engine listens on *inside* the container. The host side is
/// chosen per start, so two apps cannot collide on it.
const CONTAINER_PORT: u16 = 8642;

/// Where the host state directory is mounted in the container.
const STATE_MOUNT: &str = "/state";

/// Default image repository. The tag is this crate's version, so a shell
/// release and the engine image it pulls move together.
const IMAGE_REPOSITORY: &str = "ghcr.io/consolemangena/sitesurveyor-engine";

/// Names the image outright, for a local build (`sitesurveyor-engine:dev`) or
/// for pinning an engine older than the shell.
const IMAGE_OVERRIDE_ENV: &str = "SITESURVEYOR_ENGINE_IMAGE";

/// A personal access token for pulling a *private* engine image, as
/// `username:token`. Anonymous pulls work for a public package; this is only
/// for a private one.
const REGISTRY_AUTH_ENV: &str = "SITESURVEYOR_REGISTRY_AUTH";

/// The health route. It is the one route the engine serves without a token,
/// which is what makes it usable as a readiness probe.
const HEALTH_ROUTE: &str = "/health";

/// A daemon that has not answered in this long is treated as absent: a runtime
/// that is starting, or a socket that is hanging, must not freeze the Sandbox.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// `remove_container` with force stops a running container first, so it gets
/// longer than a probe.
const REMOVE_TIMEOUT: Duration = Duration::from_secs(30);

/// `create_container` + `start_container` are daemon-local operations.
const RUN_TIMEOUT: Duration = Duration::from_secs(60);

/// A first start downloads the whole image. A slow link is not an error, so
/// the pull gets minutes rather than seconds.
const PULL_TIMEOUT: Duration = Duration::from_secs(600);

/// How long the engine gets to answer `/health`. The binary is listening in
/// well under a second; the rest is container start-up on a loaded machine.
const READY_TIMEOUT: Duration = Duration::from_secs(40);

/// Gap between readiness probes, and the connect/read timeout of one.
const READY_INTERVAL: Duration = Duration::from_millis(500);

/// Characters in a token: 48 hex characters, 24 bytes of hasher output.
const TOKEN_LEN: usize = 48;

/// The last thing that went wrong, for `engine_status` to report.
///
/// A failed `engine_start` answers the caller that asked for it, but the page
/// redraws from `engine_status`, which has no other way to learn why the engine
/// is down — a failed pull, a port that stayed silent, a daemon that went away.
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);

/// What the Sandbox page needs to know about the engine.
///
/// The field names are the wire format: the TypeScript side reads exactly
/// `docker`, `runtime`, `running`, `port`, `token`, `image` and `error`, so this
/// struct carries no rename attribute. `docker` says whether a container
/// runtime answered, `runtime` names which one, and `error` is a sentence —
/// never empty, never a debug dump — that the page can show as it is.
#[derive(Debug, Clone, Serialize)]
pub struct EngineStatus {
    /// Whether a container runtime answered, which is what the user has to
    /// install first.
    pub docker: bool,
    /// Which runtime answered: `kiri`, `docker`, `custom`; `none` when neither did.
    pub runtime: String,
    /// Whether the engine container is up right now.
    pub running: bool,
    /// The loopback port the container publishes, once it is running.
    pub port: Option<u16>,
    /// The shared secret the engine expects, read from the token file.
    pub token: Option<String>,
    /// The image a start would run.
    pub image: String,
    /// The last failure, in words the page can show.
    pub error: Option<String>,
}

impl EngineStatus {
    /// A status that has probed nothing yet: no runtime, nothing running, the
    /// stored token if there is one.
    fn new(image: &str, token: Option<String>) -> Self {
        Self {
            docker: false,
            runtime: "none".to_string(),
            running: false,
            port: None,
            token,
            image: image.to_string(),
            error: None,
        }
    }

    /// A status for an engine that is up and answering.
    fn up(image: &str, token: String, port: u16, runtime: &str) -> Self {
        Self {
            docker: true,
            runtime: runtime.to_string(),
            running: true,
            port: Some(port),
            token: Some(token),
            image: image.to_string(),
            error: None,
        }
    }
}

/// One snapshot of the engine container's resource use, for the Sandbox's
/// status strip. Percentages are of the container's own caps, not the host.
#[derive(Debug, Clone, Serialize)]
pub struct EngineStats {
    pub cpu_percent: f64,
    pub memory_bytes: u64,
    pub memory_limit: u64,
}

/// Workbench window label. Capabilities grant it the same surface as `main`.
pub const WORKBENCH_WINDOW: &str = "workbench";

/// The route the Sandbox window navigates to once the SPA has loaded.
const WORKBENCH_ROUTE: &str = "/workbench";

/// The window loads the SPA entry and then navigates to the workbench route:
/// a direct route URL would 404 on the packaged asset server, which serves
/// files, not SPA fallbacks. The navigate-if-different guard keeps the page
/// load handler from reloading a window that is already on the route.
///
/// Deliberately `async`: window creation waits on the event loop, and a
/// synchronous command would hold the thread that has to answer it.
#[tauri::command]
pub async fn workbench_open(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(WORKBENCH_WINDOW) {
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.eval(format!(
            "if (window.location.pathname !== {route}) window.location.assign({route});",
            route =
                serde_json::to_string(WORKBENCH_ROUTE).unwrap_or_else(|_| "\"/workbench\"".into())
        ));
        return Ok(());
    }

    let navigation_handle = app.clone();
    let new_window_handle = app.clone();
    // Opened a little under the main window size: the sandbox is a workspace,
    // not the whole app, and a frame taller than the screen loses its bottom
    // strip -- the status bar -- to the window manager.
    WebviewWindowBuilder::new(&app, WORKBENCH_WINDOW, WebviewUrl::App("index.html".into()))
        .title("SiteSurveyor — Sandbox")
        .inner_size(1000.0, 620.0)
        .min_inner_size(900.0, 560.0)
        .resizable(true)
        .center()
        .on_navigation(move |url| super::on_navigation(&navigation_handle, url))
        .on_new_window(move |url, _features| super::on_new_window(&new_window_handle, url))
        .on_page_load(|window, _payload| {
            let _ = window.eval(format!(
                "if (window.location.pathname !== {route}) window.location.assign({route});",
                route = serde_json::to_string(WORKBENCH_ROUTE)
                    .unwrap_or_else(|_| "\"/workbench\"".into())
            ));
        })
        .build()
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Whether the Sandbox window is up right now.
///
/// `workbench_open` is idempotent — it focuses the window instead of making a
/// second one — but a settings page cannot know that, and an "Open Sandbox"
/// button beside an already-open Sandbox invites a click that appears to do
/// nothing. The window is the only truth here: it exists in this process's
/// window map, or it does not.
#[tauri::command]
pub fn workbench_is_open(app: AppHandle) -> bool {
    app.get_webview_window(WORKBENCH_WINDOW).is_some()
}

/// How to reach a container daemon: a named pipe on Windows, a unix socket on
/// macOS/Linux, or plain HTTP for a remote `DOCKER_HOST`.
#[derive(Debug, Clone)]
enum Endpoint {
    Npipe(String),
    Unix(String),
    Http(String),
}

impl Endpoint {
    fn connect(&self) -> Result<Docker, bollard::errors::Error> {
        match self {
            // Named pipes are Windows-only in bollard; this variant is only
            // constructed on Windows.
            // `connect_with_socket` speaks both unix sockets and, on Windows,
            // named pipes — Kiri's `//./pipe/kiri` included.
            Endpoint::Npipe(path) | Endpoint::Unix(path) => {
                Docker::connect_with_socket(path, 120, API_DEFAULT_VERSION)
            }
            Endpoint::Http(url) => Docker::connect_with_http(url, 120, API_DEFAULT_VERSION),
        }
    }
}

/// The daemon endpoints to try, in order: an explicit `SITESURVEYOR_DOCKER_HOST`
/// override first, then Kiri's well-known socket for this platform, then Docker
/// Desktop's. Kiri first, because it is the lightweight runtime — on a machine
/// with both, the Sandbox runs on Kiri.
fn candidate_endpoints() -> Vec<(&'static str, Endpoint)> {
    let mut out: Vec<(&'static str, Endpoint)> = Vec::new();

    if let Ok(raw) = std::env::var("SITESURVEYOR_DOCKER_HOST") {
        let trimmed = raw.trim();
        let endpoint = if let Some(rest) = trimmed.strip_prefix("npipe://") {
            Endpoint::Npipe(rest.to_string())
        } else if let Some(rest) = trimmed.strip_prefix("unix://") {
            Endpoint::Unix(rest.to_string())
        } else {
            Endpoint::Http(trimmed.to_string())
        };
        out.push(("custom", endpoint));
    }

    #[cfg(windows)]
    {
        out.push(("kiri", Endpoint::Npipe("//./pipe/kiri".to_string())));
        out.push((
            "docker",
            Endpoint::Npipe("//./pipe/docker_engine".to_string()),
        ));
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = std::env::var_os("HOME") {
            out.push((
                "kiri",
                Endpoint::Unix(format!("{}/.kiri/run/docker.sock", home.to_string_lossy())),
            ));
        }
        out.push(("docker", Endpoint::Unix("/var/run/docker.sock".to_string())));
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        out.push(("kiri", Endpoint::Unix("/run/kiri/docker.sock".to_string())));
        out.push(("docker", Endpoint::Unix("/var/run/docker.sock".to_string())));
    }

    out
}

/// A connected daemon plus the name of the runtime it is.
#[derive(Clone)]
struct Client {
    docker: Docker,
    runtime: &'static str,
}

/// The daemon found by the first probe. Held behind a mutex so a machine whose
/// runtime is still starting re-probes on every call until one answers; the
/// lock only ever caches a success.
static CLIENT: tokio::sync::Mutex<Option<Client>> = tokio::sync::Mutex::const_new(None);

/// One start/stop at a time: two windows racing on the fixed container name
/// can remove each other's container mid-create.
static START_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The connected daemon, probing the candidate endpoints until one answers
/// `ping`. `Ok` carries which runtime answered (`kiri`, `docker` or `custom`).
async fn client() -> Result<Client, String> {
    {
        let mut slot = CLIENT.lock().await;
        if let Some(found) = slot.as_ref() {
            // The cache is only a hint: a daemon that restarted must not keep
            // answering as if it were still there.
            if tokio::time::timeout(PROBE_TIMEOUT, found.docker.ping())
                .await
                .is_ok()
            {
                return Ok(found.clone());
            }
            *slot = None;
        }
    }

    for (label, endpoint) in candidate_endpoints() {
        let Ok(docker) = endpoint.connect() else {
            continue;
        };
        if tokio::time::timeout(PROBE_TIMEOUT, docker.ping())
            .await
            .is_ok()
        {
            let found = Client {
                docker,
                runtime: label,
            };
            *CLIENT.lock().await = Some(found.clone());
            return Ok(found);
        }
    }

    Err("no container runtime answered. The Sandbox runs the Earth Observation engine in a local container: install Kiri from runkiri.com (the lightweight runtime) or Docker Desktop, start it, then open the Sandbox again.".to_string())
}

/// Whether a bollard error is the daemon saying the object is not there.
fn is_not_found(error: &bollard::errors::Error) -> bool {
    matches!(
        error,
        bollard::errors::Error::DockerResponseServerError { status_code, .. } if *status_code == 404
    )
}

/// Whether a bollard error is the registry refusing an anonymous pull.
fn is_unauthorized(error: &bollard::errors::Error) -> bool {
    match error {
        bollard::errors::Error::DockerResponseServerError {
            status_code,
            message,
        } => {
            *status_code == 403
                || message.contains("unauthorized")
                || message.contains("denied")
                || message.contains("login")
        }
        _ => false,
    }
}

/// Whether a container runtime answers, and why not when it does not.
///
/// `ping` is the cheapest question that proves the daemon is up and this user
/// may talk to it; which endpoint answered is what `runtime` reports.
async fn runtime_available() -> Result<Client, String> {
    client().await
}

/// Whether the named container is running right now.
///
/// `engine_status` asks exactly this question, so the probe stays read-only: a
/// missing container, a stopped one and an unreachable daemon all answer no.
async fn container_running(docker: &Docker) -> bool {
    match tokio::time::timeout(
        PROBE_TIMEOUT,
        docker.inspect_container(CONTAINER_NAME, None::<InspectContainerOptions>),
    )
    .await
    {
        Ok(Ok(info)) => info.state.and_then(|state| state.running).unwrap_or(false),
        _ => false,
    }
}

/// The image the named container was created from, if it can be inspected.
async fn container_image(docker: &Docker) -> Option<String> {
    let info = tokio::time::timeout(
        PROBE_TIMEOUT,
        docker.inspect_container(CONTAINER_NAME, None::<InspectContainerOptions>),
    )
    .await
    .ok()?
    .ok()?;
    info.config.and_then(|config| config.image)
}

/// The `ENGINE_API_TOKEN` a running container was created with, if any.
/// The container's env is the source of truth: the token file may have been
/// lost or regenerated while the container kept running with the old value.
async fn container_env_token(docker: &Docker) -> Option<String> {
    let info = tokio::time::timeout(
        PROBE_TIMEOUT,
        docker.inspect_container(CONTAINER_NAME, None::<InspectContainerOptions>),
    )
    .await
    .ok()?
    .ok()?;
    info.config?
        .env?
        .iter()
        .find_map(|entry| entry.strip_prefix("ENGINE_API_TOKEN="))
        .map(str::to_string)
}

/// Whether a running container may be reused for the image a start wants.
/// Only an exact match may: a container left by an older shell release
/// keeps serving its old binary forever otherwise, and the status line
/// would report the *desired* image while the old engine answers.
fn image_matches(running: Option<&str>, desired: &str) -> bool {
    running == Some(desired)
}

/// The image ID the named container was created from.
async fn container_image_id(docker: &Docker) -> Option<String> {
    let info = tokio::time::timeout(
        PROBE_TIMEOUT,
        docker.inspect_container(CONTAINER_NAME, None::<InspectContainerOptions>),
    )
    .await
    .ok()?
    .ok()?;
    info.image
}

/// The local image ID a name currently resolves to.
async fn local_image_id(docker: &Docker, image: &str) -> Option<String> {
    let info = tokio::time::timeout(
        PROBE_TIMEOUT,
        docker.inspect_image(image, None::<InspectImageOptions>),
    )
    .await
    .ok()?
    .ok()?;
    info.id
}

/// Whether two image IDs are the same image. Unknown on either side trusts
/// the name match that came before it: an uninspectable daemon must not
/// recreate-loop a working engine, it just loses the same-tag freshness.
fn image_ids_match(running: Option<&str>, local: Option<&str>) -> bool {
    match (running, local) {
        (Some(a), Some(b)) => a == b,
        _ => true,
    }
}

/// The host port the container publishes for its `8642/tcp`, if it publishes
/// one.
async fn published_port(docker: &Docker) -> Option<u16> {
    let info = tokio::time::timeout(
        PROBE_TIMEOUT,
        docker.inspect_container(CONTAINER_NAME, None::<InspectContainerOptions>),
    )
    .await
    .ok()?
    .ok()?;

    info.network_settings
        .and_then(|net| net.ports)
        .and_then(|mut ports| {
            ports
                .remove(&format!("{CONTAINER_PORT}/tcp"))
                .and_then(|bindings| bindings.and_then(|b| b.into_iter().next()))
        })
        .and_then(|binding| binding.host_port)
        .and_then(|port| port.parse::<u16>().ok())
}

/// The tail of the container log, for an error a user can act on.
async fn container_logs(docker: &Docker) -> String {
    let options = LogsOptions {
        stdout: true,
        stderr: true,
        tail: "20".to_string(),
        ..Default::default()
    };
    let stream = docker.logs(CONTAINER_NAME, Some(options));
    let mut stream = std::pin::pin!(stream);
    let read = async {
        let mut text = String::new();
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(line) => text.push_str(&line.to_string()),
                Err(error) => return format!("could not read the container log: {error}"),
            }
        }
        text
    };
    let text = match tokio::time::timeout(PROBE_TIMEOUT, read).await {
        Ok(text) => text.trim().to_string(),
        Err(_) => return "reading the container log timed out".to_string(),
    };
    if text.is_empty() {
        "the container log printed nothing".to_string()
    } else {
        text
    }
}

/// The image a start runs: the crate's own version unless the environment names
/// another.
fn engine_image() -> String {
    match std::env::var(IMAGE_OVERRIDE_ENV) {
        Ok(value) if !value.trim().is_empty() => value.trim().to_string(),
        _ => format!("{IMAGE_REPOSITORY}:{}", env!("CARGO_PKG_VERSION")),
    }
}

/// Registry credentials for a private image, from `SITESURVEYOR_REGISTRY_AUTH`
/// as `username:token`. Anonymous pulls work for a public package.
fn registry_auth() -> Option<DockerCredentials> {
    let raw = std::env::var(REGISTRY_AUTH_ENV).ok()?;
    let (username, token) = raw.split_once(':')?;
    Some(DockerCredentials {
        username: Some(username.to_string()),
        password: Some(token.to_string()),
        ..Default::default()
    })
}

/// Pulls the image, so a tag that moved (a republished release) or a
/// locally built lookalike is verified against the registry instead of
/// trusted by name. When the pull fails but an image is already local,
/// that image is used and the pull failure is streamed to the page —
/// an offline start beats no start.
///
/// Pull progress streams to the page as `engine://pull-progress` events, so a
/// first start shows a live line instead of a frozen button. This is where a
/// wrong tag, a private package and a blocked network surface, so the message
/// has to say which of the three it was.
async fn ensure_image(app: &AppHandle, docker: &Docker, image: &str) -> Result<(), String> {
    let inspect = tokio::time::timeout(
        PROBE_TIMEOUT,
        docker.inspect_image(image, None::<InspectImageOptions>),
    )
    .await;
    let local_exists = match inspect {
        Ok(Ok(_)) => true,
        Ok(Err(error)) if !is_not_found(&error) => {
            // Present but not readable is still a daemon problem, not a pull.
            return Err(format!("could not inspect {image}: {error}"));
        }
        _ => false,
    };

    let options = CreateImageOptions {
        from_image: Some(image.to_string()),
        ..Default::default()
    };
    let mut stream = std::pin::pin!(docker.create_image(Some(options), None, registry_auth()));

    // The whole pull sits inside the timeout: a registry that accepts the
    // connection and then stalls must not hang the start forever.
    let pull = async {
        while let Some(item) = stream.next().await {
            let info = item?;
            let status = info.status.unwrap_or_default();
            // An up-to-date pull is a daemon round-trip, not news: saying so
            // on every start would put a pull line in the log every open.
            if status.contains("up to date") {
                continue;
            }
            let _ = app.emit(
                "engine://pull-progress",
                serde_json::json!({
                    "image": image,
                    "status": status,
                    "progress": info.progress_detail.map(|d| serde_json::json!({
                        "current": d.current, "total": d.total,
                    })),
                }),
            );
        }
        Ok::<(), bollard::errors::Error>(())
    };

    // Wrap the whole pull in the pull timeout: a stalled registry must not
    // hang the start forever.
    let local_fallback = |why: String| {
        let _ = app.emit(
            "engine://pull-progress",
            serde_json::json!({
                "image": image,
                "status": format!("{why}; using the local {image}"),
            }),
        );
    };

    match tokio::time::timeout(PULL_TIMEOUT, pull).await {
        Ok(Ok(())) => Ok(()),
        // A private package is actionable even when a stale local image
        // exists — say so instead of silently running the old bits.
        Ok(Err(error)) if is_unauthorized(&error) => Err(format!(
            "could not pull {image}: the registry asked for a login, so the package is private. Make {IMAGE_REPOSITORY} public, point {IMAGE_OVERRIDE_ENV} at a public image, or set {REGISTRY_AUTH_ENV} to username:token."
        )),
        Ok(Err(error)) if local_exists => {
            local_fallback(format!("pull failed ({error})"));
            Ok(())
        }
        Ok(Err(error)) => Err(format!(
            "could not pull {image}: {error}. Check the network connection and that the tag exists."
        )),
        Err(_) if local_exists => {
            local_fallback(format!(
                "pull did not finish within {} seconds",
                PULL_TIMEOUT.as_secs()
            ));
            Ok(())
        }
        Err(_) => Err(format!(
            "pulling {image} did not finish within {} seconds. Check the connection and try again.",
            PULL_TIMEOUT.as_secs()
        )),
    }
}

/// `<app data>/engine`: everything the shell keeps for the engine lives here,
/// beside the state directory it mounts.
fn engine_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("could not resolve the app data directory: {error}"))?;
    Ok(base.join("engine"))
}

/// The directory mounted at `/state`: the engine's workspace — folders,
/// outputs, settings. It outlives the container on purpose, so a new image
/// still finds the projects a user already has.
fn state_dir(engine_dir: &Path) -> Result<PathBuf, String> {
    let path = engine_dir.join("state");
    std::fs::create_dir_all(&path)
        .map_err(|error| format!("could not create {}: {error}", path.display()))?;
    Ok(path)
}

/// Where the engine's shared secret is kept.
fn token_path(engine_dir: &Path) -> PathBuf {
    engine_dir.join("token")
}

/// The token a previous run stored, if the file still holds one.
fn read_token(app: &AppHandle) -> Option<String> {
    let path = token_path(&engine_dir(app).ok()?);
    let stored = std::fs::read_to_string(path).ok()?;
    normalise_token(&stored)
}

/// A token as this module writes it, or nothing for anything else in the file.
///
/// The check matters because the file is plain text a user can open: a truncated
/// or hand-edited token would start a container the page cannot authenticate
/// against, and asking for a new container is better than that.
fn normalise_token(text: &str) -> Option<String> {
    let token = text.trim();
    (token.len() == TOKEN_LEN && token.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| token.to_string())
}

/// The token to start the container with: the stored one when it is there, a
/// fresh one written to the token file otherwise.
///
/// Written before `docker run` and never regenerated, because the environment
/// of a running container cannot be changed: a token that moved would leave the
/// page locked out of the engine that is already up.
fn ensure_token(engine_dir: &Path) -> Result<String, String> {
    let path = token_path(engine_dir);

    if let Ok(text) = std::fs::read_to_string(&path) {
        if let Some(token) = normalise_token(&text) {
            return Ok(token);
        }
    }

    let token = generate_token();
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        // mode applies at creation, so the secret is never world-readable;
        // the set_permissions below repairs a pre-existing loose file.
        std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&path)
            .and_then(|mut file| std::io::Write::write_all(&mut file, token.as_bytes()))
            .map_err(|error| format!("could not write {}: {error}", path.display()))?;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&path, &token)
            .map_err(|error| format!("could not write {}: {error}", path.display()))?;
    }
    Ok(token)
}

/// A fresh 48 hex character token, from the operating system's CSPRNG
/// (getrandom: BCryptGenRandom on Windows, getrandom(2) on unix).
fn generate_token() -> String {
    let mut bytes = [0u8; TOKEN_LEN / 2];
    getrandom::fill(&mut bytes).expect("OS randomness for the engine token");
    let mut token = String::with_capacity(TOKEN_LEN);
    for byte in bytes {
        token.push_str(&format!("{byte:02x}"));
    }
    token
}

/// A free loopback port for the host side of the mapping.
///
/// The listener is bound and dropped rather than kept: docker has to bind the
/// port itself, and holding it here would stop the container starting. That gap
/// is why the host side is never the fixed 8642 — 8642 belongs to the container
/// and, on the host, to whatever else the user already runs there.
fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|error| format!("could not find a free port on 127.0.0.1: {error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("could not read the port docker should publish: {error}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// Whether the engine answers `/health` yet, polling for up to [`READY_TIMEOUT`].
/// Async: the blocking socket probe runs on the blocking pool, not a tokio worker.
async fn engine_is_ready(port: u16) -> bool {
    let deadline = tokio::time::Instant::now() + READY_TIMEOUT;
    while tokio::time::Instant::now() < deadline {
        let answers = tokio::task::spawn_blocking(move || health_answers(port))
            .await
            .unwrap_or(false);
        if answers {
            return true;
        }
        tokio::time::sleep(READY_INTERVAL).await;
    }
    false
}

/// One plain HTTP/1.1 request over a raw socket, answered `200` or not.
///
/// The engine only has to say `200`. An HTTP client would be a dependency for a
/// status line, and the shell is not the caller that talks to the engine's API:
/// the page is.
fn health_answers(port: u16) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, READY_INTERVAL) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(READY_INTERVAL));
    let _ = stream.set_write_timeout(Some(READY_INTERVAL));

    let request = format!(
        "GET {HEALTH_ROUTE} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }

    // Only the status line is needed: waiting for the whole body would hold the
    // caller up on an engine that is slow to render its health document.
    let mut response = Vec::new();
    let mut buffer = [0u8; 256];
    while !response.contains(&b'\n') && response.len() < 1024 {
        match stream.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(read) => response.extend_from_slice(&buffer[..read]),
        }
    }

    let response = String::from_utf8_lossy(&response);
    let status_line = response.lines().next().unwrap_or_default();
    // "HTTP/1.1 200 OK"
    let mut parts = status_line.split_whitespace();
    parts.next();
    parts.next() == Some("200")
}

/// The last failure, or nothing.
fn last_error() -> Option<String> {
    match LAST_ERROR.lock() {
        Ok(state) => state.clone(),
        Err(poisoned) => poisoned.into_inner().clone(),
    }
}

/// Records or clears the last failure. Never panics on a poisoned lock: a
/// status probe that has already failed must still be able to answer.
fn set_last_error(error: Option<String>) {
    match LAST_ERROR.lock() {
        Ok(mut state) => *state = error,
        Err(poisoned) => *poisoned.into_inner() = error,
    }
}

/// The container's memory cap. The shell's own Rust backend runs in this
/// process on the host, so the container — which only carries the EO engine —
/// gets a fixed, modest slice rather than the machine's whole memory.
const MEMORY_ENV: &str = "SITESURVEYOR_ENGINE_MEMORY";
const MEMORY_DEFAULT: &str = "1g";

/// The container's CPU cap, in cores.
const CPUS_ENV: &str = "SITESURVEYOR_ENGINE_CPUS";
const CPUS_DEFAULT: &str = "2";

/// The container's process cap, so a runaway engine cannot fork-bomb the host.
const PIDS_ENV: &str = "SITESURVEYOR_ENGINE_PIDS_LIMIT";
const PIDS_DEFAULT: &str = "512";

/// Log rotation for the container: a long survey writes a lot, and an
/// unbounded json-file would grow until the disk fills.
const LOG_MAX_SIZE: &str = "10m";
const LOG_MAX_FILE: &str = "3";

/// An environment override, or the default when it is unset or blank.
fn env_or(name: &str, default: &str) -> String {
    match std::env::var(name) {
        Ok(value) if !value.trim().is_empty() => value.trim().to_string(),
        _ => default.to_string(),
    }
}

/// A memory cap like `1g` / `512m` in bytes.
fn memory_bytes(cap: &str) -> i64 {
    let trimmed = cap.trim().to_lowercase();
    let last = trimmed.chars().last();
    let (digits, multiplier) = match last.map(|c| (c.is_ascii_digit(), c)) {
        Some((true, _)) => (trimmed.as_str(), 1i64),
        Some((false, 'k')) => (&trimmed[..trimmed.len() - 1], 1024),
        Some((false, 'm')) => (&trimmed[..trimmed.len() - 1], 1024 * 1024),
        Some((false, 'g')) => (&trimmed[..trimmed.len() - 1], 1024 * 1024 * 1024),
        _ => (trimmed.as_str(), 1),
    };
    digits.parse::<i64>().unwrap_or(1024 * 1024 * 1024) * multiplier
}

/// The container's host config: one fixed-name container, capped and
/// log-bounded, published on loopback only, reused across windows and launches
/// rather than started per request. Restart policy `no` keeps the lifecycle in
/// this module's hands — start on demand, remove on exit.
fn host_config(volume: &str, port: u16) -> HostConfig {
    let mut port_bindings = std::collections::HashMap::new();
    port_bindings.insert(
        format!("{CONTAINER_PORT}/tcp"),
        Some(vec![PortBinding {
            host_ip: Some("127.0.0.1".to_string()),
            host_port: Some(port.to_string()),
        }]),
    );

    let mut log_config_map = std::collections::HashMap::new();
    log_config_map.insert("max-size".to_string(), LOG_MAX_SIZE.to_string());
    log_config_map.insert("max-file".to_string(), LOG_MAX_FILE.to_string());

    let cpus: f64 = env_or(CPUS_ENV, CPUS_DEFAULT).parse().unwrap_or(2.0);

    HostConfig {
        binds: Some(vec![volume.to_string()]),
        port_bindings: Some(port_bindings),
        memory: Some(memory_bytes(&env_or(MEMORY_ENV, MEMORY_DEFAULT))),
        nano_cpus: Some((cpus * 1_000_000_000.0) as i64),
        pids_limit: Some(env_or(PIDS_ENV, PIDS_DEFAULT).parse().unwrap_or(512)),
        restart_policy: Some(RestartPolicy {
            name: Some(RestartPolicyNameEnum::NO),
            ..Default::default()
        }),
        log_config: Some(HostConfigLogConfig {
            typ: Some("json-file".to_string()),
            config: Some(log_config_map),
        }),
        ..Default::default()
    }
}

/// Reads the engine's state without touching it.
async fn probe_status(app: &AppHandle) -> EngineStatus {
    let mut status = EngineStatus::new(&engine_image(), read_token(app));

    match runtime_available().await {
        Ok(found) => {
            status.docker = true;
            status.runtime = found.runtime.to_string();
            if container_running(&found.docker).await {
                status.running = true;
                status.port = published_port(&found.docker).await;
                if status.port.is_none() {
                    status.error = Some(format!(
                        "the {CONTAINER_NAME} container is running but publishes no port"
                    ));
                }
            }
        }
        Err(error) => status.error = Some(error),
    }

    // A live fact beats history: only report the stored failure while nothing
    // else explains the state on screen.
    if status.error.is_none() {
        status.error = last_error();
    }

    status
}

/// Starts the engine, or reuses the one that is already up, and waits for it to
/// answer. The failure is recorded for `engine_status` as well as returned.
async fn start_engine(app: &AppHandle) -> Result<EngineStatus, String> {
    match start_container(app).await {
        Ok(status) => {
            set_last_error(None);
            Ok(status)
        }
        Err(error) => {
            set_last_error(Some(error.clone()));
            Err(error)
        }
    }
}

/// The work behind `engine_start`, with no status bookkeeping.
async fn start_container(app: &AppHandle) -> Result<EngineStatus, String> {
    let _start_guard = START_LOCK.lock().await;
    let image = engine_image();
    let found = runtime_available().await?;
    let docker = &found.docker;

    let engine_dir = engine_dir(app)?;
    let state = state_dir(&engine_dir)?;
    let token = ensure_token(&engine_dir)?;
    seed_script_scaffold(&state)?;

    // Reuse first, pull only when recreating: a container of that name that
    // is already up was started by an earlier launch, and reusing it is pure
    // inspects — no registry round-trip, so a stalled registry cannot add
    // minutes to every start of an already-running engine. Its port and its
    // token were fixed at create time, so reuse both — the page needs the
    // token the engine actually has — and only check that the engine behind
    // them is alive. But only when it runs the image this start wants, by
    // name and by ID: a container from an older shell release would otherwise
    // keep answering with its old binary forever while the status line
    // reports the new image, and a rebuilt image under the same tag (the local
    // dev loop) is the same trap. A mismatch falls through to recreate
    // below, with the old container untouched until the new image is in hand.
    if container_running(docker).await
        && image_matches(container_image(docker).await.as_deref(), &image)
        && image_ids_match(
            container_image_id(docker).await.as_deref(),
            local_image_id(docker, &image).await.as_deref(),
        )
    {
        let token = container_env_token(docker).await.unwrap_or(token);
        let port = published_port(docker).await.ok_or_else(|| {
            format!("the {CONTAINER_NAME} container is running but publishes no port")
        })?;

        if !engine_is_ready(port).await {
            return Err(format!(
                "the {CONTAINER_NAME} container is running on 127.0.0.1:{port} but {HEALTH_ROUTE} did not answer within {} seconds. Last log lines:\n{}",
                READY_TIMEOUT.as_secs(),
                container_logs(docker).await
            ));
        }

        return Ok(EngineStatus::up(&image, token, port, found.runtime));
    }

    // Recreating: pull first, so freshness is decided against the image as it
    // is now, not as it was when some earlier launch fetched it. A failed pull
    // with no local image errors; with one, the local image is used and the
    // failure is streamed to the page.
    ensure_image(app, docker, &image).await?;

    // A stopped container keeps the name and create refuses a name that
    // exists, so anything left behind — by a crash, by a quit that could not
    // reach the daemon — goes first. A failure here means there was nothing
    // to remove.
    let _ = tokio::time::timeout(
        REMOVE_TIMEOUT,
        docker.remove_container(
            CONTAINER_NAME,
            Some(RemoveContainerOptions {
                force: true,
                ..Default::default()
            }),
        ),
    )
    .await;

    let port = free_port()?;
    let token_env = format!("ENGINE_API_TOKEN={token}");
    let volume = format!("{}:{STATE_MOUNT}", state.display());

    let config = ContainerCreateBody {
        image: Some(image.clone()),
        env: Some(vec![token_env]),
        host_config: Some(host_config(&volume, port)),
        ..Default::default()
    };
    let options = CreateContainerOptions {
        name: Some(CONTAINER_NAME.to_string()),
        ..Default::default()
    };

    tokio::time::timeout(RUN_TIMEOUT, docker.create_container(Some(options), config))
        .await
        .map_err(|_| {
            format!(
                "creating the {CONTAINER_NAME} container did not finish within {} seconds",
                RUN_TIMEOUT.as_secs()
            )
        })?
        .map_err(|error| format!("could not create the engine container: {error}"))?;

    tokio::time::timeout(
        RUN_TIMEOUT,
        docker.start_container(CONTAINER_NAME, None::<StartContainerOptions>),
    )
    .await
    .map_err(|_| {
        format!(
            "starting the {CONTAINER_NAME} container did not finish within {} seconds",
            RUN_TIMEOUT.as_secs()
        )
    })?
    .map_err(|error| format!("could not start the engine container: {error}"))?;

    if !engine_is_ready(port).await {
        return Err(format!(
            "the engine container started but {HEALTH_ROUTE} did not answer on 127.0.0.1:{port} within {} seconds. Last log lines:\n{}",
            READY_TIMEOUT.as_secs(),
            container_logs(docker).await
        ));
    }

    Ok(EngineStatus::up(&image, token, port, found.runtime))
}

/// Stops the engine container.
///
/// Synchronous on purpose: this is what `lib.rs` calls from `RunEvent::Exit`,
/// where the app's own runtime is already shutting down, so the remove runs on
/// a throwaway current-thread runtime. A container would otherwise outlive the
/// app that started it.
pub fn stop_container() -> Result<(), String> {
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            return Err(format!(
                "could not start a runtime to stop the engine: {error}"
            ))
        }
    };

    runtime.block_on(async {
        match client().await {
            Ok(found) => {
                let result = tokio::time::timeout(
                    REMOVE_TIMEOUT,
                    found.docker.remove_container(
                        CONTAINER_NAME,
                        Some(RemoveContainerOptions {
                            force: true,
                            ..Default::default()
                        }),
                    ),
                )
                .await;
                match result {
                    Ok(Ok(_)) => {
                        set_last_error(None);
                        Ok(())
                    }
                    // Nothing to stop: the outcome the stop wanted anyway.
                    Ok(Err(error)) if is_not_found(&error) => {
                        set_last_error(None);
                        Ok(())
                    }
                    Ok(Err(error)) => {
                        let message = format!("could not stop the engine container: {error}");
                        set_last_error(Some(message.clone()));
                        Err(message)
                    }
                    Err(_) => {
                        let message = format!(
                            "stopping the engine container did not finish within {} seconds",
                            REMOVE_TIMEOUT.as_secs()
                        );
                        set_last_error(Some(message.clone()));
                        Err(message)
                    }
                }
            }
            // No runtime means no container of ours to leave behind.
            Err(_) => {
                set_last_error(None);
                Ok(())
            }
        }
    })
}

/// Reads the engine's state and never changes it: runtime availability, whether
/// the container is up, its published port, the stored token, the image and the
/// last failure. The page calls this to decide what to show — including the
/// sentence that asks the user to install a runtime — so it must not pull,
/// start or remove anything.
#[tauri::command]
pub async fn engine_status(app: AppHandle) -> EngineStatus {
    probe_status(&app).await
}

/// Starts the engine container — pulling the image if it is missing, reusing a
/// container that is already running — and returns once `/health` answers.
#[tauri::command]
pub async fn engine_start(app: AppHandle) -> Result<EngineStatus, String> {
    start_engine(&app).await
}

/// Stops the engine container.
#[tauri::command]
pub async fn engine_stop(_app: AppHandle) -> Result<(), String> {
    let _start_guard = START_LOCK.lock().await;
    stop_container_async().await
}

/// The async work behind `engine_stop`. The sync `stop_container` builds its
/// own current-thread runtime and calls `block_on` — calling that from a
/// Tauri command (already on the app runtime) panics with "Cannot start a
/// runtime from within a runtime", so the command path awaits here instead.
/// The sync variant stays for `RunEvent::Exit`, where no runtime exists yet.
async fn stop_container_async() -> Result<(), String> {
    let found = match client().await {
        Ok(found) => found,
        // No runtime means no container of ours to leave behind.
        Err(_) => {
            set_last_error(None);
            return Ok(());
        }
    };
    let result = tokio::time::timeout(
        REMOVE_TIMEOUT,
        found.docker.remove_container(
            CONTAINER_NAME,
            Some(RemoveContainerOptions {
                force: true,
                ..Default::default()
            }),
        ),
    )
    .await;
    match result {
        Ok(Ok(_)) => {
            set_last_error(None);
            Ok(())
        }
        // Nothing to stop: the outcome the stop wanted anyway.
        Ok(Err(error)) if is_not_found(&error) => {
            set_last_error(None);
            Ok(())
        }
        Ok(Err(error)) => {
            let message = format!("could not stop the engine container: {error}");
            set_last_error(Some(message.clone()));
            Err(message)
        }
        Err(_) => {
            let message = format!(
                "stopping the engine container did not finish within {} seconds",
                REMOVE_TIMEOUT.as_secs()
            );
            set_last_error(Some(message.clone()));
            Err(message)
        }
    }
}

/// One snapshot of the engine container's CPU and memory, for the Sandbox's
/// status strip. Errors (no runtime, container not running) answer as
/// `Ok(None)` so the page simply hides the readout.
#[tauri::command]
pub async fn engine_stats() -> Option<EngineStats> {
    let found = client().await.ok()?;
    if !container_running(&found.docker).await {
        return None;
    }
    let options = StatsOptions {
        stream: false,
        one_shot: true,
    };
    let mut stream = std::pin::pin!(found.docker.stats(CONTAINER_NAME, Some(options)));
    let stats = match tokio::time::timeout(PROBE_TIMEOUT, stream.next()).await {
        Ok(Some(Ok(stats))) => stats,
        _ => return None,
    };

    let cpu = stats.cpu_stats.unwrap_or_default();
    let precpu = stats.precpu_stats.unwrap_or_default();
    let cpu_delta = cpu
        .cpu_usage
        .as_ref()
        .and_then(|u| u.total_usage)
        .unwrap_or(0) as f64
        - precpu
            .cpu_usage
            .as_ref()
            .and_then(|u| u.total_usage)
            .unwrap_or(0) as f64;
    let system_delta =
        cpu.system_cpu_usage.unwrap_or(0) as f64 - precpu.system_cpu_usage.unwrap_or(0) as f64;
    let online_cpus = cpu.online_cpus.unwrap_or(1) as f64;
    let cpu_percent = if system_delta > 0.0 {
        (cpu_delta / system_delta) * online_cpus * 100.0
    } else {
        0.0
    };

    let memory = stats.memory_stats.unwrap_or_default();
    Some(EngineStats {
        cpu_percent: (cpu_percent * 10.0).round() / 10.0,
        memory_bytes: memory.usage.unwrap_or(0),
        memory_limit: memory.limit.unwrap_or(0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_default_image_carries_the_crate_version() {
        if std::env::var(IMAGE_OVERRIDE_ENV).is_ok() {
            return;
        }

        assert_eq!(
            engine_image(),
            format!("{IMAGE_REPOSITORY}:{}", env!("CARGO_PKG_VERSION"))
        );
    }

    #[test]
    fn a_token_is_48_hex_characters_and_never_repeats() {
        let token = generate_token();
        assert_eq!(token.len(), TOKEN_LEN);
        assert!(token.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert!(normalise_token(&token).is_some());
        assert_ne!(token, generate_token());
    }

    #[test]
    fn only_a_whole_token_is_accepted_from_the_file() {
        let token = "a".repeat(TOKEN_LEN);
        assert_eq!(normalise_token(&format!(" {token}\n")), Some(token.clone()));
        assert_eq!(normalise_token(&"a".repeat(TOKEN_LEN - 1)), None);
        assert_eq!(normalise_token(""), None);
        assert_eq!(normalise_token(&format!("{token}z")), None);
    }

    #[test]
    fn a_free_port_is_a_bindable_one() {
        let port = free_port().expect("a free port");
        assert!(port > 0);
        assert!(!health_answers(port), "nothing listens on a free port");
    }

    #[test]
    fn kiri_is_probed_before_docker_desktop() {
        let endpoints = candidate_endpoints();
        #[cfg(windows)]
        {
            assert_eq!(endpoints[0].0, "kiri");
            assert!(matches!(&endpoints[0].1, Endpoint::Npipe(p) if p.contains("kiri")));
            assert_eq!(endpoints[1].0, "docker");
        }
        #[cfg(target_os = "macos")]
        {
            assert_eq!(endpoints[0].0, "kiri");
            assert!(matches!(&endpoints[0].1, Endpoint::Unix(p) if p.contains(".kiri")));
            assert_eq!(endpoints[1].0, "docker");
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            assert_eq!(endpoints[0].0, "kiri");
            assert!(matches!(&endpoints[0].1, Endpoint::Unix(p) if p == "/run/kiri/docker.sock"));
            assert_eq!(endpoints[1].0, "docker");
        }
    }

    #[test]
    fn memory_caps_parse_to_bytes() {
        assert_eq!(memory_bytes("1g"), 1024 * 1024 * 1024);
        assert_eq!(memory_bytes("512m"), 512 * 1024 * 1024);
        assert_eq!(memory_bytes("256k"), 256 * 1024);
        assert_eq!(memory_bytes("1073741824"), 1073741824);
        assert_eq!(memory_bytes("bogus"), 1024 * 1024 * 1024);
    }

    #[test]
    fn the_engine_container_is_capped_log_bounded_and_loopback_only() {
        let host = host_config("/state:/state", 48642);
        assert_eq!(host.memory, Some(1024 * 1024 * 1024));
        assert_eq!(host.nano_cpus, Some(2_000_000_000));
        assert_eq!(host.pids_limit, Some(512));
        assert_eq!(
            host.restart_policy.and_then(|p| p.name),
            Some(RestartPolicyNameEnum::NO)
        );
        let log = host.log_config.expect("log config");
        assert_eq!(log.typ.as_deref(), Some("json-file"));
        let config = log.config.expect("log opts");
        assert_eq!(config.get("max-size").map(String::as_str), Some("10m"));
        assert_eq!(config.get("max-file").map(String::as_str), Some("3"));

        let bindings = host.port_bindings.expect("port bindings");
        let binding = bindings
            .get(&format!("{CONTAINER_PORT}/tcp"))
            .and_then(|b| b.as_ref())
            .and_then(|b| b.first())
            .expect("a binding");
        assert_eq!(binding.host_ip.as_deref(), Some("127.0.0.1"));
        assert_eq!(binding.host_port.as_deref(), Some("48642"));

        assert_eq!(host.binds, Some(vec!["/state:/state".to_string()]));
    }
}

/// How long a custom script may run before the shell kills it.
const SCRIPT_RUN_TIMEOUT: Duration = Duration::from_secs(300);

/// How long `rustc` may take to compile one script.
const SCRIPT_COMPILE_TIMEOUT: Duration = Duration::from_secs(300);

/// Joins `relative` onto the engine state dir, refusing anything that leaves
/// it (`..`, absolute paths, drive letters).
fn state_path(state: &Path, relative: &str) -> Result<PathBuf, String> {
    let trimmed = relative.trim().replace("\\", "/");
    let bytes = trimmed.as_bytes();
    if trimmed.contains('\0')
        || (bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic())
        || trimmed.starts_with('/')
    {
        return Err(format!("'{relative}' is not a workspace path"));
    }
    let mut resolved = state.to_path_buf();
    for component in Path::new(&trimmed).components() {
        match component {
            std::path::Component::Normal(part) => resolved.push(part),
            std::path::Component::CurDir => {}
            _ => return Err(format!("'{relative}' leaves the workspace")),
        }
    }
    // Containment on the real filesystem too: a symlink planted inside the
    // workspace must not let a script path read or write outside it. Check the
    // deepest existing ancestor, so not-yet-created targets are covered.
    if let Ok(real_state) = state.canonicalize() {
        let mut ancestor = resolved.clone();
        while !ancestor.exists() {
            match ancestor.parent() {
                Some(parent) => ancestor = parent.to_path_buf(),
                None => break,
            }
        }
        let real = ancestor.canonicalize().unwrap_or(ancestor);
        if !real.starts_with(&real_state) {
            return Err(format!("'{relative}' leaves the workspace"));
        }
    }
    Ok(resolved)
}

/// Reads a child's pipe to the end on its own thread.
fn drain<R>(pipe: Option<R>) -> std::thread::JoinHandle<String>
where
    R: Read + Send + 'static,
{
    std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_string(&mut text);
        }
        text
    })
}

/// Runs a host command with the console window suppressed and a timeout,
/// returning its combined output.
fn run_host(args: &[&str], timeout: Duration) -> Result<String, String> {
    run_host_in(None, args, timeout)
}

fn run_host_in(cwd: Option<&Path>, args: &[&str], timeout: Duration) -> Result<String, String> {
    use std::process::{Command, Stdio};
    let mut command = Command::new(args[0]);
    command
        .args(&args[1..])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("could not run {}: {error}", args[0]))?;
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(error) => return Err(format!("could not wait for {}: {error}", args[0])),
        }
    };
    let out = stdout.join().unwrap_or_default();
    let err = stderr.join().unwrap_or_default();
    match status {
        Some(status) if status.success() => Ok(format!("{out}{err}")),
        Some(status) => Err(format!(
            "{} exited {}: {}{}",
            args[0],
            status.code().unwrap_or(-1),
            out,
            err
        )),
        None => Err(format!(
            "{} did not finish within {} seconds",
            args[0],
            timeout.as_secs()
        )),
    }
}

/// Compiles and runs one Rust script from the engine's `scripts/` folder.
///
/// The engine container deliberately carries no toolchain, so the algorithm is
/// compiled and run by the shell on the host (the shell is itself a Rust
/// binary): `rustc` builds `scripts/<name>.rs` into a scratch binary and the
/// shell runs it with the workspace state dir as its working directory, so the
/// script reads and writes the same folders the engine serves. Output streams
/// to the page as `sandbox://script-log` events. A machine without a Rust
/// toolchain gets a sentence that says to install one — nothing is pulled and
/// no second container is started.
/// Seed the Cargo script project on first start: `scripts/Cargo.toml` with
/// `tiff` + `serde_json` so a script under `scripts/src/bin/` can do real
/// raster work, which a bare `rustc` single file (std only) cannot. Never
/// overwrites: an existing `Cargo.toml` is the user's own project now.
fn seed_script_scaffold(state: &Path) -> Result<(), String> {
    let scripts = state.join("scripts");
    if scripts.join("Cargo.toml").is_file() {
        return Ok(());
    }
    let bins = scripts.join("src").join("bin");
    std::fs::create_dir_all(&bins)
        .map_err(|error| format!("could not create {}: {error}", bins.display()))?;
    let write = |relative: &str, text: &str| -> Result<(), String> {
        let target = scripts.join(relative);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| format!("could not create {}: {error}", parent.display()))?;
        }
        std::fs::write(&target, text)
            .map_err(|error| format!("could not seed {}: {error}", target.display()))
    };
    write(
        "Cargo.toml",
        "[package]\nname = \"sandbox-scripts\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\ntiff = \"0.9\"\nserde = { version = \"1\", features = [\"derive\"] }\nserde_json = \"1\"\n",
    )?;
    write(
        "src/lib.rs",
        "//! Shared helpers for Sandbox scripts. Scripts run with the workspace\n//! as working directory, so paths like `data/raw` and `outputs` are\n//! relative to the project being surveyed.\n",
    )?;
    write(
        "src/bin/hello.rs",
        "fn main() {\n    println!(\"hello from the Sandbox cargo project\");\n    match std::fs::read_dir(\"data/raw\") {\n        Ok(entries) => println!(\"{} entr(ies) in data/raw\", entries.count()),\n        Err(error) => println!(\"no data/raw yet: {error}\"),\n    }\n}\n",
    )?;
    write(
        "README.md",
        "# Sandbox scripts\n\nTwo ways to write Rust here:\n\n- **Single file** (`scripts/<name>.rs`): compiled with bare `rustc`, std only. Quick checks.\n- **Cargo project** (`scripts/src/bin/<name>.rs`): built with Cargo using the\n  dependencies in `Cargo.toml` (`tiff`, `serde`, `serde_json` are seeded;\n  add your own). The first build downloads crates; later builds reuse the cache.\n\nScripts run with the workspace root as working directory, so read and\nwrite `data/raw`, `data/external`, `outputs` and `scripts` by relative path.\n",
    )?;
    Ok(())
}

/// Is this path a Cargo bin of the seeded project (not a single-file script)?
fn is_cargo_bin(path: &str, cargo_toml: &Path) -> bool {
    path.starts_with("scripts/src/bin/") && cargo_toml.is_file()
}

/// The question the confirmation dialog asks. Its own function so the wording —
/// which names the exact path, not a bare file name — can be checked without a
/// webview or a person clicking.
fn script_confirmation(path: &str) -> String {
    format!(
        "Run '{path}'?\n\nThe script is compiled and run on this machine with your user's \
         permissions: it can read, write and delete anything you can. Only continue if you \
         have read what it does."
    )
}

#[tauri::command]
pub async fn sandbox_run_script(
    app: AppHandle,
    path: String,
    workspace: Option<String>,
) -> Result<String, String> {
    // Ask a person before anything is compiled or run. A file under `scripts/`
    // is not code the user typed into something they trust: the engine writes
    // `scripts/*.rs` — and `scripts/Cargo.toml`, whose `build.rs` and proc
    // macros `cargo run` also executes — through its own HTTP API, and the page
    // holds the engine token that API answers to. Running it would turn a
    // webview that got itself compromised into code execution with the user's
    // permissions, so the shell asks through a native dialog the page cannot
    // answer for, and shells out to nothing unless OK is clicked.
    //
    // `blocking_show` waits for that click, so it must not sit on the main
    // thread: it gets its own blocking task, and `app` is cloned for it because
    // the run below still needs the original.
    let ask = app.clone();
    let ask_path = path.clone();
    let confirmed = tauri::async_runtime::spawn_blocking(move || {
        ask.dialog()
            .message(script_confirmation(&ask_path))
            .title("Run this script?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show()
    })
    .await
    // Fail closed: a dialog that could not open is not a yes.
    .unwrap_or(false);
    if !confirmed {
        return Err("the script was not run: no confirmation".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || run_script(&app, &path, workspace.as_deref()))
        .await
        .map_err(|error| format!("could not run the script: {error}"))?
}

/// The workspace root a script path lives in — the same rule the engine's
/// `X-Workspace-Id` handling uses: `default` is the state dir itself, any
/// other id is `<state>/workspaces/<id>`. The UI saves scripts into the
/// active workspace, so the shell must look there, not always in `default`.
fn workspace_root(state: &Path, workspace: Option<&str>) -> PathBuf {
    let id = sanitize_workspace_id(workspace.unwrap_or(""));
    if id == "default" {
        state.to_path_buf()
    } else {
        state.join("workspaces").join(id)
    }
}

/// Mirrors the engine's `sanitize_workspace_id`: empty, path-y or `..` ids
/// collapse to `default`; anything else keeps a conservative character set.
fn sanitize_workspace_id(raw: &str) -> String {
    let raw = raw.trim();
    if raw.is_empty() || raw.contains('/') || raw.contains('\\') || raw.contains("..") {
        return "default".to_string();
    }
    let cleaned: String = raw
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
    // Mirror the engine's sanitize exactly, dots included, so the shell and
    // the engine always agree on which folder an id means.
    let cleaned = cleaned.trim_matches('.').to_string();
    if cleaned.is_empty() {
        "default".to_string()
    } else {
        cleaned
    }
}

fn run_script(app: &AppHandle, path: &str, workspace: Option<&str>) -> Result<String, String> {
    let emit = |line: String| {
        let _ = app.emit("sandbox://script-log", line);
    };

    if !path.starts_with("scripts/") || !path.ends_with(".rs") {
        return Err(format!("'{path}' is not a script under scripts/"));
    }

    let engine_dir = engine_dir(app)?;
    let state = state_dir(&engine_dir)?;
    let ws = workspace_root(&state, workspace);
    let source = state_path(&ws, path)?;
    if !source.is_file() {
        return Err(format!("no script '{path}' in the workspace"));
    }

    // Toolchain check first: a clear sentence beats a compile error.
    match run_host(&["rustc", "--version"], PROBE_TIMEOUT) {
        Ok(_) => {}
        Err(_) => {
            return Err(
                "no Rust toolchain on this machine: install one from rustup.rs, then run the script again. The engine container stays toolchain-free on purpose."
                    .to_string(),
            )
        }
    }

    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("script");

    // Cargo bins (`scripts/src/bin/<name>.rs` in the seeded project) get
    // crates; single files under `scripts/` stay bare-rustc std-only.
    let cargo_toml = ws.join("scripts").join("Cargo.toml");
    if is_cargo_bin(path, &cargo_toml) {
        if run_host(&["cargo", "--version"], PROBE_TIMEOUT).is_err() {
            return Err(
                "no Cargo on this machine: install the Rust toolchain from rustup.rs, then run the script again. The engine container stays toolchain-free on purpose."
                    .to_string(),
            );
        }
        let toml = cargo_toml
            .to_str()
            .ok_or("script path is not UTF-8")?
            .to_string();
        let target_dir = ws.join("scripts").join(".target");
        let target_dir = target_dir
            .to_str()
            .ok_or("script path is not UTF-8")?
            .to_string();
        emit(format!(
            "cargo run --bin {stem} (cwd = workspace; first build downloads crates) …"
        ));
        let run = run_host_in(
            Some(&ws),
            &[
                "cargo",
                "run",
                "--quiet",
                "--manifest-path",
                &toml,
                "--target-dir",
                &target_dir,
                "--bin",
                stem,
            ],
            SCRIPT_RUN_TIMEOUT,
        );
        return match run {
            Ok(output) => {
                for line in output.lines().take(400) {
                    emit(line.to_string());
                }
                emit(format!("done: {path} exited 0"));
                Ok(format!("{path} ran to completion"))
            }
            Err(output) => {
                for line in output.lines().take(40) {
                    emit(format!("cargo: {line}"));
                }
                Err(format!("cargo run of {path} failed — see the log"))
            }
        };
    }
    let bin_dir = ws.join("scripts").join(".bin");
    std::fs::create_dir_all(&bin_dir)
        .map_err(|error| format!("could not create {}: {error}", bin_dir.display()))?;
    let binary = bin_dir.join(stem);

    emit(format!("compiling {path} …"));
    let compile = run_host(
        &[
            "rustc",
            "--edition",
            "2021",
            "-O",
            source.to_str().ok_or("script path is not UTF-8")?,
            "-o",
            binary.to_str().ok_or("binary path is not UTF-8")?,
        ],
        SCRIPT_COMPILE_TIMEOUT,
    );
    if let Err(output) = compile {
        for line in output.lines().take(30) {
            emit(format!("rustc: {line}"));
        }
        return Err(format!("compiling {path} failed — see the log"));
    }

    emit(format!("running {path} (cwd = workspace) …"));
    use std::process::{Command, Stdio};
    let mut command = Command::new(&binary);
    command
        .current_dir(&ws)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("could not start the compiled script: {error}"))?;
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    // Stream lines as they arrive: read the pipes on the drain threads is
    // line-buffered enough for a progress readout; the full text lands at the end.
    let deadline = Instant::now() + SCRIPT_RUN_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(error) => return Err(format!("could not wait for the script: {error}")),
        }
    };
    let out = stdout.join().unwrap_or_default();
    let err = stderr.join().unwrap_or_default();
    for line in out.lines().chain(err.lines()).take(400) {
        emit(line.to_string());
    }
    match status {
        Some(status) if status.success() => {
            emit(format!("done: {path} exited 0"));
            Ok(format!("{path} ran to completion"))
        }
        Some(status) => {
            emit(format!("!! {path} exited {}", status.code().unwrap_or(-1)));
            Err(format!("{path} exited {}", status.code().unwrap_or(-1)))
        }
        None => {
            emit(format!(
                "!! {path} killed after {} seconds",
                SCRIPT_RUN_TIMEOUT.as_secs()
            ));
            Err(format!(
                "{path} did not finish within {} seconds",
                SCRIPT_RUN_TIMEOUT.as_secs()
            ))
        }
    }
}

#[cfg(test)]
mod script_tests {
    use super::*;

    #[test]
    fn the_scaffold_seeds_once_and_never_overwrites() {
        let dir =
            std::env::temp_dir().join(format!("sandbox-scaffold-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dir");
        seed_script_scaffold(&dir).expect("seed");
        assert!(dir.join("scripts/Cargo.toml").is_file());
        assert!(dir.join("scripts/src/bin/hello.rs").is_file());
        assert!(dir.join("scripts/README.md").is_file());
        let edited = "# mine
";
        std::fs::write(dir.join("scripts/Cargo.toml"), edited).expect("edit");
        seed_script_scaffold(&dir).expect("reseed");
        assert_eq!(
            std::fs::read_to_string(dir.join("scripts/Cargo.toml")).expect("read"),
            edited
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn cargo_bins_are_only_cargo_bins_with_a_project() {
        let dir = std::env::temp_dir().join(format!("sandbox-cargo-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dir");
        let toml = dir.join("Cargo.toml");
        assert!(!is_cargo_bin("scripts/src/bin/analyse.rs", &toml));
        std::fs::write(&toml, "").expect("toml");
        assert!(is_cargo_bin("scripts/src/bin/analyse.rs", &toml));
        assert!(!is_cargo_bin("scripts/analyse.rs", &toml));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_confirmation_names_the_script_and_what_running_it_means() {
        let text = script_confirmation("scripts/src/bin/analyse.rs");
        // The whole path, not just the file name: the dialog is the last chance
        // to notice that the file about to run is not the one on screen.
        assert!(text.contains("scripts/src/bin/analyse.rs"));
        assert!(text.contains("your user's permissions"));
        assert!(text.contains("read, write and delete"));
    }

    #[test]
    fn a_running_container_is_reused_only_for_the_desired_image() {
        assert!(image_matches(Some("img:2.2.5"), "img:2.2.5"));
        assert!(!image_matches(Some("img:2.2.3"), "img:2.2.5"));
        assert!(!image_matches(None, "img:2.2.5"));
        // Same tag, rebuilt image: the ID is what tells them apart.
        assert!(image_ids_match(Some("sha256:aaa"), Some("sha256:aaa")));
        assert!(!image_ids_match(Some("sha256:aaa"), Some("sha256:bbb")));
        assert!(image_ids_match(None, Some("sha256:bbb")));
    }

    #[test]
    fn script_paths_stay_in_the_workspace() {
        let state = Path::new("/state");
        assert!(state_path(state, "scripts/analyse.rs").is_ok());
        assert!(state_path(state, "../secrets.env").is_err());
        assert!(state_path(state, "scripts/../../etc/passwd").is_err());
        assert!(state_path(state, "/etc/passwd").is_err());
        assert!(state_path(state, "C:/Windows/System32/x.rs").is_err());
    }

    #[test]
    fn workspace_root_scopes_scripts_per_workspace() {
        let state = Path::new("/state");
        assert_eq!(workspace_root(state, None), PathBuf::from("/state"));
        assert_eq!(
            workspace_root(state, Some("default")),
            PathBuf::from("/state")
        );
        assert_eq!(
            workspace_root(state, Some("abc-123")),
            PathBuf::from("/state/workspaces/abc-123")
        );
        // Path-y or traversal ids collapse to the default workspace, never out of state.
        assert_eq!(
            workspace_root(state, Some("../..")),
            PathBuf::from("/state")
        );
        assert_eq!(workspace_root(state, Some("a/b")), PathBuf::from("/state"));
        assert_eq!(workspace_root(state, Some("")), PathBuf::from("/state"));
    }
}
