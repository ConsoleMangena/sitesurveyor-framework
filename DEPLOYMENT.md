# Deployment

Two providers, chosen for what each is good at. Nothing overlaps.

| What | Where | Why there |
| --- | --- | --- |
| Website (`sitesurveyor.tech`, `www`) | **Render** static site | free, CDN-served, and the apex can point at it without touching email DNS |
| Engine API (the Sandbox backend) | **Railway** container | needs a GDAL/PROJ image on `$PORT` behind HTTPS |
| Engine worker (guided surveys) | **Railway** container | needs the same image plus a persistent disk, and exactly one instance |

```
browser ──► sitesurveyor.tech            Render   (React SPA, /index.html fallback)
   │
   └─────► engine-api-production-….railway.app   Railway (FastAPI, credential-guarded, CORS allowlist)

survey_runs (Supabase) ◄── engine-worker ── Railway (python worker.py, one instance)
```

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

Environment (the blueprint supplies the last two as literal values, so a sync
ships them in the bundle):

```text
VITE_SUPABASE_URL  VITE_SUPABASE_ANON_KEY
VITE_SOLANA_CLUSTER  VITE_SOLANA_RPC_URL  VITE_SOLANA_USDC_MINT  VITE_SOLANA_TREASURY_ADDRESS
VITE_ENGINE_URL=https://engine-api-production-2f700d43.up.railway.app
VITE_PUBLIC_APP_URL=https://sitesurveyor.tech
```

Every `VITE_*` value is public by definition — it is compiled into the bundle.
Anything secret belongs in the engine's variables, never here.

## Engine — Railway

The engine is closed to the internet, so it has to know who is calling. Two
credentials open it, and they are not interchangeable:

| Caller | Presents | Comes from |
| --- | --- | --- |
| Web app (a signed-in user) | their Supabase access token | the session, read per request by `src/lib/auth/engine-token.ts` |
| CLI, worker, `curl` | `ENGINE_API_TOKEN` | the Railway variable |

`SUPABASE_URL` is what makes the first row work: the engine verifies the token
itself against the project's published keys (`apps/engine/src/api/auth.py`, ES256
via `/auth/v1/.well-known/jwks.json`, `aud: authenticated`, `iss` pinned to
`SUPABASE_URL`). Nobody is asked to paste anything, and no secret travels in the
bundle. `/health` stays open so a health check can tell liveness from permission.

A project still on the legacy HS256 scheme sets `SUPABASE_JWT_SECRET` instead;
`curl -s <project>/auth/v1/.well-known/jwks.json` tells you which you have. Do
not set both — a secret on an ES256 project validates nothing and hides the
misconfiguration behind a configured-looking engine.

Full runbook: [`apps/engine/docs/RAILWAY_DEPLOYMENT.md`](apps/engine/docs/RAILWAY_DEPLOYMENT.md).
In short:

```bash
STAGE=$(mktemp -d)
git archive HEAD apps/engine | tar -x -C "$STAGE" --strip-components=2
railway up "$STAGE" --path-as-root -s engine-api --ci
railway up "$STAGE" --path-as-root -s engine-worker --ci
```

## Hostnames and DNS

[`DNS.md`](DNS.md) records the records that matter and why the apex was not moved
to Railway: a CNAME at `@` cannot coexist with the MX/SPF/DMARC records that
carry the email on Titan, and Railway allows one custom domain per service on
this plan.

## What each deploy needs afterwards

**After a frontend deploy:** nothing, if the Render variables are set. Check
`curl -s https://sitesurveyor.tech/assets/*.js | grep -c engine-api-production`
is non-zero — a bundle without it leaves the Sandbox with no engine to talk to.

**After an engine deploy:** the worker should log `polling for survey jobs`; the
API should answer `/health` 200 and `/layers` 401 without a credential, and 200
with the operator token:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://engine-api-production-….railway.app/layers
curl -s -o /dev/null -w '%{http_code}\n' \
  -H "Authorization: Bearer $ENGINE_API_TOKEN" https://engine-api-production-….railway.app/layers
```

**Once, in Supabase:** Auth → URL Configuration must list
`https://sitesurveyor.tech` and `https://sitesurveyor.tech/auth/callback`, or
confirmation links and OAuth sign-ins bounce.

## Deploying is a CLI action, not a git hook

`release.yml` builds and checks; it does not deploy. Render deploys on push
through its own integration, and Railway is deployed with `railway up` as above.
The old Render deploy-hook job is gone, together with the Render engine services
that ran the worker before Railway.

## Local development

Not part of the deployment, but the same code:

```bash
cd apps/web && npm run dev            # http://localhost:5174
cd apps/engine && ENGINE_API_PORT=8771 python -m src.api   # the engine it connects to
```

On `localhost` the Sandbox probes `127.0.0.1:8642`, `8771` and `8000` and
connects to the first that answers, so no URL is typed in.
