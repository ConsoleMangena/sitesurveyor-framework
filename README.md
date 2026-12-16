<p align="center">
  <img src="apps/web/public/logo.svg" alt="SiteSurveyor logo" width="180" />
</p>

<h1 align="center">SiteSurveyor</h1>

<p align="center"><strong>Proving What Was Delivered: Evidence Anchoring and Bounded Agency for Professional Service Records</strong><br />
Surveying as the working case, and one reference implementation.<br />
<a href="https://sitesurveyor.tech">https://sitesurveyor.tech</a> · <a href="paper/main.pdf">Preprint (PDF)</a> · DOI: 10.5281/zenodo.24288094</p>

## The problem

A survey engagement yields more than coordinates. It produces a quotation, a schedule, a crew
assignment, field observations, photographs, CAD drawings, cost records, an invoice and ultimately
payment. In common practice these artifacts are scattered across separate systems for data
collection, pricing, photo sharing, presenting results and invoicing, linked only by a project
identifier that is routinely re-entered at every boundary.

Two problems follow:

- **Operational.** The state of a job must be reconstructed from multiple partial views, and that
  reconstruction is often stale.
- **Evidential.** Once a file is delivered to a client or regulator, it is difficult to prove it
  is the same file that was produced in the field.

## What SiteSurveyor is

SiteSurveyor is an open-source, multi-tenant workspace that maintains a **continuous operational
record** of each project (jobs, quotes, invoices, evidence and payments) in a single PostgreSQL
database with row-level security. Instead of buying another tool for each stage, one workspace
holds the record end to end, and external systems are used only for capabilities the workspace
cannot provide.

It is **hybrid by default**: confidential survey content stays off-chain in the database, and
Solana is used only where database guarantees are insufficient:

- **wallet-based authentication** (Sign In With Solana alongside email and GitHub),
- **stablecoin settlement** in USDC, and
- **wallet-signed SHA-256 digests** that let a third party verify a file has not changed without
  ever seeing its contents.

An AI assistant is treated as an **operational actor**, not a chat window: it calls a typed,
allowlisted tool surface scoped to the caller's workspace, reads its own writes back before
reporting success, and requires explicit confirmation for destructive operations. The Earth
Observation engine is a Rust (axum) service in `apps/engine-rs`, which the desktop shell runs as a
local Docker container on the user's own machine — the Sandbox is a desktop feature, not a web one,
and its raster pipeline — coverage fetch (DE Africa WCS with a public-STAC fallback), slippy
map tiling from each layer's own georeferencing, weighted-overlay scoring for every catalogue
category, background jobs over SSE, and a summary dossier — runs in that container.
`/health` advertises `capabilities`, so a Sandbox talking to an older engine build disables
what that build does not serve instead of offering dead controls.

## Contributions

Following the paper, the reference architecture contributes:

1. a **tenant-scoped data core** that connects quote, project, job, evidence, cost and payment to a
   single record, enforced by PostgreSQL row-level security, not only by application code;
2. an **evidence-anchoring service** with two modes: hash-only (publishes an attachment identifier
   and a SHA-256 digest) and opt-in full-file mode (AES-256-GCM encrypted chunks under a
   user-held key, where the chain receives only a manifest hash);
3. an **allowlisted agent tool surface**, a bounded agent rather than a better agent loop, with
   schema-validated writes, read-back verification and confirmation for deletes;
4. a **satellite analysis engine** that turns open Earth-observation products into ranked field
   targets and deliverables the workspace can render; and
5. an **honest deployment and verification story**, including sandboxed and unimplemented
   components.

The workspace is motivated by surveying, but the data core is not bound to it: any practice that
must keep a private operational record and later prove what was produced can reuse these
foundations.

## Live deployment

The reference web app is served at **[https://sitesurveyor.tech](https://sitesurveyor.tech)** from
[Render](render.yaml). That deployment is the workspace, AI assistant and finance surfaces only: the
Earth Observation Sandbox is a desktop feature, and the desktop shell runs its engine in a Docker
container on the analyst's own machine. No engine is hosted for the web any more, and the Python
services that ran one are gone rather than relocated. [`DEPLOYMENT.md`](DEPLOYMENT.md) is the map;
[`DNS.md`](DNS.md) is the hostname record. It is the maintainer's own instance: you are welcome to
explore it, but it is not a shared demo and nothing you do there reaches your own workspace. For your
own data, deploy from this repository and supply your own accounts as described below.

## Download

Users can grab the desktop app from the
[latest GitHub release](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/latest),
which always carries the newest installers.
Prebuilt files are attached to every release
(releases are cut from `v*` tags):

| File | What it is |
| --- | --- |
| [Web app (zip)](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/latest/download/sitesurveyor-web.zip) | The built React bundle (`dist/`), ready to host on any static server |
| [Windows installers (.exe / .msi)](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/latest) | NSIS and MSI installers for the Tauri desktop shell (64-bit Windows). Installer filenames carry the app version, so take them from the release page rather than a deep link that goes stale on the next tag |

The direct link above resolves to the asset of the current release; the [releases page](https://github.com/ConsoleMangena/sitesurveyor-framework/releases)
lists every version. Installers are currently built for Windows only; macOS and Linux users can
run the desktop shell from source (see below). The desktop shell is a wrapper around the web app,
so either surface uses the same workspace and the same account — with one difference that matters:
the Sandbox is in the desktop app only, because it needs the engine container, and the desktop app
needs **Docker** installed and running for that.

## What is implemented today

| Area | What you can do |
| --- | --- |
| Projects & teams | Projects, jobs, clients, quotes, invoices, crew assignment, scheduling, time and expenses |
| Evidence | File manager with versions and soft delete; hash-only or optional encrypted full-file anchoring on Solana |
| AI | Streaming chat with conversation memory and allowlisted tools over workspace data, files and CAD records |
| Surveying tools | Project CAD models (drawings, layers, entity metrics) readable by the AI, and — in the desktop app only — a Sandbox over the Rust Earth Observation engine running in a local Docker container: workspace files, the layer index with real statistics and georeferencing, the survey catalogue and the outcomes ledger, coverage fetch (DE Africa WCS, public-STAC fallback), map tiling and point identification, weighted-overlay scoring for water/minerals/soil/hazard over prepared rasters, background jobs with a live console, a Rust script editor (single-file or Cargo project), and a summary dossier |
| Workspaces | Personal and business workspaces with row-level security, plus platform administration views |

The **web app is the shared frontend**. `apps/desktop` is a Tauri (Rust) shell that packages it as a
native window (download a Windows installer from [Releases](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/latest)
or build it yourself);
`apps/mobile` is still a placeholder for the mobile shell. Commit defaults are **Solana
devnet** and **PesePay sandbox**, demonstration values, not production settlement.

## What an anchored digest does and does not establish

| Established | Not established |
| --- | --- |
| The presented bytes equal the digested bytes | Who produced the bytes |
| The digest existed on-chain at a slot | That the survey is correct |
| The wallet paid for and signed the statement | Legal ownership or title |
| The manifest identifies the chunk set | Confidentiality of the plaintext |

The repository states its **non-claims** plainly: it does not certify survey accuracy, it does not
make a sandbox payment settled, and it does not treat a hash as proof of authorship. Anchoring
proves that a wallet anchored a digest at a time and nothing more. Review [SECURITY.md](SECURITY.md)
before handling real client data.

## Repository layout

```text
apps/web/         React 19 + TypeScript PWA (the system: auth + workspace)
apps/desktop/     Tauri (Rust) desktop shell over apps/web (Windows, macOS, Linux)
apps/mobile/      Placeholder for the Tauri (Rust) mobile shell (Android / iOS)
apps/engine-rs/   Rust (axum) Earth Observation engine, run by the desktop shell as a local
                  Docker container (image: ghcr.io/consolemangena/sitesurveyor-engine)
ai-gateway/       Optional self-hosted AI host + SiteSurveyor MCP tools
supabase/         Postgres schema, RLS policies and Edge Functions (AI, payments, anchoring)
scripts/ai-eval/  Deterministic AI evaluation checks
```

The project-description sites (portfolio, marketplace, academy) live in their own repositories:
`sitesurveyor-portfolio`, `sitesurveyor-marketplace` and `sitesurveyor-academy`.

## Quick start

Requires Node 22.18+, a Supabase project, and (for AI chat) an NVIDIA NIM key. The Sandbox adds one
more requirement, and only in the desktop app: **Docker**, which runs the engine container.

```bash
npm install && npm --prefix apps/web install
cp apps/web/.env.example apps/web/.env     # set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npm run db:push                            # apply migrations to your Supabase project
npm run dev                                # http://localhost:5174
```

Root scripts: `npm run dev`, `npm run build`, `npm run typecheck`, `npm run lint`, `npm test`.
Only `VITE_*` values reach the browser, so they must be treated as public: never put service-role
keys, seed phrases or provider secrets in `apps/web/.env`.

**Bring your own accounts.** The reference site runs on Render, but this repository does not come
with credentials you can borrow: you
supply your own Supabase project, your own Digital Earth Africa token for the engine, and
your own provider keys. Nothing here reaches the maintainer's deployment, and the values in
`apps/web/.env` and in the engine's environment are yours alone.

The desktop shell packages the same web app as a native window, and starts the engine container
that its Sandbox connects to. Either download an installer from
the [latest release](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/latest) or
build it yourself: it needs a Rust toolchain,
the platform build tools and Docker on the machine that will run the Sandbox. See the
[desktop shell guide](apps/desktop/README.md) and the [engine guide](apps/engine-rs/README.md).

```bash
npm --prefix apps/desktop install
npm run dev:desktop        # native window against the dev server
npm run build:desktop      # installers in apps/desktop/src-tauri/target/release/bundle
```

## Read next

| Document | Contents |
| --- | --- |
| [User guide](USER_GUIDE.md) | Day-to-day surveyor workflows |
| [Design](DESIGN.md) | Architecture, data flows and design decisions |
| [Security](SECURITY.md) | Data boundaries, two anchoring modes, deployment checklist |
| [Authentication](AUTHENTICATION.md) | Email, GitHub and wallet sign-in |
| [Product brief](PRODUCT.md) | Users, positioning and constraints |
| [Web app guide](apps/web/README.md) | Frontend setup, structure, PWA and testing |
| [Desktop shell guide](apps/desktop/README.md) | Tauri shell: toolchain, dev loop, installers |
| [Engine guide](apps/engine-rs/README.md) | Rust Earth Observation engine: routes, configuration, capabilities and workspace scoping |
| [Contributing](CONTRIBUTING.md) | Setup, checks and pull request expectations |
| [Paper](paper/README.md) | Preprint source, Zenodo deposit metadata and build instructions |

Found a vulnerability? Report it privately as described in [SECURITY.md](SECURITY.md) rather than
opening a public issue.

## Citing

If you use SiteSurveyor in research, cite the preprint (see [CITATION.cff](CITATION.cff)):

> Mangena, C. (2026). *Proving What Was Delivered: Evidence Anchoring and Bounded Agency for
> Professional Service Records — Surveying as the working case, and one reference implementation*.
> Eineva Labs. Zenodo. https://doi.org/10.5281/zenodo.24288094

## License

MIT, see [LICENSE](LICENSE).
