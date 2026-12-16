# Build artefacts, caches and generated output — deletion manifest

**Area:** every generated directory that exists on disk — dependency trees, bundler output, cargo
targets, Turbo cache, coverage, Supabase CLI state, LaTeX build output.
**Repository:** `sitesurveyor-framework` @ `7f8da22`
**Audited:** 2026-12-16 15:29 UTC, branch `main`, working tree clean apart from `cleanup/`.
**Mode:** read only. Nothing was deleted, moved, renamed or edited. This file is the only write.

Every row states whether the path is **tracked** or **ignored**, its size, why it is generated
rather than authored, the command that regenerates it, and the risk if it is deleted. Sizes are
logical bytes from `robocopy /L /S /BYTES` (method and caveats in §2), not estimates.

---

## 1. Counts

| Bucket | Rows | Bytes |
| --- | --- | --- |
| **Safe now** — pure cache, no build cost | 11 | 52,357,274 |
| **Safe now** — build output, cheap to rebuild | 2 | 22,012,614 |
| **Safe now** — build output, expensive to rebuild | 4 | 40,684,316,114 |
| **Safe now, total** | **17** | **40,758,686,002** |
| **Needs a decision** | 3 | 3,033,161 |
| **Kept because referenced** | 3 | 6,694,530 |

**Total bytes of the safe list: 40,758,686,002 (40.76 GB / 37.96 GiB).**
Of that, **40.68 GB (99.8%) is the four dependency/build trees**; all the actual *caches* in this
repository together are **52.4 MB**.

Not one byte of the safe list is tracked by git (`§2.1`), so applying it changes nothing in the
repository — it only reclaims disk. The only git-visible item in this whole area is the committed
preprint PDF in the *kept* list.

### Read this before adding up the four manifests

Two sibling manifests already name some of these paths. They are repeated here because this
manifest has to be complete on its own for the area, but **do not count them twice**:

- `cleanup/repository-hygiene.md` rows 13–16 list `.turbo/`, `apps/web/coverage/`,
  `packages/types/` and `paper/main.pdf` as "also safe — ignored/local". **Overlap ≈ 54.2 MB**
  (17,795,479 + 33,433,554 + 2,954,095 + ~55).
- `cleanup/source-files.md` row 196 lists `packages/types/` as a whole directory (55 B) and its
  line 363 defers `apps/web/coverage/` here. That 55 B is my row 6 + row 7 exactly.
- Both manifests independently reach **KEEP** on `apps/web/.tour-harness/**` (`source-files.md`
  line 209 goes further than I do: `paper/README.md:25` and `paper/main.tex:1100` name the harness
  as how the `tour-*.png` figures are regenerated — a figure instruction, so KEEP for that reason
  too). That is corroboration, not duplication: no bytes counted twice.

`cleanup/binaries-and-media.md` §0 covers `apps/web/public/paper/sitesurveyor-preprint.pdf` — the
committed, stale preprint. That file is in the *kept* list here; I defer to that manifest for what to
do about it (refresh it, do not delete it — see §6).

---

## 2. How these numbers were measured (and why `du` is wrong here)

### 2.1 Nothing in this area is tracked

```bash
git ls-files | grep -cE '(^|/)(node_modules|dist|target|\.turbo|\.vite|coverage|playwright-report|\.temp|\.branches|\.preview)/'
# 0
```

Zero. Every generated directory below is created by a tool on this machine, so **deleting any of
them cannot alter the repository, a commit, or a clone**. What it can alter is how long your next
build takes — which is the entire risk column in this document.

Ignore status per path, from `git check-ignore -q`:

| path | ignore rule |
| --- | --- |
| `node_modules/`, `apps/web/node_modules/`, `packages/types/node_modules/`, `ai-gateway/sitesurveyor-mcp/node_modules/` | `.gitignore:14 node_modules/` |
| `.turbo/` and the five per-package `.turbo/` | `.gitignore:17 .turbo/` |
| `dist/` (`apps/web/dist`, `ai-gateway/sitesurveyor-mcp/dist`) | `.gitignore:18 dist/` |
| `apps/engine-rs/target/`, `apps/desktop/src-tauri/target/` | `.gitignore:25 target/`, `.gitignore:26 **/target/` |
| `apps/desktop/src-tauri/gen/schemas/` | `.gitignore:27 gen/schemas/` |
| `apps/web/coverage/` | `.gitignore:46 apps/web/coverage/` (and `:45 coverage/`) |
| `supabase/.temp/`, `supabase/.branches/` | `.gitignore:37`, `.gitignore:38` |
| `paper/main.pdf` | `paper/.gitignore:12 main.pdf` |
| `paper/.fragments/` | `paper/.gitignore:18` |

`.dockerignore` independently names the same set as build output — `**/node_modules`, `**/target`,
`**/dist`, `apps/web/.vite`, `apps/web/coverage`, `supabase/.temp` — which is a second, committed
statement that these paths are generated.

### 2.2 The measurement trap in this repository

`du -sh node_modules` **did not finish in 280 s** in this checkout, and when it does finish it is
wrong by 32 GB. `node_modules/@sitesurveyor/` holds six npm-workspace **symlinks**:

```bash
ls -la node_modules/@sitesurveyor/
# ai-eval -> …/scripts/ai-eval      desktop -> …/apps/desktop
# ai-gateway -> …/ai-gateway        mcp -> …/ai-gateway/sitesurveyor-mcp
# tsconfig -> …/packages/tsconfig   web -> …/apps/web
```

Any walker that follows them re-enters `apps/desktop/src-tauri/target` (**31.98 GB**) and
`apps/web/{dist,coverage,node_modules}`:

| Measurement | Value |
| --- | --- |
| `robocopy node_modules … /L /S /BYTES` (follows links) | 32,994,732,434 B, 107,906 files |
| `robocopy node_modules/@sitesurveyor …` (the six links) | **32,192,865,228 B, 29,673 files** |
| **Real `node_modules` content (difference)** | **801,867,206 B, 78,233 files** |

So **97.6% of what `du` reports for `node_modules` is not in `node_modules`.**
`find node_modules -type f | wc -l` → 78,233 agrees, because `find` does not follow symlinks.

Second trap: `dir /s` silently drops paths longer than `MAX_PATH`, and Rust `incremental/`
directory names are 60+ characters deep. The same tree measured three ways:

| Command | Reported |
| --- | --- |
| `dir /s` from the repo root | 31,768,361,115 B |
| `dir /s` from inside `apps/desktop/src-tauri` | 31,981,917,571 B |
| `robocopy … /L /S /BYTES` (long-path safe) | **31,981,917,571 B** |

**~214 MB of the target is invisible to a root-level `dir /s`.** Every figure in this manifest comes
from the robocopy form, cross-checked with `dir /s` from the shallowest working directory:

```bash
robocopy <dir> C:\nul-dest-x /L /S /BYTES /NFL /NDL /NP /NC   # /L = list only, nothing is copied
```

Times below are labelled **(estimate)**. I did not run `npm ci`, `cargo build` or `tauri build`,
because running them would write to the tree I was auditing.

---

## 3. Safe now — pure cache (11 rows, 52,357,274 B)

The test for "pure cache": deleting it costs *one task re-run*, and the tool recreates it on the
next invocation without a network fetch or a compile.

| # | Path | Git | Files | Bytes | Why it is cache | Regenerate with | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `.turbo/` | ignored | 25 | 17,795,479 | Turbo's local replay cache: `.turbo/cache/` holds 8 entries (`<hash>-manifest.json`, `-meta.json`, `-tar.zst`), `.turbo/preferences` the daemon config. Biggest pure cache in the repo. | any `turbo run …`, i.e. `npm run build` / `lint` / `test` | None. Next run executes the tasks instead of replaying them — that is what a cache miss costs. |
| 2 | `apps/web/.turbo/` | ignored | 2 | 8,762 | Per-package `turbo-build.log` + `turbo-typecheck.log` from the last run. | `npm run build:web` or `npm run typecheck` | None. Logs of a run that already happened. |
| 3 | `apps/desktop/.turbo/` | ignored | 1 | 20,846 | Same, `turbo-build.log`. | `npm run build:desktop` | None. |
| 4 | `ai-gateway/.turbo/` | ignored | 1 | 102 | Same, empty build log. | `npm run build` | None. |
| 5 | `ai-gateway/sitesurveyor-mcp/.turbo/` | ignored | 2 | 127 | Same, build + typecheck logs. | `npm run build` | None. |
| 6 | `packages/types/.turbo/` | ignored | 1 | 55 | Same — for a workspace that no longer has a `package.json`. | `npm run typecheck` (turbo walks `packages/*`) | None. |
| 7 | `packages/types/node_modules/` | ignored | **0** | 0 (~4 KB of dirs) | Orphan: contains only an empty `.bin/`. `packages/types/` has no `package.json` and no tracked file at all (`git ls-files packages` → `packages/tsconfig/*` only). | nothing regenerates it — see `repository-hygiene.md` row 13 for the root cause (`packages/*` still in the workspace glob) | None. Deleting the whole `packages/types/` is the real fix. |
| 8 | `ai-gateway/sitesurveyor-mcp/node_modules/` | ignored | **0** | 0 | One empty `.vite/` dir. All MCP dependencies are hoisted to the root tree. | `cd ai-gateway/sitesurveyor-mcp && npx vitest` | None. |
| 9 | `apps/web/coverage/` | ignored | 1,079 | 33,433,554 | Vitest/V8 report from 2026-12-14 00:45. **Provably stale**: of the 457 `SF:` sources in `lcov.info`, **37 no longer exist on disk** (e.g. `src/components/surveys/MineralsPanel.tsx`, `src/components/surveys/CandidateTable.tsx`). The HTML in `lcov-report/` embeds a copy of that removed code. | `npm run test:coverage` | None. It is a picture of a tree that no longer exists. |
| 10 | `apps/desktop/src-tauri/gen/schemas/` | ignored | 4 | 1,098,345 | Tauri writes `acl-manifests.json`, `capabilities.json`, `desktop-schema.json`, `windows-schema.json` from `capabilities/` on every build. 1.1 MB for 4 files — mostly the two JSON schemas. | any `tauri build` / `tauri dev` (`npm run build:desktop` / `dev:desktop`) | None. |
| 11 | `supabase/.branches/` | ignored | 1 | 4 | `_current_branch` = 4 bytes, written by the CLI. | `npx supabase start` | None. |

**Subtotal: 52,357,274 B.** This is the whole honest "cache cleanup" win in this repository: 52 MB.

---

## 4. Safe now — build output, cheap to rebuild (2 rows, 22,012,614 B)

| # | Path | Git | Files | Bytes | Why it is generated | Regenerate with | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 12 | `ai-gateway/sitesurveyor-mcp/dist/` | ignored | 20 | 59,338 | `tsc -p tsconfig.json` output (`cad.js`, `memory.js`, `index.js`, …). `package.json` says `"main": "dist/index.js"`, `"start": "node dist/index.js"`. | `npm --prefix ai-gateway/sitesurveyor-mcp run build` (≈2–5 s, tsc only) | **Medium-low, immediate.** Three committed files point at this path: `ai-gateway/ai-gateway-server.ts:79` (`MCP_DIST = …/sitesurveyor-mcp/dist/index.js`), `ai-gateway/openclaw.config.json:27` (`args: ["./sitesurveyor-mcp/dist/index.js"]`) and `ai-gateway/README.md:28` ("needs … a built MCP server"). Delete it and the local AI gateway/openclaw cannot start the tool server until you rebuild. No workflow is affected — `ci.yml`'s `ai-eval` job only runs `npm run ai:*`-check scripts, which do not touch `dist`. |
| 13 | `apps/web/dist/` | ignored | 182 | 21,953,276 | `vite build` + `vite-plugin-pwa` (`sw.js`, `workbox-*.js`) + `node scripts/generate-seo.mjs` (`sitemap.xml`, `robots.txt`, `og/site.jpg`). | `npm run build:web` (≈30–60 s config-dependent: `tsc -b && vite build && node scripts/generate-seo.mjs`) | **Medium, immediate.** It is `frontendDist` for the desktop shell (`apps/desktop/src-tauri/tauri.conf.json:10`) and the directory `ai-gateway-server.ts` serves and `render.yaml` publishes. **It is also fresh** — built 2026-12-16 13:22, eleven minutes *after* the newest source edit (`apps/web/src/features/workbench/TimeSeriesPanel.tsx`, 13:11) — so today you would be deleting a working bundle. It is re-created for free by `tauri build`'s `beforeBuildCommand` and by Render/CI, so this is a cost of one build, not a risk. Lowest value per byte in this manifest: 22 MB. |

**Subtotal: 22,012,614 B.**

---

## 5. Safe now — build output, expensive to rebuild (4 rows, 40,684,316,114 B)

Regenerable in principle, but this is 99.8% of the reclaimable bytes and it is the group where
deleting costs you real time on this checkout today.

| # | Path | Git | Files | Bytes | What it is | Regenerate with | Cost if deleted |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 14 | `node_modules/` (real content) | ignored | 78,233 | 801,867,206 | Root npm workspace install: 820 top-level entries, hoisted dependencies for `apps/web`, `apps/desktop`, `packages/*`, `ai-gateway`, `ai-gateway/sitesurveyor-mcp`, `scripts/ai-eval`. Includes `node_modules/.vite` (dep-optimizer cache) and `node_modules/@sitesurveyor/*` symlinks. | `npm ci` (root; `package-lock.json` tracked, 835,047 B, `packageManager: npm@11.16.0`) | **Network + a few minutes (estimate).** 820 packages, 78,233 files to fetch and unpack. Needs the registry reachable; `npm ci` refuses if the lockfile and `package.json` disagree. Nothing committed depends on it — CI reinstalls on every job (`ci.yml:30` etc.). |
| 15 | `apps/web/node_modules/` | ignored | 741 | 127,964,016 | A **second, partial install** inside the workspace: only scoped platform leftovers (`@esbuild`, `@napi-rs`, `typescript`, `@babel`, `@eslint`, `@img`…) — no `react`, no `vite`, so it is hoist residue, not a usable tree on its own. It exists because `apps/web/package-lock.json` is tracked separately and `render.yaml:16` installs with `cd apps/web && npm install && npm run build`. | `npm ci` at root, and/or `cd apps/web && npm ci` (the Render path) | **Network, minutes (estimate).** Only matters if you deploy the web app the way `render.yaml` does; a root `npm ci` alone does not recreate this exact residue. |
| 16 | `apps/engine-rs/target/` | ignored | 12,719 | 7,772,567,321 | `cargo build`/`cargo test` debug tree for the engine crate. Split: `debug/` ≈ 7.76 GB — of which **`debug/incremental/` is 4,579,096,900 B (59%)** — plus `debug/deps` and `target/doc/` (10,522,336 B, from `cargo doc`). No `release/` build exists. | `cd apps/engine-rs && cargo build` (and `cargo doc`) | **Several minutes cold (estimate); 10+ minutes is the right order of magnitude for a cold dependency compile.** Every dependency recompiles. `ci.yml:178-192` runs `cargo clippy`, `cargo test` and a Docker build of it, so CI never relies on a local target. |
| 17 | `apps/desktop/src-tauri/target/` | ignored | 26,790 | 31,981,917,571 | The Tauri shell's cargo tree — the largest object in the repository. Split: **`debug/` = 29,778,893,087 B**, of which **`debug/incremental/` = 15,313,358,004 B (51% of the whole debug tree)**; `release/` = 2,203,022,913 B, containing the bundled installers. | `npm run build:desktop` (`tauri build`); `npm run dev:desktop` (`tauri dev`) recreates `debug/` | **The longest rebuild in this repo — 10–30 min from cold (estimate), plus a `vite build` first.** Two extra costs specific to this tree: (a) `release/bundle/` currently holds **`SiteSurveyor_2.2.2_x64_en-US.msi` and `SiteSurveyor_2.2.2_x64-setup.exe`** — the only installers on this machine — and they are already **stale**, because `apps/desktop/package.json` is at `2.3.0`; copy them out first if you want them; (b) `apps/desktop/msix/build-msix.ps1:7,10` defaults to `src-tauri/target/release/sitesurveyor-desktop.exe` and `…/bundle/msix/SiteSurveyor.msix`, so the MSIX packaging step cannot run until the shell is rebuilt. |

**Subtotal: 40,684,316,114 B.**

---

## 6. Needs a decision (3 rows, 3,033,161 B)

Not dead — each is either irreplaceable-with-effort or cheap enough that deleting it is theatre.

| # | Path | Git | Files | Bytes | Why it is not simply deletable | Regenerated by | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 18 | `supabase/.temp/` | ignored | 3 | 162 | Mixed bag. `cli-latest` (6 B) and the empty `start-secrets/` are cache. But `project-ref` (`synjfveewyoyuwytaasr`) and `linked-project.json` (`{"ref":…,"name":"sitesurveyor","organization_id":…}`) are the **CLI link state** — they are what lets `npm run db:push` and `npm run functions:deploy` target the right project without asking again. | `supabase start` recreates `cli-latest`/`start-secrets`; the link files only come back from `npx supabase link`, which needs the database password. `AUTHENTICATION.md:200` documents `supabase db push` + `functions deploy` as the normal deploy path, i.e. it assumes you are linked. | **KEEP.** Reclaiming 162 bytes while risking a re-link step on the next deploy is a bad trade. Delete only `cli-latest` if you must. |
| 19 | `paper/main.pdf` | ignored (`paper/.gitignore:12`) | 1 | 2,954,095 | LaTeX build output, and `paper/Makefile` `clean` deletes it — but it is currently the **only up-to-date render**: 16 pages, `CreationDate 2026-12-16 17:00`, built from the current `main.tex`. The copy the site and Zenodo use (`apps/web/public/paper/sitesurveyor-preprint.pdf`) is a different, stale artifact: 25 pages, 2026-11-27. | `make -C paper` (tectonic, else `latexmk -pdf`) | **KEEP for now.** It is the source you will copy over the stale preprint (`paper/README.md:56`). Deleting it now removes your only current render for a 2.9 MB saving. |
| 20 | `paper/.fragments/` | ignored (`paper/.gitignore:18`) | 7 | 78,904 | Working notes from the review pass: `audit.md` (17,197 B, re-derived "against the working tree on 2026-12-16"), `refs.md`, `refs.tex`, `repro.tex`, `tables.md`, `tables.tex`, `venue.md`. **Not compiled by anything** — `paper/main.tex` contains no `\input`/`\include` (`grep -nE '\\(input|include)\{' paper/main.tex` → no match), and the Makefile builds `TARGET := main` only. | nothing — hand-written drafts; a gitignored directory is not in history either | **KEEP** unless you have decided the review pass is closed. 79 KB is not worth losing today's audit notes, which exist nowhere else (they are not committed, so they are *not* recoverable). |

**Subtotal: 3,033,161 B.**

---

## 7. Kept because referenced (3 rows)

| # | Path | Git | Bytes | Referenced by | Why it must stay |
| --- | --- | --- | --- | --- | --- |
| K1 | `apps/web/public/paper/sitesurveyor-preprint.pdf` | **tracked** | 5,558,092 | `.github/workflows/zenodo.yml:121-122` — `test -f apps/web/public/paper/sitesurveyor-preprint.pdf` then `curl --upload-file …`; `paper/README.md:56-57` — "The copy the site serves is … after every rebuild, copy it over" | **A committed generated artefact, and the release workflow hard-fails without it.** It is also served as a static asset. Do not delete. It is stale (25 pages / 2026-11-27 vs 16 pages / 2026-12-16) — refreshing it is the fix, and `cleanup/binaries-and-media.md` §0 owns that call. This is the one thing in this area that nothing can regenerate: `paper/main.pdf` is a different build. |
| K2 | `apps/web/.tour-harness/` | **tracked** (19 of 19 files) | 1,124,463 | `apps/web/.tour-harness/README.md`; the capture scripts themselves (`capture.mjs`, `capture-nav-check.mjs`, `probe.mjs`) and `public/` fixtures run against `http://localhost:4175`; **and a figure instruction** — `paper/README.md:25` ("Regenerate the tour shots with that harness; never edit the PNGs by hand") and `paper/main.tex:1100` | Despite the leading dot and the `.gitignore` block next to it, this is **not a cache directory** — it is a committed harness (`main.tsx`, `fakeClient.ts`, `fixtures.ts`, `vite.config.ts`, three screenshots in `public/fixtures/media/`). Only three patterns inside it are ignored (`.gitignore:49-51`): `chrome-profile/`, `nav-check-profile/`, `nav-check-*.png` — **and none of the three exists on disk** (`ls -d` → missing). Nothing to delete here today. |
| K3 | `apps/desktop/msix/` | **tracked** | 11,975 | `build-msix.ps1:7,10` reads/writes into `src-tauri/target/release/…`; `apps/desktop/msix/README.md:57` documents the output path | Packaging *source* (`AppxManifest.xml`, `build-msix.ps1`, `identity.example.json`), not output. Listed here only so nobody mistakes "msix" for a build directory and takes row 17's cleanup one level too far — the packaged artefact lands inside `target/`, the definition files do not. |

Also worth knowing (not counted, both tracked *sources* that generated output depends on):
`apps/web/public/og/site.jpg` is read by `apps/web/scripts/generate-seo.mjs:168` as the static share
card, and `apps/desktop/src-tauri/capabilities/` is the input Tauri compiles into `gen/schemas/`.

---

## 8. Ranked: where the bytes are, and what each one costs you

Benefit ÷ pain, for *this* checkout. Nothing here is a correctness fix — it is all disk.

| Rank | Delete | Reclaim | Cost you pay | Verdict |
| --- | --- | --- | --- | --- |
| 1 | `apps/desktop/src-tauri/target/debug/incremental/` | **15,313,358,004** | Next `cargo build`/`tauri dev` re-does codegen for the changed crates; `debug/deps` and `debug/build` stay, and cargo recreates `incremental/` itself | **Best single lever in the repo: 15.3 GB, 38% of everything offered here, from one directory that is pure cache.** |
| 2 | rest of `apps/desktop/src-tauri/target/debug/` (14,465,535,083 B) + `target/release/` (2,203,022,913 B) | 16,668,557,996 | A full shell rebuild (10–30 min, estimate); loses the stale-but-only 2.2.2 installers in `release/bundle/` | Only if you are done with the desktop for a while, or are about to cut a release anyway. |
| 3 | `apps/engine-rs/target/debug/incremental/` | 4,579,096,900 | Same as 1, for the engine crate | Good second lever: 4.58 GB, 59% of the engine target, no dependency recompilation. |
| 4 | rest of `apps/engine-rs/target/` (≈3.19 GB) including `doc/` | 3,193,470,421 | Cold `cargo build` (several minutes; 10+ for release — estimate) | Fine if you are not running `cargo test`/`clippy` locally this week. |
| 5 | `node_modules/` + `apps/web/node_modules/` | 929,831,222 | `npm ci` over 820 packages on the network (minutes, estimate) | The cheapest of the "big" ones to restore if your connection is good; the most annoying if it is not. |
| 6 | `apps/web/coverage/` (33,433,554 B) + all six `.turbo/` (17,825,371 B) + `gen/schemas/` (1,098,345 B) + `supabase/.branches/` (4 B) | 52,357,274 | One test run and one build | **Free. Do these first, they are the only zero-regret deletions.** (The six `.turbo/` dirs sum to 17,825,371 B and coverage is 33,433,554 B, so this row is 51.26 MB of cache plus 1.05 MB of Tauri ACL schemas — the whole cache bucket.) |
| 7 | `apps/web/dist/` (22.0 MB) + `…-mcp/dist/` (59 KB) | 22,012,614 | 30–60 s web build, 2–5 s tsc; until then the local gateway and `tauri build` have no bundle | Do not bother today — `dist/` was rebuilt 13:22 today, after the last source edit. |

The honest summary: **the caches are 52 MB; the build trees are 40.6 GB.** If the goal is "reclaim
space", the answer is two `incremental/` directories and one `node_modules`, not a cache sweep. If
the goal is "leave the repository tidy", the answer is rows 1–11 and it
buys you 52 MB.

---

## 9. Surprises

1. **`du -sh node_modules` overstates by 32 GB and takes >280 s.** Six npm-workspace symlinks make
   the walker count `apps/desktop/src-tauri/target` (31.98 GB) inside `node_modules`. The real tree
   is 801,867,206 B. Any cleanup script written as `du -sh node_modules` will both misreport and hang
   here. This also means `du -sh .` at the repository root roughly doubles the desktop target.
2. **`dir /s` under-reports this repository by design.** The same target measured from the repo root
   reads 31,768,361,115 B; from inside `src-tauri`, 31,981,917,571 B. Rust's `incremental/` paths
   blow past `MAX_PATH`, and Windows quietly skips them — so `dir` and Git-Bash `du` are both *low*,
   and the error grows with build depth. `robocopy /L /S /BYTES` is the only form I found that is
   both fast (14 s for 26 k files) and complete.
3. **`apps/web/.tour-harness/` is committed source wearing a cache's clothes** — a dot-directory
   next door to a `.gitignore` block that ignores parts of it. 19 of 19 files are tracked, and all
   three ignored sub-patterns (`chrome-profile/`, `nav-check-profile/`, `nav-check-*.png`) are
   *absent*, so the whole "harness output" cleanup is already done.
4. **The only generated files git knows about are the ones that should not be generated** — the
   safe list is 100% untracked (`git ls-files | grep … | wc -l` → 0), while the one committed
   generated artefact, the 5.56 MB preprint PDF, is *required* by the release workflow and is
   already a version behind (`2.2.2` installers, 25-page PDF, both predate the current tree).
5. **The installers in `target/release/bundle/` are version 2.2.2 while `apps/desktop/package.json`
   says 2.3.0.** The heaviest directory in the repository is also the only place a locally built
   distributable exists — so "just delete `target/`" destroys the only installer copy on this
   machine, and it was stale anyway.
6. **Cargo incremental compilation is where half of the Rust bytes are**: 15,313,358,004 B of the
   desktop's 31,981,917,571 B and 4,579,096,900 B of the engine's 7,772,567,321 B. Deleting the two
   `incremental/` directories alone reclaims **19,892,454,904 B (19.89 GB)** — roughly twenty times
   what every npm dependency tree, all six Turbo caches, coverage and both `dist/` folders together
   come to (1,003,102,761 B).
7. **`apps/web/coverage/` documents code that no longer exists** — 37 of its 457 `SF:` entries point
   at deleted files, and the HTML report embeds their source text. It is not merely stale, it is a
   snapshot of surfaces that were removed.
8. **Two empty `node_modules` directories are still maintained by tooling**: `packages/types/node_modules`
   (empty `.bin`) and `ai-gateway/sitesurveyor-mcp/node_modules` (empty `.vite`). Zero bytes of file
   content, but they are why `packages/types/` keeps reappearing in cleanup lists.
9. **`supabase/.temp/` is 162 bytes of state, not cache.** It is the only entry in this manifest where
   the byte saving is meaningless and the restore step needs a credential you may not have to hand.

## 10. What I could not rule out

- **Build times are estimates, not measurements.** I did not run `npm ci`, `cargo build`,
  `clippy` or `tauri build` — doing so would have written to the tree I was auditing. The byte
  figures are measured; the minutes are reasoned from 820 packages / 78,233 files and from a 12.7 k-file
  engine plus a 26.8 k-file Tauri tree. Treat "10–30 min" as an order of magnitude.
- **`find` and `dir` disagree on deep Rust paths** (§2.2), so file *counts* in `target/` are floors
  too. `robocopy`'s 26,790 / 31,981,917,571 B is the figure I trust, and it still cannot see inside
  a path the OS refuses.
- **`node_modules/@sitesurveyor/*` are symlinks on this machine.** If you ever reinstall with a
  different npm setting (`--install-links`, pnpm, Bun), the layout — and the 32 GB trap — changes.
- **I did not check whether a scheduled job, IDE task or external tool recreates any of these paths
  from outside the repository.** Everything above is proved from the repository, its configs, its
  workflows and the filesystem; nothing outside those three is visible from here.
