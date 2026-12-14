//! The Sandbox window.
//!
//! The Sandbox used to be a window onto a Python pipeline shipped beside the
//! shell. That pipeline is gone: the Sandbox now talks to whatever engine the
//! operator points it at over HTTP (the hosted service, or a local one). This
//! module keeps only the window itself -- opening it, focusing it, and routing
//! it to `/workbench` once the SPA has loaded.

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
