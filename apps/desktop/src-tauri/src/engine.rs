//! The Earth Observation engine sidecar and Sandbox window.
//!
//! The engine (`apps/engine`) is a Python pipeline: it fetches satellite
//! layers, runs the AHP/MCDA surveys and writes maps, tables and dossiers.
//! The workbench is a QGIS-style window over that real Python environment —
//! not a re-implementation, and not the cloud survey pipeline the platform
//! runs for customers. This module:
//!
//! 1. spawns `python -m src.api` from the engine checkout as a managed child
//!    process bound to 127.0.0.1 on a free port,
//! 2. waits for the `ENGINE_API_READY port=…` handshake line on its stdout,
//! 3. tells the frontend over the `engine://ready` event,
//! 4. opens the Sandbox window on the `/workbench` route, and
//! 5. kills the child when the app exits, so no orphaned Python is left
//!    behind after the window closes.
//!
//! Dev resolves the engine next to this shell in the checkout. A packaged
//! build needs `SITESURVEYOR_ENGINE_DIR` to point at an engine install with
//! its `.venv` built (a PyInstaller bundle lands later).

use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

/// Workbench window label. Capabilities grant it the same surface as `main`.
pub const WORKBENCH_WINDOW: &str = "workbench";

/// The route the Sandbox window navigates to once the SPA has loaded.
const WORKBENCH_ROUTE: &str = "/workbench";

/// The line the sidecar prints once its HTTP server is bound.
const READY_PREFIX: &str = "ENGINE_API_READY port=";

/// How many stderr lines to keep for a failed start's diagnostics.
const STDERR_TAIL: usize = 20;

/// Managed sidecar state: the child process and the port it reported.
#[derive(Default)]
pub struct EngineState {
    child: Mutex<Option<Child>>,
    port: AtomicU16,
}

/// Where the engine checkout lives.
pub(crate) fn engine_dir() -> Result<PathBuf, String> {
    if let Ok(from_env) = std::env::var("SITESURVEYOR_ENGINE_DIR") {
        let path = PathBuf::from(from_env);
        if path.join("main.py").exists() {
            return Ok(path);
        }
        return Err(format!(
            "SITESURVEYOR_ENGINE_DIR points at '{}' which has no main.py",
            path.display()
        ));
    }

    // Dev checkout: this shell is apps/desktop/src-tauri, the engine is apps/engine.
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../engine");
    if dev.join("main.py").exists() {
        return Ok(dev);
    }

    Err(
        "Earth Observation engine not found: set SITESURVEYOR_ENGINE_DIR to the apps/engine checkout"
            .into(),
    )
}

/// The engine checkout, for the interpreter setup screen.
pub(crate) fn engine_dir_for_setup() -> Result<PathBuf, String> {
    engine_dir()
}

/// A free localhost port for the sidecar. The listener is dropped before the
/// child binds it — a tiny race, but local-only and the common case is the
/// port stays free for the milliseconds in between.
fn pick_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    listener
        .local_addr()
        .map_err(|e| e.to_string())
        .map(|addr| addr.port())
}

/// Spawn the engine sidecar if it is not already running.
///
/// Returns immediately; the port arrives later on the `engine://ready` event
/// once the child prints its handshake. A child that dies before the
/// handshake surfaces as `engine://exited` with its stderr tail.
#[tauri::command]
pub fn engine_start(app: AppHandle) -> Result<serde_json::Value, String> {
    let state = app.state::<EngineState>();

    let already_running = {
        let mut guard = state.child.lock().unwrap();
        match guard.as_mut() {
            Some(child) => match child.try_wait() {
                Ok(Some(_)) | Err(_) => {
                    *guard = None;
                    false
                }
                _ => true,
            },
            None => false,
        }
    };
    if already_running {
        return Ok(serde_json::json!({
            "running": true,
            "port": state.port.load(Ordering::Relaxed),
        }));
    }

    let engine = engine_dir()?;
    // Which Python is the operator's to decide; the shell only checks that it
    // can import the stack before spawning it (see python_env.rs).
    let choice = crate::python_env::resolve(&app, &engine)?;
    let port = pick_port()?;

    let mut command = Command::new(&choice.program);
    command
        .args(&choice.args)
        .args(["-m", "src.api"])
        .current_dir(&engine)
        .env("ENGINE_API_PORT", port.to_string())
        .env("PYTHONUNBUFFERED", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: no console window flashes next to the app's.
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }

    let mut child = command
        .spawn()
        .map_err(|e| format!("failed to spawn engine: {e}"))?;
    let stdout = child.stdout.take().ok_or("engine stdout unavailable")?;
    let stderr = child.stderr.take();

    let ready_handle = app.clone();
    let tail: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let tail_for_stdout = tail.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines().map_while(Result::ok) {
            // Teed to the dev log: a sidecar that never reaches READY is
            // diagnosable from where its output stopped.
            eprintln!("engine: {line}");
            if let Some(port_str) = line.strip_prefix(READY_PREFIX) {
                if let Ok(port) = port_str.trim().parse::<u16>() {
                    let state = ready_handle.state::<EngineState>();
                    state.port.store(port, Ordering::Relaxed);
                    let _ =
                        ready_handle.emit("engine://ready", serde_json::json!({ "port": port }));
                    continue;
                }
            }
            if !line.trim().is_empty() {
                let _ = ready_handle.emit("engine://log", serde_json::json!({ "line": line }));
            }
        }
        // The stream closed: the child exited (normally or by crashing).
        let tail_snapshot = serde_json::json!({ "stderr": tail_for_stdout.lock().map(|t| t.clone()).unwrap_or_default() });
        let _ = ready_handle.emit("engine://exited", tail_snapshot);
    });

    if let Some(stderr) = stderr {
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                eprintln!("engine stderr: {line}");
                let mut tail = tail.lock().unwrap();
                if tail.len() >= STDERR_TAIL {
                    tail.remove(0);
                }
                tail.push(line);
            }
        });
    }

    *state.child.lock().unwrap() = Some(child);
    Ok(serde_json::json!({ "running": true, "port": 0 }))
}

/// Whether the sidecar is up, and on which port (0 until the handshake).
#[tauri::command]
pub fn engine_status(app: AppHandle) -> serde_json::Value {
    let state = app.state::<EngineState>();
    let running = state
        .child
        .lock()
        .unwrap()
        .as_mut()
        .map(|child| matches!(child.try_wait(), Ok(None)))
        .unwrap_or(false);
    if !running {
        state.port.store(0, Ordering::Relaxed);
    }
    serde_json::json!({ "running": running, "port": state.port.load(Ordering::Relaxed) })
}

/// Kill the sidecar. Called on app exit so no orphaned Python survives.
pub fn engine_shutdown(app: &AppHandle) {
    let state = app.state::<EngineState>();
    if let Some(mut child) = state.child.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    state.port.store(0, Ordering::Relaxed);
}

/// Open the Sandbox window, starting the engine sidecar with it.
///
/// The window loads the SPA entry and then navigates to the workbench route:
/// a direct route URL would 404 on the packaged asset server, which serves
/// files, not SPA fallbacks. The navigate-if-different guard keeps the page
/// load handler from reloading a window that is already on the route.
///
/// Deliberately `async`: window creation waits on the event loop, and a
/// synchronous command would hold the thread that has to answer it.
#[tauri::command]
pub async fn workbench_open(app: AppHandle) -> Result<(), String> {
    // A failed start must not keep the window shut: the Sandbox is where the
    // operator picks or repairs the interpreter (see the setup screen), so the
    // window opens either way and the page reports what is wrong.
    if let Err(error) = engine_start(app.clone()) {
        eprintln!("desktop shell: engine did not start: {error}");
    }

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
