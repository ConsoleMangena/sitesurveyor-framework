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
//! still reaches for a Python toolchain. A local Docker container is the only
//! way to hand the user the real engine without an installer that carries a
//! Python runtime: the image is built and published once, the shell pulls it
//! and starts it on this machine, and the engine keeps its own dependencies
//! inside. The trade-off is Docker itself — the user has to have it installed
//! and running, so every status probe checks for it and answers with a sentence
//! that says what to do, instead of leaving a Sandbox that silently does
//! nothing.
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

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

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

/// The command the shell drives. On Windows this resolves `docker.exe` on
/// `PATH`: the shell never guesses where Docker was installed.
const DOCKER_BIN: &str = "docker";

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

/// The health route. It is the one route the engine serves without a token,
/// which is what makes it usable as a readiness probe.
const HEALTH_ROUTE: &str = "/health";

/// Docker that has not answered in this long is treated as absent: a daemon
/// that is starting, or a socket that is hanging, must not freeze the Sandbox.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// `docker rm -f` stops a running container before removing it, so it gets
/// longer than a probe.
const REMOVE_TIMEOUT: Duration = Duration::from_secs(30);

/// `docker run -d` returns once the container is created and started; creating
/// a container is a daemon-local operation.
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
/// `docker`, `running`, `port`, `token`, `image` and `error`, so this struct
/// carries no rename attribute. `docker` says whether the user has a usable
/// Docker, and `error` is a sentence — never empty, never a debug dump — that
/// the page can show as it is.
#[derive(Debug, Clone, Serialize)]
pub struct EngineStatus {
    /// Whether `docker` answered, which is what the user has to install first.
    pub docker: bool,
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
    /// A status that has probed nothing yet: no docker, nothing running, the
    /// stored token if there is one.
    fn new(image: &str, token: Option<String>) -> Self {
        Self {
            docker: false,
            running: false,
            port: None,
            token,
            image: image.to_string(),
            error: None,
        }
    }

    /// A status for an engine that is up and answering.
    fn up(image: &str, token: String, port: u16) -> Self {
        Self {
            docker: true,
            running: true,
            port: Some(port),
            token: Some(token),
            image: image.to_string(),
            error: None,
        }
    }
}

/// A `docker` invocation that did not produce a usable answer.
#[derive(Debug)]
enum DockerError {
    /// `docker` is not on `PATH` at all: the user has not installed it.
    Missing,
    /// The command ran and failed, or could not be started.
    Failed(String),
    /// The command was still running when its time ran out.
    Timeout(Duration),
}

/// What a successful `docker` invocation printed.
struct DockerAnswer {
    stdout: String,
    stderr: String,
}

/// Turns a failed invocation into one sentence.
fn describe(error: DockerError) -> String {
    match error {
        DockerError::Missing => format!("{DOCKER_BIN} is not installed"),
        DockerError::Timeout(timeout) => {
            format!(
                "{DOCKER_BIN} did not answer within {} seconds",
                timeout.as_secs()
            )
        }
        DockerError::Failed(detail) => detail,
    }
}

/// A `docker` command with the console window suppressed.
///
/// The shell is a GUI process without a console of its own, so every `docker`
/// child would otherwise flash a console window on the user's screen.
fn docker_command() -> Command {
    let mut command = Command::new(DOCKER_BIN);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW
        command.creation_flags(0x0800_0000);
    }
    command
}

/// Runs `docker` with `args` and returns what it printed, or why it failed.
///
/// Every call is bounded: no probe, pull or start is allowed to hang the shell
/// on a daemon that stopped answering. The two pipes are drained on their own
/// threads, because a child that writes more than a pipe buffer would otherwise
/// block on the write and never be seen to exit.
fn run_docker(args: &[&str], timeout: Duration) -> Result<DockerAnswer, DockerError> {
    let mut child = docker_command()
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => DockerError::Missing,
            _ => DockerError::Failed(format!("could not run {DOCKER_BIN}: {error}")),
        })?;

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
            Ok(None) => std::thread::sleep(READY_INTERVAL),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(DockerError::Failed(format!(
                    "could not wait for {DOCKER_BIN}: {error}"
                )));
            }
        }
    };

    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();

    let Some(status) = status else {
        return Err(DockerError::Timeout(timeout));
    };

    if status.success() {
        return Ok(DockerAnswer { stdout, stderr });
    }

    let detail = match (stderr.trim(), stdout.trim()) {
        ("", "") => "no output".to_string(),
        ("", out) => out.to_string(),
        (err, _) => err.to_string(),
    };
    Err(DockerError::Failed(match status.code() {
        Some(code) => format!("{DOCKER_BIN} {} exited {code}: {detail}", args.join(" ")),
        None => format!("{DOCKER_BIN} {} was killed: {detail}", args.join(" ")),
    }))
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

/// Whether Docker answers, and why not when it does not.
///
/// The version command is the cheapest question that proves all three things at
/// once — the binary exists, the daemon is up, and this user may talk to it —
/// and it fails the same way whether docker is missing, stopped or refusing.
fn docker_available() -> Result<(), String> {
    run_docker(&["version", "--format", "{{.Server.Version}}"], PROBE_TIMEOUT)
        .map(|_| ())
        .map_err(|error| match error {
            DockerError::Missing => format!(
                "{DOCKER_BIN} is not installed. The Sandbox runs the Earth Observation engine in a local container, so it needs Docker: install Docker Desktop, start it, then open the Sandbox again."
            ),
            DockerError::Timeout(_) => format!(
                "{DOCKER_BIN} did not answer within {} seconds. Docker is installed but not ready: start Docker Desktop and try again.",
                PROBE_TIMEOUT.as_secs()
            ),
            DockerError::Failed(detail) => format!(
                "{DOCKER_BIN} is installed but its daemon did not answer: {detail}"
            ),
        })
}

/// Whether the named container is running right now.
///
/// `engine_status` asks exactly this question, so the probe stays read-only: a
/// missing container, a stopped one and an unreachable daemon all answer no.
fn container_running() -> bool {
    matches!(
        run_docker(
            &["inspect", "-f", "{{.State.Running}}", CONTAINER_NAME],
            PROBE_TIMEOUT
        ),
        Ok(answer) if answer.stdout.trim() == "true"
    )
}

/// The host port the container publishes for its `8642/tcp`, if it publishes
/// one.
fn published_port() -> Option<u16> {
    let answer = run_docker(
        &["port", CONTAINER_NAME, &format!("{CONTAINER_PORT}/tcp")],
        PROBE_TIMEOUT,
    )
    .ok()?;

    // One line per binding, `127.0.0.1:49613` for the loopback mapping (or
    // `[::]:49613` when docker adds a v6 one). The last colon separates the
    // address from the port in either form.
    answer
        .stdout
        .lines()
        .find_map(|line| line.trim().rsplit(':').next()?.parse::<u16>().ok())
}

/// The tail of the container log, for an error a user can act on.
fn container_logs() -> String {
    match run_docker(&["logs", "--tail", "20", CONTAINER_NAME], PROBE_TIMEOUT) {
        // `docker logs` splits the container's own stdout and stderr across its
        // two streams, and the line that explains a crash can be in either.
        Ok(answer) => {
            let mut text = answer.stdout.trim().to_string();
            let errors = answer.stderr.trim();
            if !errors.is_empty() {
                if !text.is_empty() {
                    text.push('\n');
                }
                text.push_str(errors);
            }
            if text.is_empty() {
                format!("{DOCKER_BIN} logs printed nothing")
            } else {
                text
            }
        }
        Err(error) => format!("could not read the container log: {}", describe(error)),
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

/// Makes the image present locally, pulling it when it is not.
///
/// This is where a wrong tag and a blocked network surface, so the message has
/// to say which of the two it was: a pull that fails on the registry is not the
/// same problem as a pull that never finished.
fn ensure_image(image: &str) -> Result<(), String> {
    if run_docker(&["image", "inspect", image], PROBE_TIMEOUT).is_ok() {
        return Ok(());
    }

    run_docker(&["pull", image], PULL_TIMEOUT)
        .map(|_| ())
        .map_err(|error| match error {
            DockerError::Missing => describe(DockerError::Missing),
            DockerError::Timeout(_) => format!(
                "pulling {image} did not finish within {} seconds. Check the connection and try again.",
                PULL_TIMEOUT.as_secs()
            ),
            DockerError::Failed(detail) => format!(
                "could not pull {image}. {detail}. Check the network connection and that the tag exists."
            ),
        })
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
    std::fs::write(&path, &token)
        .map_err(|error| format!("could not write {}: {error}", path.display()))?;
    Ok(token)
}

/// Nanoseconds on the wall clock, for mixing into a token.
fn elapsed_nanos() -> u128 {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(elapsed) => elapsed.as_nanos(),
        Err(_) => 0,
    }
}

/// A fresh 48 hex character token.
///
/// `std` has no random source and the shell should not grow a dependency for
/// one secret. Two `RandomState`s — each seeded separately from the operating
/// system's entropy — are each fed three different inputs, which yields 96 hex
/// characters; the token is the first 48 of them.
fn generate_token() -> String {
    let mut token = String::with_capacity(2 * 3 * 16);

    for seed in 0..2u64 {
        let state = RandomState::new();
        for input in 0..3u64 {
            let mut hasher = state.build_hasher();
            hasher.write_u64(seed);
            hasher.write_u64(input);
            hasher.write_u128(elapsed_nanos());
            token.push_str(&format!("{:016x}", hasher.finish()));
        }
    }

    token.truncate(TOKEN_LEN);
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
fn engine_is_ready(port: u16) -> bool {
    let deadline = Instant::now() + READY_TIMEOUT;
    while Instant::now() < deadline {
        if health_answers(port) {
            return true;
        }
        std::thread::sleep(READY_INTERVAL);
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

/// Whether docker's complaint is that the container is not there, which is the
/// outcome a stop wanted anyway.
fn is_missing_container(detail: &str) -> bool {
    let detail = detail.to_lowercase();
    detail.contains("no such container") || detail.contains("no such object")
}

/// Reads the engine's state without touching it.
fn probe_status(app: &AppHandle) -> EngineStatus {
    let mut status = EngineStatus::new(&engine_image(), read_token(app));

    match docker_available() {
        Ok(()) => {
            status.docker = true;
            if container_running() {
                status.running = true;
                status.port = published_port();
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
fn start_engine(app: &AppHandle) -> Result<EngineStatus, String> {
    let image = engine_image();

    match start_container(app, &image) {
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
fn start_container(app: &AppHandle, image: &str) -> Result<EngineStatus, String> {
    docker_available()?;

    let engine_dir = engine_dir(app)?;
    let state = state_dir(&engine_dir)?;
    let token = ensure_token(&engine_dir)?;

    // A container of that name that is already up was started by an earlier
    // launch. Its port and its token were fixed at `docker run` time, so reuse
    // both — the page needs the token the engine actually has — and only check
    // that the engine behind them is alive.
    if container_running() {
        let port = published_port().ok_or_else(|| {
            format!("the {CONTAINER_NAME} container is running but publishes no port")
        })?;

        if !engine_is_ready(port) {
            return Err(format!(
                "the {CONTAINER_NAME} container is running on 127.0.0.1:{port} but {HEALTH_ROUTE} did not answer within {} seconds. Last log lines:\n{}",
                READY_TIMEOUT.as_secs(),
                container_logs()
            ));
        }

        return Ok(EngineStatus::up(image, token, port));
    }

    // The pull is the slow, fallible half of a start, so it happens before
    // anything is removed: a user whose image cannot be fetched keeps the
    // container they already had.
    ensure_image(image)?;

    // A stopped container keeps the name and `docker run` refuses a name that
    // exists, so anything left behind — by a crash, by a quit that could not
    // reach docker — goes first. A failure here means there was nothing to
    // remove.
    let _ = run_docker(&["rm", "-f", CONTAINER_NAME], REMOVE_TIMEOUT);

    let port = free_port()?;
    let publish = format!("127.0.0.1:{port}:{CONTAINER_PORT}");
    let token_env = format!("ENGINE_API_TOKEN={token}");
    let volume = format!("{}:{STATE_MOUNT}", state.display());

    run_docker(
        &[
            "run",
            "-d",
            "--name",
            CONTAINER_NAME,
            "-p",
            publish.as_str(),
            "-e",
            token_env.as_str(),
            "-v",
            volume.as_str(),
            image,
        ],
        RUN_TIMEOUT,
    )
    .map_err(|error| format!("could not start the engine container: {}", describe(error)))?;

    if !engine_is_ready(port) {
        return Err(format!(
            "the engine container started but {HEALTH_ROUTE} did not answer on 127.0.0.1:{port} within {} seconds. Last log lines:\n{}",
            READY_TIMEOUT.as_secs(),
            container_logs()
        ));
    }

    Ok(EngineStatus::up(image, token, port))
}

/// Stops the engine container.
///
/// Synchronous on purpose: this is what `lib.rs` calls from `RunEvent::Exit`,
/// where there is no runtime left to await anything on, and the `engine_stop`
/// command runs the same code on a blocking thread. A container would otherwise
/// outlive the app that started it.
pub fn stop_container() -> Result<(), String> {
    match run_docker(&["rm", "-f", CONTAINER_NAME], REMOVE_TIMEOUT) {
        Ok(_) => {
            set_last_error(None);
            Ok(())
        }
        // Nothing to stop, and a machine without docker has no container of
        // ours to leave behind.
        Err(DockerError::Missing) => {
            set_last_error(None);
            Ok(())
        }
        // `docker rm -f` on a name that does not exist exits non-zero; that is
        // the outcome the stop wanted.
        Err(DockerError::Failed(detail)) if is_missing_container(&detail) => {
            set_last_error(None);
            Ok(())
        }
        Err(error) => {
            let message = format!("could not stop the engine container: {}", describe(error));
            set_last_error(Some(message.clone()));
            Err(message)
        }
    }
}

/// Reads the engine's state and never changes it: docker availability, whether
/// the container is up, its published port, the stored token, the image and the
/// last failure. The page calls this to decide what to show — including the
/// sentence that asks the user to install Docker — so it must not pull, start
/// or remove anything.
///
/// The docker work happens on a blocking thread: a probe waits on a process,
/// and a command must not hold the runtime it runs on.
#[tauri::command]
pub async fn engine_status(app: AppHandle) -> EngineStatus {
    let handle = app.clone();

    match tauri::async_runtime::spawn_blocking(move || probe_status(&handle)).await {
        Ok(status) => status,
        Err(error) => {
            let mut status = EngineStatus::new(&engine_image(), None);
            status.error = Some(format!("could not read the engine status: {error}"));
            status
        }
    }
}

/// Starts the engine container — pulling the image if it is missing, reusing a
/// container that is already running — and returns once `/health` answers.
#[tauri::command]
pub async fn engine_start(app: AppHandle) -> Result<EngineStatus, String> {
    let handle = app.clone();

    tauri::async_runtime::spawn_blocking(move || start_engine(&handle))
        .await
        .map_err(|error| format!("could not start the engine: {error}"))?
}

/// Stops the engine container. The handle is not needed, but the command keeps
/// the same shape as the other two so the page calls all three alike.
#[tauri::command]
pub async fn engine_stop(_app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(stop_container)
        .await
        .map_err(|error| format!("could not stop the engine: {error}"))?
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
    fn a_missing_container_is_not_a_failed_stop() {
        assert!(is_missing_container(
            "Error response from daemon: No such container: sitesurveyor-engine"
        ));
        assert!(!is_missing_container(
            "permission denied while trying to connect to the docker daemon"
        ));
    }
}
