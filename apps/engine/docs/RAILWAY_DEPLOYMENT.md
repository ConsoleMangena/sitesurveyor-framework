# Deploying the engine on Railway

Two services, one project (`sitesurveyor`), environment `production`:

| Service | Source | Runs |
| --- | --- | --- |
| `engine-api` | `apps/engine`, `Dockerfile` + `INSTALL_WORKBENCH_API=true` | `python -m src.api`, the hosted Sandbox engine |
| `engine-worker` | `apps/engine`, `Dockerfile` | `python worker.py`, claims `survey_runs` |

**The website is not here.** `sitesurveyor.tech` is served by Render from
[`render.yaml`](../../../render.yaml); see [`DEPLOYMENT.md`](../../../DEPLOYMENT.md)
for the whole picture and [`DNS.md`](../../../DNS.md) for the hostnames.

`apps/engine` builds both engine roles from one image. The only difference is the
build arg `INSTALL_WORKBENCH_API`: Railway passes a service's variables to a
build as build args when the Dockerfile declares them, so the API service sets it
to `true` and gets fastapi/uvicorn while the worker image stays lean.

## Settings that live on the service, not in the repo

Config-as-code (`railway.json`) is deprecated, and both services share
`apps/engine`, so their run commands cannot come from one file. They are set on
the service instances:

| Service | Start command | Health check | Restart |
| --- | --- | --- | --- |
| `engine-api` | `python -m src.api` | `/health` | on failure |
| `engine-worker` | `python worker.py` | none | always |

Both start commands must be explicit. The image declares an `ENTRYPOINT` and no
`CMD`, and a platform that runs an explicit command cannot find one in that
image: the deploy fails with "The start command's executable could not be found"
until the service names one.

The API also sets `PORT=8080`. Without it the container is reachable only through
whatever port the domain target happens to be, and the health check fails.

## Variables

`engine-api`:

```text
INSTALL_WORKBENCH_API=true  PORT=8080
ENGINE_API_TOKEN=<secret>                 # operator credential: CLI, worker, curl
SUPABASE_JWT_SECRET=<project JWT secret>  # lets a signed-in user's token through
ENGINE_API_ALLOW_EXEC=false
ENGINE_CORS_ORIGINS=https://sitesurveyor.tech,https://www.sitesurveyor.tech,http://localhost:5174
SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY
EARTHDATA_TOKEN                          # geodetic overlays; optional, honest when absent
```

`engine-worker`:

```text
SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY SITESURVEYOR_STATE_DIR=/app/state
GDAL_DISABLE_READDIR_ON_OPEN=EMPTY_DIR SWOT_RIVERSP_CONCEPT_ID=C2799438299-POCLOUD
EARTHDATA_TOKEN DE_AFRICA_TOKEN           # required before it can fetch for a survey
```

`ENGINE_API_ALLOW_EXEC` stays `false`: the hosted API serves layers, tiles and
surveys, while the Python console only runs against a local engine.

Both credentials are in play, and they are not interchangeable:

- **`ENGINE_API_TOKEN`** is the operator's. The CLI, the worker and `curl` use
  it. It says only "you were told the password", so it never goes into a
  browser bundle and never reaches `localStorage`.
- **`SUPABASE_JWT_SECRET`** is what makes the web app work without anybody
  pasting anything. It is the project's JWT secret (Supabase → Project
  Settings → API → JWT Settings), and with it the engine verifies the access
  token every signed-in session already carries — HS256, `aud: authenticated`,
  expiry enforced, `iss` pinned to `SUPABASE_URL` when that is set. The browser
  sends it per request, so an hour-long token never has to be renewed by hand.

Set `SUPABASE_JWT_SECRET` and the Sandbox is simply open to anyone signed into
the site. Rotate it in Supabase and every user token is invalidated with it.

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

Uploading `apps/engine` directly fails with `413 Payload Too Large` for that
reason.

## After a deploy

```bash
curl -s https://engine-api-production-2f700d43.up.railway.app/health          # 200, status ok
curl -s -o /dev/null -w '%{http_code}\n' \
  https://engine-api-production-2f700d43.up.railway.app/layers                # 401
curl -s -H "Authorization: Bearer $ENGINE_API_TOKEN" \
  https://engine-api-production-2f700d43.up.railway.app/layers                # 200, the layer list
curl -s -i -X OPTIONS https://engine-api-production-2f700d43.up.railway.app/layers \
  -H "Origin: https://sitesurveyor.tech" -H "Access-Control-Request-Method: GET" \
  | grep -i access-control-allow-origin                                       # the domain, not *
```

The worker has no port and no health check: it is healthy when its log says
`worker <id> polling for survey jobs` and the process stays up.

## Why the web image pins Node 24

The `web` service is retired, but its image is still the way the repository
builds the bundle outside Render (docker-compose, self-hosting).
`apps/web/package-lock.json` is written by npm 11/12; `node:22-alpine` ships npm
10, which rejects that lock with `Missing: typescript@6.0.3 from lock file`. The
builder stage is `node:24-alpine` for that reason.
