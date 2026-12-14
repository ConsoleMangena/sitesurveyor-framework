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
| `ENGINE_DEAFRICA_WCS_URL` | `https://ows.digitalearth.africa/wcs` | coverage fetch endpoint |
| `ENGINE_STAC_SEARCH_URL` | Earth Search v1 search | fallback catalogue when no DE Africa token is set |
| `ENGINE_SUPABASE_SERVICE_ROLE_KEY` | unset | enables server-side `/artifacts/restore` (without it the route answers 501 and the Sandbox panel restores via signed URL + upload) |
| `ENGINE_ARTIFACT_BUCKET` | `workspace-artifacts` | bucket `/artifacts/restore` reads |
| `RUST_LOG` | `info` | tracing filter |

With no token the engine assumes it is on an analyst's own machine, where the
filesystem boundary *is* the tenancy. The desktop shell always sets one.

A request may present either credential: the shared secret, or a signed-in
user's Supabase access token — the engine verifies its signature, expiry,
audience and issuer against the project's JWKS, so a Sandbox never asks
a visitor to hold the operator's secret. The credential also chooses the
workspace: a verified session is scoped to its subject (`user-<sub>` under
`<state>/workspaces/`), while the shared secret honours the `X-Workspace-Id`
header the desktop sends (absent, it means the `default` workspace, whose
root is the state dir itself). AOI, weights and secrets are per workspace.

## What it answers

Implemented:

| route | what it is |
| --- | --- |
| `GET /health` | AOI, workspace id, capabilities map, workspace folders, cache sizes, sources in force, coverage |
| `GET /status` | per-category readiness, outputs on disk |
| `GET /sources`, `/presets`, `/constraints` | the coverage menus, weight presets, exclusion switches |
| `GET /weights`, `POST /weights` | the four calibrated weight sets; a POST must name every input of a category and sum to 1 |
| `POST /target` | move the AOI (latitude, longitude, half-size, drawn ring) |
| `GET /layers`, `GET /layers/:id/stats` | the workspace's GeoTIFFs with their own CRS/bounds (AOI fallback, flagged, when untagged), and min/max/mean/std + histogram |
| `POST /layers/upload`, `DELETE /layers/:id` | store a validated raster under `data/raw`; remove a layer file |
| `GET /tiles/:layer/:z/:x/:y.png`, `/tiles-rgb/...` | slippy tiles rendered from the file's georeferencing, with colormap/band/`vmin`/`vmax`/`clip` stretch; `GET /identify` samples a point |
| `/ws…` | the workspace file manager: list, folder, rename, move, copy, delete, upload (`POST` or `PUT`), download, read/write text |
| `GET /files`, `/files/:name` | the files in `outputs` or `data/raw`, and their bytes |
| `GET/POST /settings/secrets`, `POST /settings/token` | the geodetic credentials a workspace saved (values never leave the engine), and its DE Africa token |
| `GET/POST /outcomes` | field outcomes, with success rate and a Wilson interval over the predictions |
| `POST /run` `{category, inputs, weights}` | synchronous weighted overlay of prepared 0–1 rasters (any catalogue category); output GeoTIFF copies the first input's georeferencing |
| `POST /run` `{categories, weights}` | the same scoring as a background job, inputs found by workspace layer names |
| `POST /fetch` | background job: DE Africa WCS coverages (dem, landcover, optical, alos, wofs, crop mask, fractional cover, 24-month CHIRPS mean) when a token is saved, public-STAC fallback (Copernicus DEM, ESA WorldCover, Sentinel-2) otherwise; provenance in `<name>.src` sidecars |
| `POST /timeseries`, `POST /dossier` | background jobs: per-year Sentinel-2 scene inventory (`outputs/timeseries.json`); summary dossier JSON + Markdown in `outputs/` |
| `GET /jobs/:id`, `GET /jobs/:id/events` | job status, and its log streamed as SSE |
| `GET /sites` | candidate sites from the strongest pixels of `outputs/<category>-suitability-*.tif` |
| `GET /geodetic?overlays=` | soft-fail readings: SlideRule ATL06 (needs `sliderule_api_key`), CMR granule counts for SWOT/GRACE-FO, provisioned GOCO grid, workspace DEM centre elevation |
| `POST /cache/clear` | empty `data/raw` or `outputs`, reporting files and bytes freed |
| `POST /artifacts/restore` | pull an archived file back with the service key (501 without one; the Sandbox panel falls back to signed-URL + upload) |

Fetched files are stored as they arrive and placed by their own tags — there
is no GDAL warp step. Derived indices/composites are the overlay and script
layers' work over named inputs, and every overlay result says so.

## Layout

```
src/main.rs        environment, listener, graceful shutdown
src/state.rs       config, the per-workspace registry, the raster cache
src/geo.rs         the AOI: bbox, UTM zone, slug, cache key
src/geo_conv.rs    EPSG:4326/3857/6933/UTM conversions (no PROJ)
src/catalogue.rs   the calibration data in data/catalogue.json
src/workspace.rs   path safety, listings, file kinds
src/raster.rs      GeoTIFF decode (bands + georeferencing) and the writer
src/png.rs         the dependency-free tile PNG encoder
src/analysis.rs    the weighted-overlay scoring every category shares
src/jobs.rs        background jobs and their SSE event log
src/fetch.rs       DE Africa WCS fetch + STAC fallback, time-series jobs
src/geodetic.rs    soft-fail geodetic readings (SlideRule, CMR, grids)
src/api/mod.rs     the router, auth/workspace middleware, job endpoints
src/api/files.rs   the file manager
src/api/layers.rs  the GeoTIFF index, statistics, upload/delete
src/api/tiles.rs   slippy tiles, RGB tiles, point identification
```

`data/catalogue.json` carries the same calibration the Python pipeline
published — the DE Africa coverage list, the composite windows, the fixed
inputs, the per-category AHP weights and the named presets over them — so a
survey scored by this engine means what the previous one meant. It is read into
the binary at build time; weights are edited per workspace through the API, not
by editing that file.
