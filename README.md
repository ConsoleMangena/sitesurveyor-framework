<p align="center">
  <img src="apps/web/public/logo.svg" alt="SiteSurveyor logo" width="180" />
</p>

<h1 align="center">SiteSurveyor</h1>

<p align="center"><strong>SiteSurveyor: A Hybrid On-Chain/Off-Chain Architecture for Secure and Verifiable Surveying Systems</strong><br />
An open-source reference architecture.<br />
<a href="https://sitesurveyor.tech">https://sitesurveyor.tech</a> · <a href="paper/main.pdf">Preprint (PDF)</a></p>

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

- **wallet-based authentication** — Sign In With Solana, with Ethereum (SIWE) verified by the same
  Edge Function, alongside email and GitHub;
- **USDC invoice payment** — an SPL transfer the payer's wallet signs to the treasury address the
  deployment configures. The transfer is **not** verified server-side: a `BEFORE INSERT OR UPDATE`
  trigger on `payments` (`validate_payment`) checks only that the payment's workspace matches the
  invoice's and that cumulative payments do not **exceed** the invoice total. It does not identify
  the payer, does not require the amount to reach the total, and does not check that a transfer
  happened at all. With the shipped defaults (devnet cluster, empty treasury) the on-chain button
  is hidden until a deployment sets both;
- **wallet-signed SHA-256 digests** that let a third party verify a file has not changed without
  ever seeing its contents.

An AI assistant is treated as an **operational actor**, not a chat window: it reaches the workspace
through a bounded tool registry — 21 tools over 18 readable and 5 writable tables, all allowlisted
— has payloads sanitised against the live schema, reads its own writes back before reporting
success, and returns `pending_confirmation` for destructive calls until the user confirms. Calls
that spend workspace credits, such as launching a satellite survey, take the same gate.

The Earth Observation engine is a Rust (axum) service in `apps/engine-rs` — 54 routes, all but
`/health` behind a token — which the desktop shell runs in a local container. The **Sandbox is a
desktop feature, not a web one**: its raster pipeline (coverage fetch from DE Africa WCS with a
public-STAC fallback, slippy-map tiling from each layer's own georeferencing, weighted-overlay
scoring for every catalogue category, background jobs over SSE, and a summary dossier) runs in that
container. `/health` advertises `capabilities`, so a Sandbox talking to an older engine build
disables what that build does not serve instead of offering dead controls — and says so, since
artifact restore answers `501` when the engine has no service-role key.

## Contributions

Following the paper, the reference architecture contributes:

1. a **tenant-scoped data core** that connects quote, project, job, evidence, cost and payment to a
   single record, enforced by PostgreSQL row-level security on every tenant table (137
   `enable row level security` statements across 100 migrations), not only by application code;
2. an **evidence-anchoring service** with two modes: hash-only (publishes an attachment identifier
   and a SHA-256 digest) and opt-in full-file mode (AES-256-GCM encrypted chunks under a
   passphrase-wrapped key, where the chain receives only digests — the file hash, the manifest hash
   and the chunk count);
3. an **allowlisted agent tool surface**, a bounded agent rather than a better agent loop, with
   schema-validated writes, read-back verification and confirmation for deletes;
4. a **satellite analysis engine** that turns open Earth-observation products into ranked field
   targets and deliverables the workspace can render.

The workspace is motivated by surveying, but the data core is not bound to it: any practice that
must keep a private operational record and later prove what was produced can reuse these
foundations.

## Live deployment

The reference web app is served at **[https://sitesurveyor.tech](https://sitesurveyor.tech)** from
[Render](render.yaml). That deployment is the workspace, AI assistant and finance surfaces, plus the
public survey-response link and the OAuth consent page — and no Earth Observation Sandbox, because
the Sandbox is a desktop feature and the engine runs on the analyst's own machine. No engine is
hosted for the web any more, and the Python services that ran one are gone rather than relocated.
[`DEPLOYMENT.md`](DEPLOYMENT.md) is the map; [`DNS.md`](DNS.md) is the hostname record. It is the
maintainer's own instance: you are welcome to explore it, but it is not a shared demo and nothing
you do there reaches your own workspace. For your own data, deploy from this repository and supply
your own accounts as described below.

## Download

The current release is [v2.3.0](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/tag/v2.3.0).
Releases are cut from `v*` tags and every one carries its installers, so an older version is a tag
away on the [releases page](https://github.com/ConsoleMangena/sitesurveyor-framework/releases).

| File | What it is |
| --- | --- |
| [Windows installer (MSI)](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/download/v2.3.0/SiteSurveyor_2.3.0_x64_en-US.msi) | `SiteSurveyor_2.3.0_x64_en-US.msi`, 20.5 MB — the Windows build the in-app updater installs from. The NSIS `SiteSurveyor_2.3.0_x64-setup.exe` sits beside it in the same release |
| [Web app (zip)](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/download/v2.3.0/sitesurveyor-web.zip) | The built React bundle (`dist/`), ready to host on any static server |
| [macOS installers](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/tag/v2.3.0) | `SiteSurveyor_2.3.0_x64.dmg` (Intel) and `SiteSurveyor_2.3.0_aarch64.dmg` (Apple silicon) |
| [Linux installers](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/tag/v2.3.0) | `.deb`, `.rpm` and `.AppImage`, 64-bit |
| `latest.json` | The updater manifest every installed app polls. Each entry carries a minisign signature the app verifies before installing; the release fails if the manifest does not cover all four targets (Windows x64, macOS arm64, macOS x64, Linux x64) |
| Microsoft Store package (MSIX) | `SiteSurveyor_<version>_x64.msix`, which the Store signs, hosts and updates. Not part of v2.3.0: the release job builds it only once the Product identity assigned in Partner Center is set as the `MSIX_*` repository variables |

Every asset URL has the same shape —
`releases/download/v<version>/<asset>` — so linking a new version is a matter of changing the tag.
Installers are built for Windows (64-bit), macOS (Apple silicon and Intel) and Linux (64-bit), and
their filenames carry the app version. The MSIX is signed by the Microsoft Store, which is the only
route that needs no certificate of our own; the `.msi`, `.exe`, `.dmg`, `.deb` and `.AppImage` are
**not** code-signed, and only the updater payload is, with the minisign key bundled in the app and
verified before an update installs. A first launch of an unsigned build therefore asks for a
confirmation — Gatekeeper on macOS, SmartScreen on Windows. The desktop shell is a wrapper around
the web app,
so either surface uses the same workspace and the same account — with one difference that matters:
the Sandbox is in the desktop app only, because it needs the engine container, and the desktop app
needs a **Docker-API container runtime** for that: [Kiri](https://runkiri.com), which the shell
probes first, or Docker Desktop. No `docker` CLI is required.

## What is implemented today

| Area | What you can do |
| --- | --- |
| Projects & teams | Projects, jobs, clients, quotes, invoices, crew assignment, scheduling, time and expenses |
| Evidence | File manager with versions and soft delete; hash-only or optional encrypted full-file anchoring on Solana |
| AI | Streaming chat with conversation memory and 21 allowlisted tools over workspace data, files and CAD records, with read-back verification and confirmation before destructive or credit-spending calls |
| Surveying tools | Project CAD models (drawings, layers, entity metrics) readable and inspectable by the AI — the assistant reads them, the web app does not yet author them; and — in the desktop app only — a Sandbox over the Rust Earth Observation engine: workspace files, the layer index with real statistics and georeferencing, the survey catalogue and the outcomes ledger, coverage fetch (DE Africa WCS, public-STAC fallback), map tiling and point identification, weighted-overlay scoring for water/minerals/soil/hazard over prepared rasters, background jobs with a live console, a Rust script editor (single-file or Cargo project), and a summary dossier |
| Workspaces | Personal and business workspaces with row-level security, plus platform administration views |

The **web app is the shared frontend**. `apps/desktop` is a Tauri (Rust) shell that packages it as a
native window (download an installer for your platform from
[Releases](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/latest), or build it
yourself); there is no mobile shell in this repository. Commit defaults are **Solana devnet** and
**PesePay sandbox**, demonstration values, not production settlement.

## What an anchored digest does and does not establish

| Established | Not established |
| --- | --- |
| The presented bytes equal the digested bytes | Who produced the bytes |
| The digest existed on-chain at a slot | That the survey is correct |
| The wallet paid for and signed the statement | Legal ownership or title |
| The manifest hash identifies the chunk set, and a holder of the manifest can verify each chunk | Confidentiality of the plaintext from the anchor itself — full-file mode stores AES-256-GCM ciphertext, but only a passphrase protects it |
| The paying wallet recorded the payment against the invoice | That the transfer behind it settled as recorded |

The repository states its **non-claims** plainly: it does not certify survey accuracy, it does not
make a sandbox payment settled, and it does not treat a hash as proof of authorship. Anchoring
proves that a wallet anchored a digest at a time and nothing more. Review [SECURITY.md](SECURITY.md)
before handling real client data.

## Stack

| Layer | What it is |
| --- | --- |
| Web | React 19.3, TypeScript 6.0, Vite 8.3, Tailwind, TanStack Table, Leaflet and `pmtiles`/`geotiff` for the Sandbox map, CodeMirror 6 for the script editor — an installable PWA |
| Desktop | Tauri 2.12 (Rust) shell around the same web build, with a container supervisor that pulls and runs the engine image |
| Engine | Rust, axum 0.7 — one crate with 15 direct dependencies and 34 source files; one binary, no Python and no GDAL |
| Backend | Supabase: PostgreSQL with row-level security, Storage, Auth, 10 Edge Functions, 100 migrations |
| AI | Supabase Edge Function calling NVIDIA NIM (`NVIDIA_API_KEY`, required); an optional `MISTRAL_API_KEY` enables the selectable Mistral models, without which those choices fall back to the default NVIDIA model. `ai-gateway/` is an optional self-hosted host and MCP server |

## Tests and CI

The claims above are held by checks that run in CI, not by inspection:

| Suite | Size |
| --- | --- |
| Web (Vitest, jsdom) | 160 test files under `apps/web/src` — 1,466 cases on the last full run, since `it.each` blocks expand at run time |
| Engine (Rust) | 273 tests across 31 of 34 source files |
| Desktop shell (Rust) | 16 tests |
| Supabase Edge Functions (Deno) | 151 tests across 15 files |
| MCP server | 32 test declarations — 36 cases once `it.each` expands |

Web coverage floors are deliberately low and stated as such: statements 20 %, branches 18 %,
functions 16 %, lines 20 %. `.github/workflows/ci.yml` is the gate, with seven jobs: web
(lint at a 43-warning ceiling, typecheck, tests with coverage, build), desktop (`cargo check`,
clippy `-D warnings`, `fmt --check`), MCP, engine (fmt, clippy, `cargo test`, Docker build), Deno
functions, migrations applied to an empty database, and the four deterministic AI harnesses
(`ai:skills-check`, `ai:memory-check`, `ai:models-check`, `ai:rounds-check` — `ai:eval` itself calls
the live model and is deliberately kept out of CI). `secret-scan.yml` runs gitleaks over full
history, weekly as well as on every push.

## Repository layout

```text
apps/web/               React 19 + TypeScript PWA (the system: auth + workspace)
apps/desktop/           Tauri (Rust) desktop shell over apps/web (Windows, macOS, Linux)
apps/engine-rs/         Rust (axum) Earth Observation engine, run by the desktop shell as a local
                        container (image: ghcr.io/consolemangena/sitesurveyor-engine)
ai-gateway/             Optional self-hosted AI host + SiteSurveyor MCP tools
supabase/               Postgres schema (100 migrations, RLS on every tenant table) and 10 Edge
                        Functions: ai-chat, portfolio-ai, satellite-survey, pesepay, web3-auth,
                        solana-data, notification-digest, deliverable-file, admin-user-actions,
                        delete-user. Anchoring is client-side, not here
packages/tsconfig       Shared config scaffolding (declared workspace; nothing extends it yet)
scripts/ai-eval/        Four deterministic AI harnesses, plus run.ts (ai:eval), which calls the live model
paper/                  Preprint source and build instructions; main.pdf is the build output
.github/workflows/      CI, release, desktop release, secret scan, artifact cleanup
```

`render.yaml` is the web deploy blueprint and `turbo.json` the task graph. The project-description
sites (portfolio, marketplace, academy) live in their own repositories: `sitesurveyor-portfolio`,
`sitesurveyor-marketplace` and `sitesurveyor-academy`.

## Quick start

Requires Node 22 (22.13 or newer — Vite 8 wants 22.12+, jsdom 22.13+; `npm run ai:eval` runs
TypeScript directly and wants 22.18+) and a Supabase project. For AI chat you also need an NVIDIA
NIM key, set as a **Supabase secret**, not a browser variable. The Sandbox adds one more
requirement, and only in the desktop app: a Docker-API container runtime (Kiri, or Docker Desktop),
which runs the engine container.

```bash
npm ci                                     # one root install: web, desktop, packages/*, ai-gateway, its MCP server, scripts/ai-eval
cp apps/web/.env.example apps/web/.env     # set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
npx supabase link --project-ref <ref>      # once; db:push needs the link and the database password
npm run db:push                            # apply migrations to your Supabase project
npm run dev                                # http://localhost:5174
```

`npx supabase link` rewrites `project_id` in the **tracked** `supabase/config.toml`, which ships the
maintainer's project ref — commit your own or keep that change local. `db:push` needs the link and
the project's database password.

Root scripts: `npm run dev`, `npm run build`, `npm run typecheck`, `npm run lint`, `npm test`,
`npm run test:coverage`, `npm run ai:eval`. `build`, `test`, `typecheck` and `lint` are Turbo tasks
that run in whichever workspaces define them: `build` in the web app, the desktop shell and both
gateway packages, `test` and `typecheck` in the web app and the MCP server, `lint` in the web app
only. `dev`, `dev:web`, `build:web` and `build:desktop` are already scoped to one package; plain
`build` is the workspace-spanning one.
Only `VITE_*` values reach the browser, so they must be treated as public: never put service-role
keys, seed phrases or provider secrets in `apps/web/.env`. The example file also sets
`VITE_SOLANA_CLUSTER` (devnet by default) and `VITE_SOLANA_TREASURY_ADDRESS` (empty by default,
which hides the "Pay with Phantom" button).

**Bring your own accounts.** The reference site runs on Render, but this repository does not come
with credentials you can borrow: you supply your own Supabase project and your own provider keys.
The engine's sources are keyless — DE Africa WCS and the STAC fallback need no token, and only
their URLs can be overridden (`ENGINE_DEAFRICA_WCS_URL`, `ENGINE_STAC_SEARCH_URL`). Nothing here
reaches the maintainer's deployment, and the values in `apps/web/.env` and in the engine's
environment are yours alone.

The desktop shell packages the same web app as a native window, and starts the engine container
that its Sandbox connects to. Either download an installer from
the [latest release](https://github.com/ConsoleMangena/sitesurveyor-framework/releases/latest) or
build it yourself: it needs a Rust toolchain and the platform build tools, plus a Docker-API
container runtime (Kiri or Docker Desktop) on the machine that will run the Sandbox. See the
[desktop shell guide](apps/desktop/README.md) and the [engine guide](apps/engine-rs/README.md).

```bash
npm run dev:desktop        # native window against the dev server
npm run build:desktop      # installers in apps/desktop/src-tauri/target/release/bundle
```

The shell pulls `ghcr.io/consolemangena/sitesurveyor-engine:<its own crate version>`, so a release
tag must be `v<crate version>` — the engine image is published per tag and a mismatch leaves the
Sandbox pulling a tag that was never pushed.

## Read next

| Document | Contents |
| --- | --- |
| [User guide](USER_GUIDE.md) | Day-to-day surveyor workflows |
| [Design](DESIGN.md) | Architecture, data flows and design decisions |
| [Security](SECURITY.md) | Data boundaries, two anchoring modes, deployment checklist |
| [Authentication](AUTHENTICATION.md) | Email, GitHub and wallet sign-in |
| [Product brief](PRODUCT.md) | Users, positioning and constraints |
| [Deployment](DEPLOYMENT.md) | What ships where, and the engine container |
| [DNS](DNS.md) | Hostname record for sitesurveyor.tech |
| [Web app guide](apps/web/README.md) | Frontend setup, structure, PWA and testing |
| [Desktop shell guide](apps/desktop/README.md) | Tauri shell: toolchain, dev loop, installers |
| [Engine guide](apps/engine-rs/README.md) | Rust Earth Observation engine: routes, configuration, capabilities and workspace scoping |
| [AI gateway guide](ai-gateway/README.md) | Optional self-hosted chat host and MCP server |
| [Paper](paper/README.md) | Preprint source and build instructions |
| [Contributing](CONTRIBUTING.md) | Setup, checks and pull request expectations |
| [Code of conduct](CODE_OF_CONDUCT.md) | Community expectations and enforcement |

Found a vulnerability? Report it privately as described in [SECURITY.md](SECURITY.md) rather than
opening a public issue.

## Citing

The [research series](paper/README.md#research-series) includes working drafts on survey evidence, Earth observation and AI agents.

If you use SiteSurveyor in research, cite the preprint (Harvard style; the machine-readable form is
[CITATION.cff](CITATION.cff)):

> Mangena, C. (2026) ‘SiteSurveyor: a hybrid on-chain/off-chain architecture for secure and
> verifiable surveying systems’. Zenodo. Available at: https://doi.org/10.5281/zenodo.24288094
> (Accessed: 16 December 2026).

For the software itself:

> Mangena, C. (2026) *SiteSurveyor Framework* [Computer software]. Eineva Incorporated. Available at:
> https://github.com/ConsoleMangena/sitesurveyor-framework (Accessed: 16 December 2026).

## License

MIT, see [LICENSE](LICENSE).
