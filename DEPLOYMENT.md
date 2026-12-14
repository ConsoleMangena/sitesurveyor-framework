# Deployment

The website and the engine deploy separately; nothing overlaps.

| What | Where | Why there |
| --- | --- | --- |
| Website (`sitesurveyor.tech`, `www`) | **Render** static site | free, CDN-served, and the apex can point at it without touching email DNS |
| Engine (the Sandbox backend) | **a host you choose** | one Rust binary on `$PORT` behind HTTPS, built from `apps/engine-rs` |

```
browser ──► sitesurveyor.tech                 Render    (React SPA, /index.html fallback)
   │
   └─────► <your engine host>                 your host (axum, token-guarded, CORS allowlist)
```

The two Railway services that ran the old Python engine (`engine-api` for the
HTTP API, `engine-worker` for the `survey_runs` poller) are being stopped, and
`engine-api-production-2f700d43.up.railway.app` stops answering with them. What
runs now is the Rust service in `apps/engine-rs`; this repository does not host
it for you.

## Frontend — Render

`render.yaml` is a **web-only** blueprint. A push to `main` deploys it; the
service is `sitesurveyor-web`.

```text
build:   cd apps/web && npm install && npm run build
publish: ./apps/web/dist
rewrite: /*  →  /index.html
```

The rewrite is what keeps `/workbench` and `/workspace/...` working on a refresh:
without it Render answers 404 for any path the CDN has no file for.

Environment (the blueprint supplies the Solana and app-URL values as literal
values, so a sync ships them in the bundle):

```text
VITE_SUPABASE_URL  VITE_SUPABASE_ANON_KEY
VITE_SOLANA_CLUSTER  VITE_SOLANA_RPC_URL  VITE_SOLANA_USDC_MINT  VITE_SOLANA_TREASURY_ADDRESS
VITE_ENGINE_URL=<your engine>    # render.yaml still carries the retiring Railway host
VITE_PUBLIC_APP_URL=https://sitesurveyor.tech
```

Every `VITE_*` value is public by definition — it is compiled into the bundle.
Anything secret belongs in the engine's variables, never here.

## Engine — one Rust container

The engine is `apps/engine-rs`: an axum binary with no Python and no GDAL, so
there is no interpreter or geospatial library to install beside it. It reads its
configuration from environment variables only, and it has exactly one credential:

| Variable | Default | Meaning |
| --- | --- | --- |
| `ENGINE_PORT` | `8642` | port to bind |
| `ENGINE_STATE_DIR` | `./state` | workspace root: `data/raw`, `data/external`, `outputs`, `config`, `scripts` |
| `ENGINE_API_TOKEN` | unset | shared secret; when set, every route but `/health` needs `Authorization: Bearer <token>` or `?token=` |
| `ENGINE_SUPABASE_URL` | the project in `apps/web/.env` | the Supabase project whose sessions the engine also accepts |
| `ENGINE_JWT_AUDIENCE` | `authenticated` | the audience a session token must carry |
| `ENGINE_CORS_ORIGIN` | `*` | the origin a browser Sandbox is served from |
| `RUST_LOG` | `info` | tracing filter |

With no token the engine assumes it is on an analyst's own machine, where the
filesystem boundary *is* the tenancy. A deployment always sets one, pins
`ENGINE_CORS_ORIGIN` to the site's own origin and mounts `ENGINE_STATE_DIR` as a
volume — a container without one starts empty.

```bash
docker build -t sitesurveyor-engine apps/engine-rs
docker run -p 8642:8642 -e ENGINE_API_TOKEN=… -v sitesurveyor-state:/state sitesurveyor-engine
```

The engine verifies no Supabase token: the ES256/HS256 split the Python service
needed, and the `SUPABASE_JWT_SECRET` that went with it, are gone. `/health`
stays open so a health check can tell liveness from permission.

What it answers is the workspace half of the Sandbox: `/health`, `/status`, the
catalogue (`/sources`, `/presets`, `/constraints`, `/weights`, `/coverage`),
`/target`, the layer index with statistics, `/files`, the `/ws` file manager,
`/scripts`, the settings routes and `/outcomes`. Everything that needs the raster
pipeline — fetching coverages, scoring a survey, map tiling, dossiers, the console
runner — answers `501` with a `detail` naming what is missing, so a deployment
cannot look like a working survey engine when it is not.
[`apps/engine-rs/README.md`](apps/engine-rs/README.md) has the route table.

## Where the engine's data lives

`ENGINE_STATE_DIR` is the engine's whole store, and on a host it has to be a
volume. The Python engine also mirrored what it produced into the
`workspace-artifacts` bucket in Supabase Storage and could pull a file back from
that archive; both went with it, and `/artifacts/restore` is one of the `501`s.
The Sandbox's file manager works against the engine's own disk.

## Desktop — one window, whichever engine answers

The desktop shell ships the same Sandbox as the web app and spawns nothing: the
window loads `/workbench` and the page connects to an engine over HTTP.

| Mode | Engine | What it means |
| --- | --- | --- |
| `cloud` | `DEPLOYED_ENGINE_URL` (`apps/web/src/features/workbench/engineApi.ts`), or `VITE_ENGINE_URL` in a web build | a deployment you configured; the operator pastes its shared secret once and it stays in that machine's browser storage, never in the bundle |
| `local` | an engine on `127.0.0.1` | ports `8642`, `8771` and `8000` are probed in order, so a `cargo run` engine is picked up with no URL typed in |

`auto` is the default: the cloud engine when there is a network and a deployment
to reach, the loopback engine when there is not. The choice is remembered
(`localStorage` → `wb:engine-mode`) and offered in the Sandbox's setup screen;
the status bar names the one that answered.

A web build learns its engine URL from `VITE_ENGINE_URL` at build time. A
desktop install is built on the analyst's machine with no deployment variables,
which is why the deployed URL is a constant in the client rather than an env
var — and why moving the engine means editing that constant.

## Hostnames and DNS

[`DNS.md`](DNS.md) records the records that matter, and why the engine has no
name in this zone: it is reached by URL, and a CNAME at `@` cannot coexist with
the MX/SPF/DMARC records that carry the email on Titan.

## What each deploy needs afterwards

**After a frontend deploy:** nothing, if the Render variables are set. Check that
the bundle carries the host you built it with:

```bash
curl -s https://sitesurveyor.tech/assets/*.js | grep -c '<your-engine-host>'
```

A bundle still carrying the retired `engine-api-production…` host leaves the
Sandbox with no engine to talk to.

**After an engine deploy:** the boot log should print `ENGINE_READY port=8642`,
the engine should answer `/health` 200, and `/layers` should answer 401 without a
credential and 200 with the operator token:

```bash
curl -s -o /dev/null -w '%{http_code}\n' "$ENGINE_URL/layers"
curl -s -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $ENGINE_API_TOKEN" "$ENGINE_URL/layers"
```

**Once, in Supabase:** Auth → URL Configuration must list
`https://sitesurveyor.tech` and `https://sitesurveyor.tech/auth/callback`, or
confirmation links and OAuth sign-ins bounce.

## Deploying is a CLI action, not a git hook

`release.yml` builds and checks; it does not deploy. Render deploys on push
through its own integration, and the engine is a container you push to whatever
host you chose. The old Render deploy-hook job is gone.

## Local development

Not part of the deployment, but the same code:

```bash
cd apps/web && npm run dev                                  # http://localhost:5174
cd apps/engine-rs && ENGINE_STATE_DIR=./state cargo run     # the engine it connects to
```

On `localhost` the Sandbox probes `127.0.0.1:8642`, `8771` and `8000` and
connects to the first that answers, so no URL is typed in.
