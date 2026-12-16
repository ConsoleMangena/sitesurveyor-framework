# SiteSurveyor desktop shell

A Tauri (Rust) shell that packages the shared web app (`apps/web`) as a native
desktop window. The shell owns no business logic — authentication, data, AI
chat and payments all stay in the frontend and the Supabase edge functions.
What it adds is a native window, a taskbar entry and installers — plus the
Earth Observation engine behind the desktop-only Sandbox, which it runs in a
local Docker container.

## Requirements

| Tool | Why | Notes |
| --- | --- | --- |
| Node 22.18+ | Vite build, Tauri CLI | Same version the web app needs |
| Rust stable (MSVC) | Compiles the shell | `rustup default stable-x86_64-pc-windows-msvc` |
| Visual Studio Build Tools | Links the shell on Windows | "Desktop development with C++" workload; the Windows SDK comes with it |
| WebView2 Runtime | Renders the window | Preinstalled on Windows 11; the installer offers a bootstrapper otherwise |
| Docker | Runs the Sandbox's Earth Observation engine | A **runtime** requirement, not a build one: the Sandbox is desktop-only and its engine runs in a local container (see [The Sandbox engine](#the-sandbox-engine)) |

macOS needs the Xcode command line tools; Linux needs `webkit2gtk`, `libayatana-appindicator`
and `librsvg` (`tauri info` lists what is missing).

Docker is only needed to *use* the Sandbox: the rest of the app — auth, projects, surveys,
exports — works without it, and the shell reports a missing Docker as a sentence in the
Sandbox's status rather than failing to start.

Check the toolchain with:

```bash
npm --prefix apps/desktop install
npm --prefix apps/desktop run tauri:info
```

## Run it

```bash
npm --prefix apps/web install
cp apps/web/.env.example apps/web/.env      # set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm --prefix apps/desktop run dev
```

`tauri dev` starts the Vite server on port 5174, opens the native window against it and
rebuilds the Rust side on change. From the repository root, `npm run dev:desktop` does the
same thing.


## Native capabilities

Beyond the window and installers, the shell now provides (all granted in
`src-tauri/capabilities/default.json`, all no-ops in the browser build):

- **In-app updates** — `tauri-plugin-updater` checks signed GitHub releases on
  start and from the tray menu ("Check for updates"); the public key is in
  `tauri.conf.json`, the private key must live in the `TAURI_SIGNING_PRIVATE_KEY`
  GitHub secret (never in the repo).
- **OS save/open dialogs** — exports (PDF survey reports, map sheets, CSV/JSON
  data, GeoTIFF/KMZ) go through the native save dialog instead of the browser
  download bar.
- **OS notifications + tray** — survey/deposit/update events surface as system
  notifications; the tray has Open / Check for updates / Quit.
- **OS keychain for session tokens** — in the desktop shell, Supabase auth
  storage is backed by the OS credential manager (shell commands
  `keychain_store` / `keychain_load` / `keychain_delete`) instead of
  localStorage.
- **Sandbox window + local engine** — the "Sandbox" button in the workspace
  header (desktop only) opens the Earth Observation workspace in a window of its
  own, on the shared app's `/workbench` route. The shell also runs the Rust
  engine (`apps/engine-rs`) for that window in a **local Docker container** and
  hands the page its port and shared token; see
  [The Sandbox engine](#the-sandbox-engine). What the window can do is what the
  engine answers: folders, the layer index with statistics, snippets, the saved
  settings; tiling, identify, fetching, overlay scoring and the script runner (single-file
  `rustc` or the seeded Cargo project under `scripts/src/bin/`) are implemented.
  The sandbox is category-free by design; guided
  survey categories live in the workspace EO flow.
- **Offline outbox** — when offline, attachment uploads are staged under the
  app data dir and flushed automatically when connectivity returns (the
  offline banner shows the queued count).
- **Offline basemap tile cache** — Leaflet tiles are cached under the app
  cache dir, so a visited area keeps its basemap offline.
- **Serial/Bluetooth GNSS** — `tauri-plugin-serialport` reads NMEA from an
  external receiver; "find my location" prefers the GNSS fix over Wi-Fi/IP
  geolocation in the desktop app.
- **Deep links** — `sitesurveyor://app/…` URLs route into the SPA
  (`/payment/return` → billing, `/projects`, `/surveys`, …).
- **Logging** — `tauri-plugin-log` writes a desktop log file for diagnostics.

Releases are built and signed by `.github/workflows/desktop-release.yml`
(tauri-action, minisign-signed updater payloads, `latest.json` on the GitHub
release). A release's assets sit at one predictable shape —
`https://github.com/ConsoleMangena/sitesurveyor-framework/releases/download/v<version>/<asset>` —
so v2.3.0's Windows installer is
[`SiteSurveyor_2.3.0_x64_en-US.msi`](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/download/v2.3.0/SiteSurveyor_2.3.0_x64_en-US.msi).
The MSIX appears beside it in the same release once the Partner Center identity
is set as the `MSIX_*` repository variables; until then the `msix` job is
skipped, not failed.

## The Sandbox engine

The `/workbench` page is a **desktop-only** feature, and the engine behind it is the Rust
binary in `apps/engine-rs`, published as a container image and run **on the user's machine**.
A container is the only way to hand a user the real engine without an installer that carries
a Python runtime: the image is built once, the shell pulls it, and the engine keeps its own
dependencies inside.

`src-tauri/src/engine.rs` owns that lifecycle, through three commands registered with the
window:

| Command | What it does |
| --- | --- |
| `engine_status` | Reads only: whether Docker answers, whether the container is running, its published port, the stored token, the image name and the last error |
| `engine_start` | Pulls the image if it is missing, clears a stopped container of the same name, runs the container on a free loopback port, then polls `/health` for up to 40 s |
| `engine_stop` | `docker rm -f sitesurveyor-engine`; the same code runs on `RunEvent::Exit`, so the container never outlives the app |

`engine_status` answers one flat object, field names exactly as written:

```json
{
  "docker": true,
  "runtime": "kiri",
  "running": true,
  "port": 49613,
  "token": "…48 hex characters…",
  "image": "ghcr.io/consolemangena/sitesurveyor-engine:2.2.2",
  "error": null
}
```

**A container runtime is required — Kiri (runkiri.com) preferred, Docker Desktop accepted.**
The shell talks to the daemon directly with bollard, over its socket or named pipe — no
`docker` CLI needed. It probes, in order: `SITESURVEYOR_DOCKER_HOST` if set, then Kiri's
well-known endpoint for the platform (`//./pipe/kiri` on Windows, `~/.kiri/run/docker.sock`
on macOS, `/run/kiri/docker.sock` on Linux), then Docker Desktop's (`//./pipe/docker_engine`,
`/var/run/docker.sock`). The first to answer `ping` within 10 s wins and its name is reported
as `runtime` (`kiri`, `docker` or `custom`). A machine with neither gets `docker: false`,
`runtime: "none"` and a sentence in `error` that says what to install.

**Pull progress and live stats.** A missing image is pulled with progress streamed to the
page as `engine://pull-progress` events; `engine_stats` returns one CPU/memory snapshot of
the running container (the Sandbox polls it every 5 s). A private registry image can be
pulled with `SITESURVEYOR_REGISTRY_AUTH=username:token`; an anonymous 403 answers with a
sentence saying the package is private.

**One capped container, never more.** The shell's Rust backend already runs in-process, so
the engine container gets a fixed slice: `--memory 1g --cpus 2 --pids-limit 512` (each
overridable via `SITESURVEYOR_ENGINE_MEMORY` / `_CPUS` / `_PIDS_LIMIT`), `--restart no`, and
json-file logs rotated at 10 MB × 3. The single `sitesurveyor-engine` container is reused
across windows and launches rather than started per request.

**Where the state lives**, under the app data dir:

```text
<app data>/engine/state   mounted at /state: folders, outputs, settings (survives new images)
<app data>/engine/token   the 48 hex character shared token, reused on every start
```

The token is a file because a container's environment is fixed at `docker run` time: a token
that changed on every launch would lock the page out of an engine that is already up.

**The image** is `ghcr.io/consolemangena/sitesurveyor-engine:<crate version>` — the shell's own
`CARGO_PKG_VERSION`, so a shell release and its engine move together. `SITESURVEYOR_ENGINE_IMAGE`
names another one, for a local build:

```bash
docker build -f apps/engine-rs/Dockerfile -t sitesurveyor-engine:dev .
SITESURVEYOR_ENGINE_IMAGE=sitesurveyor-engine:dev npm --prefix apps/desktop run dev
```

**When it does not come up**, `engine_start` returns the last 20 lines of
`docker logs --tail 20 sitesurveyor-engine` inside the error. From a terminal:

```bash
docker ps -a --filter name=sitesurveyor-engine
docker logs --tail 50 sitesurveyor-engine
docker rm -f sitesurveyor-engine      # reset; the next start recreates it
```

## Build installers

```bash
npm --prefix apps/desktop run build
```

The web app is type-checked and bundled into `apps/web/dist` first, then the Rust shell is
compiled and packaged. Output lands in `apps/desktop/src-tauri/target/release/bundle/`:

| Platform | Artifacts |
| --- | --- |
| Windows | `.msi` (MSI) and `-setup.exe` (NSIS); `msix/build-msix.ps1` adds the Microsoft Store package |
| macOS | `.app`, `.dmg` |
| Linux | `.deb`, `.rpm`, `.AppImage` |

`bundle.targets` in `src-tauri/tauri.conf.json` narrows this to a single format when a release
only needs one.

Build the shell with `tauri build`, not with a bare `cargo build --release`. The Tauri CLI adds the
`custom-protocol` feature, which is what makes the app serve the bundled frontend instead of
pointing at the dev server.

## Layout

```text
apps/desktop/
├── package.json          Tauri CLI wrapper scripts
└── src-tauri/
    ├── Cargo.toml        Shell crate; tauri-plugin-opener for external links
    ├── tauri.conf.json   Bundle metadata, dev server, CSP
    ├── capabilities/     Permissions granted to the app window
    ├── icons/            Generated from apps/web/public/logo.png
    └── src/
        ├── main.rs       Desktop entry point
        ├── lib.rs        Window setup, navigation policy
        └── engine.rs     The Sandbox window and the engine container
```

## How the shell behaves

**External links.** The frontend links out to documentation, Solana Explorer and the public site.
In a browser those open a new tab; in a native window an unhandled navigation would replace the
app with the target page. `src-tauri/src/lib.rs` cancels off-origin navigations and opens them in
the system browser instead, and refuses to create a second native window for `target="_blank"`.

**Service worker.** The desktop build does not register the PWA service worker. The app ships as
an installer, so the installer already controls the version on disk; a service worker would only
serve a stale bundle after an update.

**Content Security Policy.** `src-tauri/tauri.conf.json` sets a CSP for the packaged window.
`connect-src` and `img-src` allow any HTTPS origin because the app talks to a configurable
Supabase project, a configurable Solana RPC and third-party map tiles — the origins are not
knowable at build time.

**Permissions.** `src-tauri/capabilities/default.json` grants the window the core Tauri
permission set. Every additional plugin permission has to be added there on purpose.

## Auth redirects

GitHub sign-in, email confirmation and password reset are finished by the **system browser**, which
cannot hand its result back to a window it knows nothing about. GoTrue will also only redirect that
browser to a URL the Supabase project allowlists — and the app's own origin, `http://tauri.localhost`,
is one no browser can reach, so it can never be allowlisted.

The flow therefore goes through a bridge page on the hosted web build:

```text
app → system browser → GitHub → Supabase → https://sitesurveyor.tech/auth/desktop-callback.html?code=…
    → sitesurveyor://app/auth/callback?code=… → operating system → app → /auth/callback?code=…
    → session established
```

The bridge pages live in `apps/web/public/auth/` and are deployed with the web bundle. They exist
because the web origin is already allowlisted (`https://sitesurveyor.tech/*`), so **no Supabase
dashboard change and no custom-scheme allowlist entry are needed**. Each page forwards to a fixed
deep link, and `src-tauri/src/lib.rs` turns that back into the in-app path, so the frontend sees the
same URL it would see in a browser and the Supabase client exchanges the PKCE code as usual.

Two consequences:

- **Deploy the web app after changing a bridge page.** If the page is missing, the browser lands on
  a 404 and the flow stops there.
- The protocol is registered with the operating system when the app starts, so the deep link works
  once the app has been opened at least once.

`VITE_PUBLIC_APP_URL` sets the bridge origin (default `https://sitesurveyor.tech`).

## Known limits

- **Browser-extension wallets.** Wallet sign-in uses the browser extensions (Phantom, Solflare), and
  a WebView2 window has none. Email and GitHub sign-in work. `app.browserExtensionsEnabled` in
  `src-tauri/tauri.conf.json` turns on the WebView2 extension environment on Windows so the user can
  install Phantom inside the app — it is experimental, so it stays off by default.
- **External payment returns.** PesePay checkout happens in the system browser and returns to a URL
  the edge function builds from the request origin — in the desktop shell that is
  `http://tauri.localhost`, which a browser cannot resolve, so the user ends on a browser error
  page. The payment itself completes server-side and the app shows the settled state after a
  refresh. Giving the edge function a client-supplied return URL would fix the landing page, but
  that URL must be validated server-side so it cannot be turned into an open redirect.
- **No deep links beyond auth.** The `sitesurveyor://app` protocol exists so auth redirects can
  reach the app, but it is not a general deep-link surface: a link from the public site or an
  email opens the website, not the app.
- **One platform at a time.** Icons and the installer set are generated for the host platform;
  run `npm --prefix apps/desktop run icon` again after changing the logo.
- **The Sandbox needs a container runtime (Kiri or Docker Desktop).** Nothing else in the app
  does; the shell reaches it over bollard, so no docker CLI is required. Without one, or with it stopped, `engine_status` says so and the Sandbox shows the reason instead of a workspace; the
  engine's state stays under the app data dir, so installing Docker later picks up where the user
  left off. A container started by an earlier run that was killed rather than quit is cleared by the
  next `engine_start`, which removes anything of the same name before it runs a new one.

## Related

- [Web app guide](../web/README.md) — the shared frontend
- [Design](../../DESIGN.md) — architecture and data flows
- [Security](../../SECURITY.md) — data boundaries and deployment checklist
