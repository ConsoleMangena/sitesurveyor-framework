# Deployment

The website and the desktop app ship separately; nothing overlaps.

| What | Where | Why there |
| --- | --- | --- |
| Website (`sitesurveyor.tech`, `www`) | **Render** static site | free, CDN-served, and the apex can point at it without touching email DNS |
| Desktop app and its engine | **the analyst's machine** | the shell pulls `ghcr.io/consolemangena/sitesurveyor-engine` and runs it in Docker, beside the app |

```text
browser ──► sitesurveyor.tech                Render         React SPA, /index.html fallback

desktop ──► apps/desktop (Tauri window) ──► /workbench page
                                                 │  HTTP + token
                                                 └──► docker container sitesurveyor-engine
                                                      127.0.0.1:<port>, ENGINE_API_TOKEN
```

There is no hosted engine, and the web app does not call one. The Sandbox route
is desktop-only: a browser is sent home rather than shown a page with nothing to
connect to. The old Python services (`engine-api` for the HTTP API,
`engine-worker` for the `survey_runs` poller) and the Rust service that briefly
replaced them were deleted from Railway, so nothing in this repository deploys
an engine for the web any more. The only engine artefact a deploy produces is
the image a release tag pushes to `ghcr.io` for the desktop to pull.

## Frontend — Render

`render.yaml` is a **web-only** blueprint. A push to `main` deploys it; the
service is `sitesurveyor-web`.

```text
build:   cd apps/web && npm install && npm run build
publish: ./apps/web/dist
rewrite: /*  →  /index.html
```

The rewrite is what keeps `/workspace/...` working on a refresh: without it Render
answers 404 for any path the CDN has no file for.

Environment (the blueprint supplies the Solana and app-URL values as literal
values, so a sync ships them in the bundle):

```text
VITE_SUPABASE_URL  VITE_SUPABASE_ANON_KEY
VITE_SOLANA_CLUSTER  VITE_SOLANA_RPC_URL  VITE_SOLANA_USDC_MINT  VITE_SOLANA_TREASURY_ADDRESS
VITE_PUBLIC_APP_URL=https://sitesurveyor.tech
```

Every `VITE_*` value is public by definition — it is compiled into the bundle.
There is no engine variable: the bundle has no engine to point at.

## Engine — a container on the analyst's machine

The engine is `apps/engine-rs`: an axum binary with no Python and no GDAL, so
there is no interpreter or geospatial library to install beside it. The desktop
shell owns its whole lifecycle — it pulls the image, starts one container, and
stops it when the app quits:

| The shell does | Value |
| --- | --- |
| image | `ghcr.io/consolemangena/sitesurveyor-engine:<app version>`, overridable with `SITESURVEYOR_ENGINE_IMAGE` (e.g. `sitesurveyor-engine:dev` from a local build) |
| container | `sitesurveyor-engine`, removed and recreated on every start |
| port | `127.0.0.1:<free port>` on the host, mapped to `8642` inside the container |
| token | generated per machine, passed as `ENGINE_API_TOKEN`, kept in `<app data>/engine/token` so a second window or a later launch still reaches the container |
| state | the app-data state directory mounted at `/state`, which is `ENGINE_STATE_DIR` |

**Docker is a requirement of the desktop app**, not an optional extra: the image
is built and published once, and the shell will not run its own engine without a
Docker installation it can reach. Every status probe checks for it and names what
to do rather than leaving a Sandbox that silently does nothing.

The engine reads its configuration from environment variables only:

| Variable | Default | Meaning |
| --- | --- | --- |
| `ENGINE_PORT` | `8642` | port to bind |
| `ENGINE_STATE_DIR` | `./state` | workspace root: `data/raw`, `data/external`, `outputs`, `config`, `scripts`; `/state` in the shell's container |
| `ENGINE_API_TOKEN` | unset | shared secret; when set, every route but `/health` needs `Authorization: Bearer <token>` or `?token=` |
| `ENGINE_SUPABASE_URL` | `https://synjfveewyoyuwytaasr.supabase.co` | the project whose sessions the engine also accepts; point it at yours |
| `ENGINE_JWT_AUDIENCE` | `authenticated` | the audience a session token must carry |
| `ENGINE_CORS_ORIGIN` | `*` | the origin a Sandbox page is served from |
| `RUST_LOG` | `info` | tracing filter |

`/health` stays open so a probe can tell a wrong token from a dead process. The
engine accepts two credentials: the shared secret above, and a signed-in user's
Supabase session, verified against the project's published JWKS. It holds no
database credential of its own and no JWT secret.

To build and run one by hand — the way to test the image before a release, or to
try the engine outside the desktop app:

```bash
docker build -f apps/engine-rs/Dockerfile -t sitesurveyor-engine:dev .
docker run --rm -p 127.0.0.1:8642:8642 -e ENGINE_API_TOKEN=… \
  -v sitesurveyor-state:/state sitesurveyor-engine:dev
```

What it answers is the whole Sandbox surface: `/health` (with a `capabilities`
map the page gates controls on), `/status`, the catalogue (`/sources`,
`/presets`, `/constraints`, `/weights`, `/coverage`), `/target`, the layer index
with statistics and per-file georeferencing, `/tiles`/`/tiles-rgb` and
`/identify`, `/files`, the `/ws` file manager, the settings routes, `/outcomes`,
weighted-overlay `/run` for every catalogue category, and the job routes
(`/fetch`, `/timeseries`, `/dossier`, `/jobs/:id`, `/jobs/:id/events` over SSE).
Fetch tries DE Africa WCS when the workspace token is saved and falls back to
public STAC (Earth Search) for DEM, landcover and Sentinel-2; fetched files are
stored as they arrive and placed by their own GeoTIFF tags. The one route that
still answers `501` is `/artifacts/restore` without a Supabase service key on
the engine. [`apps/engine-rs/README.md`](apps/engine-rs/README.md) has the
route table.

## Where the engine's data lives

`ENGINE_STATE_DIR` is the engine's whole store, and in the desktop app that is
the directory the shell mounts at `/state`. A container without a volume starts
empty, and a state directory removed between launches loses the folders, the
outputs and the settings a project saved.

The Python engine also mirrored what it produced into the `workspace-artifacts`
bucket in Supabase Storage. Restoring from that archive happens two ways: the
engine itself when `ENGINE_SUPABASE_SERVICE_ROLE_KEY` is set (service-key
download), or — the desktop default — the Sandbox panel, which fetches a
signed URL and uploads the bytes into the workspace. The Sandbox's file
manager works against the engine's own disk either way.

## Hostnames and DNS

[`DNS.md`](DNS.md) records the records that matter, and why the engine has no
name in this zone: it is a container on `127.0.0.1`, so it needs no record
anywhere, and a CNAME at `@` cannot coexist with the MX/SPF/DMARC records that
carry the email on Titan.

## What each deploy needs afterwards

**After a frontend deploy:** nothing, if the Render variables are set. Check that
the SPA rewrite is live:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://sitesurveyor.tech/workbench   # 200, not 404
```

**After a desktop release:** the installer is built by `desktop-release.yml`; on
a machine with Docker running, the Sandbox should report its container up rather
than a Docker error:

```bash
docker ps --filter name=sitesurveyor-engine
```

**Once, in Supabase:** Auth → URL Configuration must list
`https://sitesurveyor.tech` and `https://sitesurveyor.tech/auth/callback`, or
confirmation links and OAuth sign-ins bounce.

**For Supabase Pro operations** (plan, compute, Postgres backups, billing
alerts and monitoring), see [`SUPABASE_PRO_OPERATIONS.md`](SUPABASE_PRO_OPERATIONS.md);
those are dashboard steps. For the repository's encrypted S3-compatible Storage
backup/restore automation, see [`STORAGE_BACKUP_RESTORE.md`](STORAGE_BACKUP_RESTORE.md).
Its schedule is daily at 03:41 UTC; configure every required secret before
pushing the workflow to the default branch. Missing secrets fail visibly.

Roll the Storage backup out in stages, not all at once (full detail in
`STORAGE_BACKUP_RESTORE.md`, "Staged rollout"): (1) offline doctor
`npm run storage:doctor` — no network, prints variable names only;
(2) read-only live doctor `npm run storage:doctor -- --live` — Supabase
`listBuckets` plus one bounded S3 `ListObjectsV2` page (max 1000 entries,
single request, no pagination), never any write;
(3) one small real encrypted backup; (4) a restore dry-run;
(5) a scratch-project restore drill; only then (6) enable the daily schedule.
The workflow itself runs the read-only doctor as a preflight before every real
backup. Budget with the cost formula (total bytes × retention copies kept,
plus provider storage/egress/request charges; source egress also counts
against the Pro plan's allowance) before choosing the keep count. To stop the
schedule later, disable the workflow in the GitHub Actions tab or remove the
`schedule:` trigger via pull request; existing backups stay restorable, and
rolling back a bad backup means restoring an earlier backup id. Note: the
workspace quota migration is maintained separately from this guide; treat
the migration file in `supabase/migrations/` as authoritative for quota
attribution and indexing — it documents that index query-plan verification
on the live project is still pending.

## Deploying is a CLI action, not a git hook

`release.yml` builds and checks; it does not deploy. Render deploys on push
through its own integration, and the engine image is built from
`apps/engine-rs/Dockerfile` and pulled by each desktop install. The old Render
deploy-hook job is gone.

## Local development

Not part of the deployment, but the same code:

```bash
cd apps/web && npm run dev                                  # http://localhost:5174
cd apps/engine-rs && ENGINE_STATE_DIR=./state cargo run     # the engine a desktop build can reach
```

The browser has no Sandbox: `/workbench` sends a browser build home, because
there is no container there. To work on the Sandbox page, run the desktop shell
(`npm run dev:desktop`) with Docker running and start the engine container from
the app.
