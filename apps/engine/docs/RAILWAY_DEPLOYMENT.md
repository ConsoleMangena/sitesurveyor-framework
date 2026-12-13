# Deploying on Railway

Three services, one project (`sitesurveyor`), environment `production`:

| Service | Source | Runs |
| --- | --- | --- |
| `web` | repository root, `Dockerfile` | the SPA behind nginx |
| `engine-api` | `apps/engine`, `Dockerfile` + `INSTALL_WORKBENCH_API=true` | `python -m src.api`, the hosted Sandbox engine |
| `engine-worker` | `apps/engine`, `Dockerfile` | `python worker.py`, claims `survey_runs` |

`apps/engine` builds both engine roles from one image. The only difference is the
build arg `INSTALL_WORKBENCH_API`: Railway passes a service's variables to a
build as build args when the Dockerfile declares them, so the API service sets it
to `true` and gets fastapi/uvicorn while the worker image stays lean.

## Settings that live on the service, not in the repo

Config-as-code (`railway.json`) is deprecated, and two engine services share
`apps/engine`, so their run commands cannot come from one file. They are set on
the service instances:

| Service | Start command | Health check | Restart |
| --- | --- | --- | --- |
| `web` | image default (nginx) | `/` | on failure |
| `engine-api` | `python -m src.api` | `/health` | on failure |
| `engine-worker` | `python worker.py` | none | always |

The worker's start command must be explicit. The image declares an
`ENTRYPOINT` and no `CMD`, and a platform that runs an explicit command cannot
find one in that image: the deploy fails with "The start command's executable
could not be found" until the service names `python worker.py`.

## Variables

`web` (build args — the Dockerfile declares each one):

```text
VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY VITE_SOLANA_CLUSTER
VITE_SOLANA_TREASURY_ADDRESS VITE_ENGINE_URL VITE_PUBLIC_APP_URL
VITE_CARTO_API_KEY VITE_ENABLE_PLATFORM_ADMIN_SIGNUP
PORT=80
```

A variable the Dockerfile does not declare as `ARG` is silently dropped from the
build: the bundle then ships without it. If a `VITE_*` value does not appear in
`dist/assets/*.js`, that is the reason.

`engine-api`:

```text
INSTALL_WORKBENCH_API=true  PORT=8080  ENGINE_API_TOKEN=<secret>
ENGINE_API_ALLOW_EXEC=false ENGINE_CORS_ORIGINS=https://<web-domain>
SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY
```

`engine-worker`:

```text
SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY SITESURVEYOR_STATE_DIR=/app/state
GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR SWOT_RIVERSP_CONCEPT_ID=C2799438299-POCLOUD
EARTHDATA_TOKEN DE_AFRICA_TOKEN           # still required before it can fetch
```

## Deploying

The engine is uploaded as a staged archive of the tracked tree, because the
working copy holds ~400 MB of local imagery under `apps/engine/data/raw` that the
build does not need:

```bash
STAGE=$(mktemp -d)
git archive HEAD apps/engine | tar -x -C "$STAGE" --strip-components=2
railway up "$STAGE" --path-as-root -s engine-api --ci
railway up "$STAGE" --path-as-root -s engine-worker --ci
```

The web service deploys from the repository root (45 MB of tracked files;
`node_modules` and the engine's imagery are ignored):

```bash
railway up -s web --ci
```

## After a deploy

```bash
curl -s https://<engine-domain>/health                     # 200, status ok
curl -s -o /dev/null -w '%{http_code}\n' https://<engine-domain>/layers   # 401
curl -s -H "Authorization: Bearer $ENGINE_API_TOKEN" https://<engine-domain>/layers
curl -s -o /dev/null -w '%{http_code}\n' https://<web-domain>/            # 200
```

Two things the deployment cannot set for you:

1. **Supabase redirect allowlist** — add `https://<web-domain>` (and
   `/auth/callback`) to the project's Auth redirect URLs, or email confirmation
   and OAuth sign-ins will bounce to the old origin.
2. **The Sandbox token** — the browser keeps `ENGINE_API_TOKEN` per browser, so
   each user pastes it once on the Sandbox connect screen (the URL is already
   baked in through `VITE_ENGINE_URL`).

## Why the image pins Node 24

`apps/web/package-lock.json` is written by npm 11/12. `node:22-alpine` ships npm
10, which rejects that lock with `Missing: typescript@6.0.3 from lock file` and
fails the build. The builder stage is `node:24-alpine` for that reason.
