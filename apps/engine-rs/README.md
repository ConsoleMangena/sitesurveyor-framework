# SiteSurveyor engine (Rust)

The Earth Observation engine behind the Sandbox. One binary, no Python, no
GDAL: the workspace, the layer index, the settings a project keeps, and the
endpoints in `apps/web/src/features/workbench/types.ts`.

The Sandbox is a desktop-app screen, and the desktop shell runs this engine in a
local container on the user's own machine, through Kiri (runkiri.com — the
lightweight Docker-API runtime the shell prefers) or Docker Desktop — the image
is published to `ghcr.io/consolemangena/sitesurveyor-engine`, so an install
never builds or pip-installs anything. The shell starts exactly one container,
capped (`--memory 1g --cpus 2 --pids-limit 512`, log-rotated), because the
shell's own Rust backend already runs in-process on the host.

It replaced a Python service (`apps/engine`, FastAPI + rasterio + a polling
worker) whose installer could never carry it: a GDAL/PROJ installation was a
separate prerequisite on every machine.

## Run it

```bash
cd apps/engine-rs
ENGINE_STATE_DIR=./state cargo run
```

It binds `0.0.0.0:8642` and prints `ENGINE_READY port=8642` once it is
listening. That is the engine-development loop: the app asks for no URL. The
shell starts the container and hands the page the loopback port and the token it
chose, which is why two engines on the same machine do not collide.

Container — built from the repository root, because the Dockerfile copies
`apps/engine-rs` and the context has to contain it:

```bash
docker build -f apps/engine-rs/Dockerfile -t sitesurveyor-engine .
docker --context kiri run -p 127.0.0.1:8642:8642 -e ENGINE_API_TOKEN=… -v sitesurveyor-state:/state sitesurveyor-engine
# (`docker --context kiri` when running under Kiri; plain `docker` under Docker Desktop)
```

The shell pulls `ghcr.io/consolemangena/sitesurveyor-engine` at its own version,
and `SITESURVEYOR_ENGINE_IMAGE` names another image when you want a local build.
The container's name, port, token file and `/state` mount are in
[`DEPLOYMENT.md`](../../DEPLOYMENT.md).

## Configuration

| variable | default | meaning |
| --- | --- | --- |
| `ENGINE_PORT` | `8642` | port to bind |
| `ENGINE_STATE_DIR` | `./state` | workspace root: `data/raw`, `data/external`, `outputs`, `config` |
| `ENGINE_API_TOKEN` | unset | shared secret. When set, every route but `/health` needs `Authorization: Bearer <token>` or `?token=` (tiles and downloads are fetched by `<img>`, which cannot set a header) |
| `ENGINE_SUPABASE_URL` | `https://synjfveewyoyuwytaasr.supabase.co` | the project whose session tokens are accepted as well, verified against its published JWKS (ES256) |
| `ENGINE_JWT_AUDIENCE` | `authenticated` | the audience a session token must carry |
| `ENGINE_CORS_ORIGIN` | `*` | the origin the Sandbox page is served from |
| `RUST_LOG` | `info` | tracing filter |

With no token the engine assumes it is on an analyst's own machine, where the
filesystem boundary *is* the tenancy. The desktop shell always sets one.

A request may present either credential: the shared secret, or a signed-in
user's Supabase access token — the engine verifies its signature, expiry,
audience and issuer against the project's JWKS, so a Sandbox never asks
a visitor to hold the operator's secret. The token does not yet choose a
workspace: every valid session reaches the same state directory, which is the
step to take before one engine serves several tenants.

## What it answers

Implemented:

| route | what it is |
| --- | --- |
| `GET /health` | AOI, workspace folders, cache sizes, sources in force, coverage |
| `GET /status` | per-category readiness, outputs on disk |
| `GET /sources`, `/presets`, `/constraints` | the coverage menus, weight presets, exclusion switches |
| `GET /weights`, `POST /weights` | the four calibrated weight sets; a POST must name every input of a category and sum to 1 |
| `POST /target` | move the AOI (latitude, longitude, half-size, drawn ring) |
| `GET /layers`, `GET /layers/:id/stats` | the workspace's GeoTIFFs, and min/max/mean/std + histogram |
| `/ws…` | the workspace file manager: list, folder, rename, move, copy, delete, upload, read/write text |
| `/files`, `/files/:name` | the files in `outputs` or `data/raw`, and their bytes |
| `GET/POST /settings/secrets`, `POST /settings/token` | the geodetic credentials a workspace saved (values never leave the engine) |
| `GET/POST /outcomes` | field outcomes, with success rate and a Wilson interval over the predictions |

Not ported yet — they answer `501` with a `detail` that says so:

`/fetch`, `/run`, `/timeseries`, `/dossier`, `/jobs/*`, `/identify`,
`/geodetic`, `/sites`, `/tiles/*`, `/tiles-rgb/*`, `/layers/upload`,
`DELETE /layers/:id`, `/artifacts/restore`, `/cache/clear`.

That is the raster pipeline: fetching coverages, computing survey indices and
weights, scoring, map rendering and deliverables. The workspace and the layer
index are real today; the numbers are not.

## Layout

```
src/main.rs        environment, listener, graceful shutdown
src/state.rs       the workspace root and the settings in force
src/geo.rs         the AOI: bbox, UTM zone, slug, cache key
src/catalogue.rs   the calibration data in data/catalogue.json
src/workspace.rs   path safety, listings, file kinds
src/api/mod.rs     the router and the catalogue/settings/outcomes routes
src/api/files.rs   the file manager
src/api/layers.rs  the GeoTIFF index and statistics
```

`data/catalogue.json` carries the same calibration the Python pipeline
published — the DE Africa coverage list, the composite windows, the fixed
inputs, the per-category AHP weights and the named presets over them — so a
survey scored by this engine means what the previous one meant. It is read into
the binary at build time; weights are edited per workspace through the API, not
by editing that file.
