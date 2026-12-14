# SiteSurveyor engine (Rust)

The Earth Observation engine the Sandbox talks to. One binary, no Python, no
GDAL: the workspace, the layer index, the settings a project keeps, and the
endpoints in `apps/web/src/features/workbench/types.ts`.

It replaced a Python service (`apps/engine`, FastAPI + rasterio + a polling
worker) whose installer could never carry it: a GDAL/PROJ installation was a
separate prerequisite on every machine.

## Run it

```bash
cd apps/engine-rs
ENGINE_STATE_DIR=./state cargo run
```

It binds `0.0.0.0:8642` and prints `ENGINE_READY port=8642` once it is
listening. The web app probes `127.0.0.1:8642`, so a local engine is picked up
by itself when the Sandbox opens on this machine.

Container (built from the repository root, which is what a deploy uploads):

```bash
docker build -f apps/engine-rs/Dockerfile -t sitesurveyor-engine .
docker run -p 8642:8642 -e ENGINE_API_TOKEN=… -v sitesurveyor-state:/state sitesurveyor-engine
```

On Railway the service sets `RAILWAY_DOCKERFILE_PATH=apps/engine-rs/Dockerfile` and
mounts its volume at `/state`; `railway.json` next to this file carries the health
check and restart policy.

## Configuration

| variable | default | meaning |
| --- | --- | --- |
| `ENGINE_PORT` | `8642` | port to bind |
| `ENGINE_STATE_DIR` | `./state` | workspace root: `data/raw`, `data/external`, `outputs`, `config`, `scripts` |
| `ENGINE_API_TOKEN` | unset | shared secret. When set, every route but `/health` needs `Authorization: Bearer <token>` or `?token=` (tiles and downloads are fetched by `<img>`, which cannot set a header) |
| `ENGINE_SUPABASE_URL` | `https://synjfveewyoyuwytaasr.supabase.co` | the project whose session tokens are accepted as well, verified against its published JWKS (ES256) |
| `ENGINE_JWT_AUDIENCE` | `authenticated` | the audience a session token must carry |
| `ENGINE_CORS_ORIGIN` | `*` | the origin a browser Sandbox is served from |
| `RUST_LOG` | `info` | tracing filter |

With no token the engine assumes it is on an analyst's own machine, where the
filesystem boundary *is* the tenancy. A deployment always sets one.

A request may present either credential: the shared secret, or a signed-in
user's Supabase access token — the engine verifies its signature, expiry,
audience and issuer against the project's JWKS, so a browser Sandbox never asks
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
| `/scripts` | saved console snippets, as text files |
| `GET/POST /settings/secrets`, `POST /settings/token` | the geodetic credentials a workspace saved (values never leave the engine) |
| `GET/POST /outcomes` | field outcomes, with success rate and a Wilson interval over the predictions |

Not ported yet — they answer `501` with a `detail` that says so:

`/fetch`, `/run`, `/timeseries`, `/dossier`, `/exec`, `/jobs/*`, `/identify`,
`/geodetic`, `/sites`, `/tiles/*`, `/tiles-rgb/*`, `/layers/upload`,
`DELETE /layers/:id`, `/artifacts/restore`, `/console/restart`, `/cache/clear`.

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
