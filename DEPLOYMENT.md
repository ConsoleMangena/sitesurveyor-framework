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

## Frontend — cPanel (self-hosted)

The same artefact, served by Apache or LiteSpeed instead of Render. Nothing runs
on the host: no Node process, no PHP, no proxy. The document root holds files,
`apps/web/public/.htaccess` is what turns them into an app, and Supabase stays
exactly where it is — the edge functions are Deno and cannot run on cPanel at
all, so `supabase functions deploy` remains the way they ship.

| What | Where |
| --- | --- |
| repository | `~/sitesurveyor`, **outside** the document root |
| document root | `~/public_html` (or a subdomain's root), the contents of `apps/web/dist` |
| `.htaccess` | `apps/web/public/.htaccess` — committed, copied into `dist/` by every build |
| Supabase | unchanged: database, storage, auth and the seven edge functions |

The Render blueprint stays canonical; this is the path when the site has to live
on a hosting plan. The rules below are the ones that cost a deploy to discover.

### The Node.js Selector is a build host, not a runtime

*Setup Node.js App* creates a Passenger application **and** a per-app virtualenv
(`~/nodevenv/…`). Only the virtualenv is wanted here: it supplies a Node 20/22
binary for building. The Passenger half must never own the site.

| Field | Value | Why |
| --- | --- | --- |
| Node.js version | `20.20.2` verified; anything `^20.19` or `>=22.12` | Vite 8's own `engines` floor |
| Application root | `sitesurveyor` | the repo, outside the document root |
| Application URL | a throwaway host, e.g. `node.example.com` | never the site's own URL |
| Application startup file | `server.js` (a three-line placeholder) | the panel insists on one |

Pointing the Application root at `public_html`, or the Application URL at the
domain, makes cPanel write a Passenger `.htaccess` that hands **every** request
to Node: the shell, the rewrite and the per-route documents all stop being
served. Keep the app on its own path and the static host keeps the site.

The panel prints the activation line to copy:

```bash
source /home/<user>/nodevenv/sitesurveyor/20/bin/activate
cd ~/sitesurveyor
./scripts/deploy-web.sh --venv /home/<user>/nodevenv/sitesurveyor/20/bin/activate
```

`scripts/deploy-web.sh` is the whole cycle: activate, check the Node floor, check
that `apps/web/.env.production` actually carries `VITE_SUPABASE_URL`, `npm ci`,
`npm run build:web`, then `rsync -a --delete` into the document root. `--dry-run`
shows the rsync plan first; the first run is worth it, because `--delete` clears
anything else living in the document root.

It is `build:web`, never `build`: the root task is `turbo run build`, and the
desktop app's build is `tauri build`, which wants a Rust toolchain the host does
not have.

### The paper PDFs

`vite.config.ts` emits the research PDFs as build assets, reading each from
`paper/`. They are LaTeX output, so `make -C paper` produces them, and the two that
exist are committed: `paper/main.pdf`, which ships as
`/paper/sitesurveyor-preprint.pdf` — the address the landing page and the sign-in
screen link — and `paper/framework.pdf`. That is what lets a runner with no LaTeX
build the site; nothing reads a copy under `public/` any more.

`earth-observation.pdf` and `bounded-agents.pdf` have not been written yet. The
plugin warns and skips a paper it cannot read rather than failing the build, so a
missing paper costs one 404, not a deploy.

### Other things that fail on shared hosting

- **glibc.** rolldown, esbuild and sharp ship native binaries. CloudLinux /
  AlmaLinux 8+ (glibc 2.28) is fine; CloudLinux 7 (2.17) is not. `ldd --version`.
- **LVE memory.** `tsc -b` plus rolldown under a ~1 GB per-process cap can OOM.
  `NODE_OPTIONS=--max-old-space-size=1024`, then fall back to building elsewhere
  and uploading `dist` — the host then needs no Node at all.
- **Caching the shell.** `sw.js`, `workbox-*.js` and every `index.html` are
  `no-cache` in the `.htaccess` on purpose: a PWA that caches those keeps serving
  the previous release to repeat visitors no matter how often you deploy.

### Verifying a self-hosted deploy

```bash
curl -sI https://<domain>/workbench | head -3      # 200, not 404 (the SPA rewrite)
curl -sI https://<domain>/sw.js | grep -i cache    # no-cache, must-revalidate
curl -s  https://<domain>/sitemap.xml | head -3    # built origin, not a placeholder
```

A 404 on `/workbench` means the document root has no `.htaccess`. Supabase →
Auth → URL Configuration must also list the origin and `<origin>/auth/callback`,
or confirmation mail and OAuth bounce; and a new origin means rebuilding with
`VITE_PUBLIC_APP_URL` set to it, because the desktop shell finishes its sign-in
on that page.

### Redirect subdomains — `find` and `academy`

`find.sitesurveyor.tech` and `academy.sitesurveyor.tech` are the addresses people
were given, so they keep working; the pages behind them no longer live here. Both
subdomains answer `301` into `https://sitesurveyor.tech/find/` and
`https://sitesurveyor.tech/academy/`, which are signed-in routes of the app, on
the portal's own origin. That is the whole point of the move: the directory and
the academy read the workspace's records under row-level security, and a session
established on one origin is not visible from another.

Each directory under `sites/` therefore holds two small files — a minimal
`index.html` (a `noindex` document with a meta-refresh fallback, for a host with
`mod_rewrite` switched off) and the `.htaccess` that does the redirect, keeps
HSTS and the security headers, denies `.git` and `.env`, and exempts
`/.well-known/` so AutoSSL can still validate the certificate that makes the
redirect work. They are deliberately **not** npm workspaces: there is no
`package.json`, no dependency and no build, so `npm ci` and turbo ignore them.

| Site | Subdomain | Document root |
| --- | --- | --- |
| `sites/find` | `find.sitesurveyor.tech` | `~/sites/find` |
| `sites/academy` | `academy.sitesurveyor.tech` | `~/sites/academy` |

Both roots sit **outside** `public_html`, which is what keeps the main site's
`mirror --delete` from removing them: that deploy owns `public_html` and nothing
else. A cPanel FTP account is chrooted to its home directory, so the `deploy@`
account rooted at `public_html` cannot write to `~/sites` at all. Each page has its
own account instead, rooted at its own document root, which makes the mirror target
that account's `/` — and keeps a bad deploy to one page. Six secrets in all:

```text
FIND_FTP_SERVER  FIND_FTP_USERNAME  FIND_FTP_PASSWORD
ACADEMY_FTP_SERVER  ACADEMY_FTP_USERNAME  ACADEMY_FTP_PASSWORD
```

The account's directory and the subdomain's document root must be the same path. If
the account is rooted at `~/sites/find` and the domain serves `~/public_html/find`,
the deploy succeeds and the page stays empty.

The job is gated on a repository **variable**, `DEPLOY_STATIC_SITES=true`, so a
push does not fail while those accounts are still being created. Once it is on, it
mirrors `sites/<name>/` and then asserts what each `.htaccess` exists to provide:
`https://<host>/` answering `301` (or `302`, if cPanel terminates the rule itself)
whose `Location` is that subdomain's target in the matrix, with HSTS on the
redirect response. It retries for two minutes, because the document root behind a
shared host has been seen to answer from the previous state of the directory for
about that long after a mirror lands — a shorter window reports a working deploy as
broken.

cPanel's *Git Version Control* is the alternative if six more secrets are
unwelcome: clone this repository once to `~/repos/sitesurveyor-framework`, point
each subdomain's document root at `sites/find` and `sites/academy` inside that
clone, and *Update from Remote* on a pull. No CI, no credentials — the cost is that
a pull drags the whole repository and the redeploy happens on the host.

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
