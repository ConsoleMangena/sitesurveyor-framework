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

## Where fetched data lives — Supabase Storage

The engine's disk is a cache. Its archive is the `workspace-artifacts` bucket,
one path per workspace:

```text
workspace-artifacts/<workspace_id>/<kind>/<site_slug>/<cache_key>/<file>
```

`kind` is `raw` (a fetched DE Africa coverage), `output` (a dossier, a stats
table, a report) or `deliverable`. `public.workspace_artifacts` is the index:
path, size, provenance — the `.src` sidecar's coverage id — and which workspace
owns it.

- A fetch asks the archive before it calls DE Africa, so a container that was
  just redeployed starts warm instead of paying for the same box again.
- After a fetch or a survey run, what was produced is uploaded with its
  provenance.
- Raw coverages expire after 30 days (`artifacts.RAW_TTL_DAYS`, pruned once as
  the API starts up). Outputs and deliverables never expire: a raster can be
  fetched again, a signed dossier cannot be reproduced from nothing.
- The Sandbox's Files panel has a **Storage archive** group that lists what the
  workspace holds in Storage and can put a file back where `cfg.RAW` or
  `cfg.OUT` points.
- A file that exists only on a desktop can be pushed up with the same panel's
  upload icon. That needs write policies a signed-in member may use, which
  `20270107000000_artifact_member_push.sql` grants — scoped to their own
  workspace prefix and nothing else. A desktop sidecar has no service role, so
  without that grant the files that make a laptop worth using would never leave
  it.

This needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` on the engine; both are
already set on `engine-api`. A desktop sidecar has neither, so its workspace is
`local` and its disk is the archive — nothing is uploaded, and nothing changes
under an existing install.

Every request names the workspace it is about. The web app sends
`X-Workspace-Id` (from the signed-in user), and the engine confirms the
membership in `workspace_members` before believing it. Folders, `/ws`, jobs and
the archive all follow that answer: one account cannot list another's rasters,
and a fetch writes into the workspace the browser was showing.

## Desktop — two backends, and it says which

The desktop shell ships the same Sandbox as the web app, and it can point at
either engine:

| Mode | Engine | What it means |
| --- | --- | --- |
| `cloud` | `DEPLOYED_ENGINE_URL` (`apps/web/src/features/workbench/engineApi.ts`) | the workspace's folders, its Storage archive, the tokens it saved, surveys that outlive the laptop |
| `local` | the sidecar the shell spawns, or an engine on `127.0.0.1` | the Python installed here; nothing is uploaded and nothing survives losing the disk |

`auto` is the default: the cloud engine when there is a network and a deployment
to reach, the sidecar when there is not. The choice is remembered
(`localStorage` → `wb:engine-mode`) and offered in the Sandbox's setup screen;
the status bar names the one that answered.

A web build learns its engine URL from `VITE_ENGINE_URL` at build time. A
desktop install is built on the analyst's machine with no deployment variables,
which is why the deployed URL is a constant in the client rather than an env
var — without it a signed-in desktop has no way to reach its own workspace.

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
