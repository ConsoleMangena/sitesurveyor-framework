# Deletion manifest — repository hygiene above the application code

**Scope:** root Markdown docs, `scripts/`, root config files, `.github/`, and root-level leftovers.
**Audited:** 2026-12-16, working tree clean, branch `main`, HEAD `7f8da22`.
**Mode:** read only. Nothing was deleted, moved, renamed or edited. This file is the only write.

Every row states whether the path is **tracked** or **ignored**, its size, why it is dead, and the
exact command that proves nothing references it. "No reference found" below always means *I ran the
grep shown and it returned nothing* — never "I assume nothing references it".

## Counts

| Bucket | Rows | Bytes |
| --- | --- | --- |
| **Safe now — DELETE** (tracked) | 12 | **2,380,615** |
| **Safe now — DELETE** (ignored/local, no git effect) | 4 | 53.9 MB |
| **Needs a decision** (5 REWRITE, 1 DELETE-or-REWRITE) | 6 | 60,959 |
| **Kept because referenced** | 45 | — |

Total bytes of the tracked safe list: **2,380,615 bytes (2.27 MiB)**.

The four local rows are caches and build output that git already ignores, so they change nothing in
the repository — they only reclaim disk. They are listed separately so you can decide whether a
local clean is worth it, and so their size is not confused with the git-visible win.

---

## Safe now — DELETE (tracked)

All twelve are tracked in git, so they are recoverable from history (`7f8da22`), which is why the
risk column says "low" rather than "none".

The proof is the same for each: `paper/main.tex` is the only LaTeX source, `paper/Makefile` builds
`main.tex` alone (`TARGET := main`), and `main.tex` contains no `\input`/`\include` (only
`\usepackage[utf8]{inputenc}` matches that pattern). So the set of figures the build can possibly
pull in is the set of `assets/…` strings inside `main.tex`, and that set is exactly three:

```bash
cd paper && grep -oE "assets/[A-Za-z0-9_.-]+" main.tex | sort -u
# assets/logo.png
# assets/tour-anchors.png
# assets/tour-assistant.png
```

Each candidate was then grepped repo-wide, excluding `node_modules/.git/.turbo/target/dist/coverage`:

```bash
for img in eo-mineral-evidence … tour-signin; do
  grep -rl --exclude-dir={node_modules,.git,.turbo,target,dist,coverage} "$img" .
done   # → no output for all twelve
```

`paper/README.md:20` independently agrees: *"the only external assets are the logo on the front page
and the two walkthrough screenshots (`tour-anchors.png`, `tour-assistant.png`)"*. No workflow touches
`paper/assets` either (`grep -rn "paper/assets\|paper/related" .github/` → nothing).

| # | Path | Git | Bytes | Why it is dead | Proof nothing references it | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `paper/assets/eo-mineral-evidence.png` | tracked | 606,491 | Figure for the EO section that commit `c362fa1` ("narrow to one claim") and `f200bec` ("the engine the paper described is not the one that ships") cut from the manuscript. Never re-referenced. | `grep -rl eo-mineral-evidence .` (minus the PNG) → nothing; not in `main.tex`'s `assets/` set | Low — in git history at `7f8da22`; only a figure a future EO appendix would have to redraw |
| 2 | `paper/assets/eo-mineral-prospectivity.png` | tracked | 421,854 | Same cut; `git log -S"eo-mineral-prospectivity" -- paper/main.tex` shows it entered in `d6d26be` and left in `c362fa1`. | same repo-wide grep → nothing | Low — recoverable from `d6d26be` |
| 3 | `paper/assets/eo-workbench-analysis.png` | tracked | 121,889 | Sandbox/workbench screenshot from the pre-reframing draft. | repo-wide grep → nothing | Low |
| 4 | `paper/assets/eo-workbench-data.png` | tracked | 110,543 | `git log -S"eo-workbench-data" -- paper/main.tex` returns **0 commits** — it was never referenced by the manuscript at all, only committed alongside the others. | repo-wide grep → nothing | Low |
| 5 | `paper/assets/eo-workbench-publish.png` | tracked | 113,231 | As above; dropped from the manuscript. | repo-wide grep → nothing | Low |
| 6 | `paper/assets/eo-workbench-targets.png` | tracked | 105,862 | As above; dropped from the manuscript. | repo-wide grep → nothing | Low |
| 7 | `paper/assets/tour-credits.png` | tracked | 64,035 | Screenshot from the guided walkthrough section that the reframing removed. | repo-wide grep → nothing | Low |
| 8 | `paper/assets/tour-dashboard.png` | tracked | 91,326 | Same; `git log -S` confirms it left `main.tex` in `c362fa1`. | repo-wide grep → nothing | Low |
| 9 | `paper/assets/tour-files.png` | tracked | 60,136 | Same; left in `c362fa1`. | repo-wide grep → nothing | Low |
| 10 | `paper/assets/tour-market-detail.png` | tracked | 381,203 | **Screenshot of a marketplace listing detail — the marketplace was removed by migration `20261231120000_remove_marketplace.sql`.** Dead twice over: dropped from the paper *and* depicting a surface that no longer exists. | repo-wide grep → nothing | Low, and keeping it is actively misleading |
| 11 | `paper/assets/tour-marketplace.png` | tracked | 92,155 | Marketplace storefront screenshot, same double death. `git log -S"tour-marketplace" -- paper/main.tex` → added `d6d26be`, removed `c362fa1`. | repo-wide grep → nothing | Low |
| 12 | `paper/assets/tour-signin.png` | tracked | 211,890 | Auth screenshot dropped in the reframing. | repo-wide grep → nothing | Low |

**Subtotal: 2,380,615 bytes.**

Once these are gone, `paper/assets/` holds exactly the three files `main.tex` names — `logo.png`,
`tour-anchors.png`, `tour-assistant.png` — which is the state `paper/README.md` already claims.

### Also safe — ignored/local, no git effect

| # | Path | Git | Size | Why it is dead | Proof | Risk |
| --- | --- | --- | --- | --- | --- | --- |
| 13 | `packages/types/` | **ignored** (contents only) | 9.0 KB | Orphan workspace shell: the directory contains **only** `.turbo/` and `node_modules/` — no `package.json`, no `src/`, not one tracked file. Left behind when the `@sitesurveyor/types` package was deleted; root `package.json` still globs `packages/*`, so turbo keeps re-creating the cache dir. | `ls packages/types` → `.turbo`, `node_modules` only. `grep -rn "sitesurveyor/types" …` across `*.json/*.ts/*.tsx/*.md/*.yml/*.toml/*.rs` → **no match**; `grep -c "sitesurveyor/types" package-lock.json` → **0**; `git ls-files packages` → `packages/tsconfig/*` only | None — nothing is tracked, nothing imports it. Deleting the empty dir is cosmetic; delete `packages/*` from the workspace glob if you want it to stop reappearing |
| 14 | `.turbo/` | ignored | 18 MB | Root Turbo build cache. Regenerated by the next `npm run build`. | `git check-ignore -v .turbo` → `.gitignore:17:.turbo/`; `git status --ignored` lists it as `!!` | None |
| 15 | `apps/web/coverage/` | ignored | 35 MB | Stale lcov/V8 report from an old `npm run test:coverage`, including a rendered copy of `features/phantom/lib/config.ts` that no longer matches the source. | `git check-ignore -v apps/web/coverage` → `.gitignore:39:coverage/`; listed `!!` by `git status --ignored` | None — regenerated by `npm run test:coverage` |
| 16 | `paper/main.pdf` | ignored | 2.9 MB | Build output. `paper/.gitignore` states the PDF is *"generated, never committed"*. | `git check-ignore -v paper/main.pdf` → `paper/.gitignore:10:main.pdf` | None — `make -C paper` rebuilds it. **Keep** if you want the newest render on hand for the Zenodo upload; nothing else consumes this path (`zenodo.yml` uploads `apps/web/public/paper/sitesurveyor-preprint.pdf`, a different file) |

---

## Needs a decision

These are documentation defects, not dead files. Five need a **REWRITE**; one is a genuine
**DELETE-or-REWRITE**. None may simply be deleted without a doc edit, and each is referenced.

| # | Path | Git | Bytes | Verdict | What is wrong | Evidence | Reference status | Risk |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 17 | `README.md` | tracked | 12,928 | **REWRITE** | Names `apps/mobile` twice as an existing placeholder. It was deleted in `9a78bbe` ("chore: remove dead files…", 2026-12-14). Line 117: *"`apps/mobile` is still a placeholder"*; line 139 in the "Repository layout" block: *"apps/mobile/ Placeholder for the Tauri (Rust) mobile shell"*. | `ls -d apps/mobile` → *No such file or directory*; `ls apps` → `desktop engine-rs web` only; `git log -1 -- apps/mobile` → `9a78bbe` | Heavily referenced: `CONTRIBUTING.md`, `DEPLOYMENT.md`, `DESIGN.md`, `apps/web/README.md`, `apps/desktop/README.md`, `ai-gateway/ai-gateway-server.ts`, `apps/desktop/src-tauri/src/engine.rs` | Deleting is out of the question. Leaving it means the front door documents a directory that is not there. Two-line fix. |
| 18 | `PRODUCT.md` | tracked | 7,652 | **REWRITE** | Line 11: *"`apps/mobile` is a placeholder for the mobile shell"* — same removed directory. | as above | Referenced by `README.md`, `apps/web/README.md`, `DOCS_AUDIT.md` | Same as #17; one-line fix |
| 19 | `CITATION.cff` | tracked | 1,611 | **REWRITE** | The abstract still claims the software **ships the marketplace**: *"Ships a service marketplace and earth-observation views alongside"*. The marketplace was dropped 2026-12-12 (`de70e9b`); this file was last edited 2026-12-16 (`7f8da22`) and the claim survived that edit. | `git log -1 --date=short -- supabase/migrations/20261231120000_remove_marketplace.sql` → `de70e9b 2026-12-12`; `git log -1 -- CITATION.cff` → `7f8da22 2026-12-16`; migration drops all 13 `market_*`/`marketplace_*` tables and 12 functions | Referenced by `README.md`, `paper/README.md`, `paper/zenodo-metadata.md` | This is the machine-readable citation record GitHub and Zenodo serve. It currently cites a capability the code no longer has — the highest-consequence doc defect in this area. |
| 20 | `paper/zenodo-metadata.md` | tracked | 14,053 | **REWRITE** | The **software record** description block (the HTML that gets pasted into Zenodo) still ends: *"A service marketplace and Earth-observation views ship in the same build…"*. The **paper record** block above it was correctly reframed and has no marketplace claim — only the software block is stale. | `sed -n '40,65p' paper/zenodo-metadata.md`; marketplace removal `de70e9b` | Referenced by `paper/README.md` (§Publishing) and `paper/.fragments/*` | Every tag-triggered `zenodo.yml` deposit inherits this text, so the error propagates to a published DOI record |
| 21 | `DOCS_AUDIT.md` | tracked | 12,961 | **REWRITE** (archive banner), not delete | A completed one-off audit dated 2026-11-08, written in the present tense. It reasons about `apps/live` and `apps/mobile` (both gone, `9a78bbe`), about *"marketplace search, the concierge, cart, checkout and reviews"* in `USER_GUIDE.md` §4 (removed with the marketplace), and about a Python/`.gitkeep` era of the tree. The findings are either closed or fixed; it reads as current guidance it no longer is. | `grep -n "apps/live\|apps/mobile" DOCS_AUDIT.md` → lines 57, 140–164; `ls -d apps/live apps/mobile` → both absent | **Referenced twice from an immutable migration**: `supabase/migrations/20260823000000_base_schema.sql:23 and :27` ("see DOCS_AUDIT.md"). Migrations cannot be edited after the fact | Deleting it leaves dangling pointers in a file that must never be changed, and destroys the only record of why the base schema was reduced the way it was. Add a "historical / superseded" banner and keep it. |
| 22 | `paper/zenodo-description.html` | tracked | 1,754 | **DELETE** *or* **REWRITE** — your call | A pre-reframing copy of the abstract: it still promises *"a separate Python worker screens open earth-observation imagery"* (the Python engine is gone) and pins counts to *"911 TypeScript tests … at commit 753d6f2"*. A later commit already regenerated the abstract into `paper/zenodo-metadata.md`, so this file is a superseded duplicate. | `cat paper/zenodo-description.html`; the canonical replacement is the `## Description (abstract) — paper record` block in `paper/zenodo-metadata.md` | **Referenced by `paper/zenodo-metadata.md:49`**, which calls it out: *"still holds the **pre-reframing** abstract … It is out of date and must be regenerated … do not cite it as the canonical copy."* Not used by `zenodo.yml`. | Deletion needs that one sentence in `zenodo-metadata.md` deleted too, or the note dangles. Deleting also removes the last copy of the v1 text; it is in git history if you ever want it. **This is the cleanest deletion in the "decision" bucket** — say the word and it becomes safe. |

---

## Kept because referenced

Listed so you can see what was checked and cleared, not just what was nominated. Nothing here
should be touched on the strength of a grep miss.

### `scripts/` — all 8 files, zero candidates

`scripts/` contains exactly one workspace, `scripts/ai-eval`. Every file is reachable, and the
workspace is a member of the root `workspaces` array, so turbo and `npm ci` both depend on it:

- `package.json:12` lists `"scripts/ai-eval"` in `workspaces`.
- Root `package.json` scripts `ai:eval`, `ai:skills-check`, `ai:memory-check`, `ai:models-check`,
  `ai:rounds-check` invoke `run.ts`, `skills-check.ts`, `memory-check.ts`, `models-check.ts`,
  `rounds-check.ts`.
- `.github/workflows/ci.yml` job `ai-eval` ("AI deterministic checks") runs the last four by name.
- `cases.ts` is imported by `run.ts:19`; `fixtures.ts` is imported by `run.ts:18`,
  `rounds-check.ts:14`, `skills-check.ts:13`, and `cases.ts:10`.

**There are no uncalled scripts in `scripts/`.** Not one candidate. (`run.ts` is deliberately
excluded from CI because it calls the real model — that is a documented decision in `ci.yml`, not
dead code.)

| Kept item | Why |
| --- | --- |
| `scripts/ai-eval/{run,skills-check,memory-check,models-check,rounds-check}.ts` | Root `package.json` scripts + `ci.yml` `ai-eval` job |
| `scripts/ai-eval/{cases,fixtures}.ts` | Imported by the above (line refs given) |
| `scripts/ai-eval/package.json` | Workspace manifest, `@sitesurveyor/ai-eval` |

### Config — nothing dead, one implicit reference worth knowing about

| Kept item | Why |
| --- | --- |
| `.gitleaks.toml` | **Used, but invisible to grep.** `secret-scan.yml` runs `gitleaks/gitleaks-action@v2` without a `config`/`GITLEAKS_CONFIG` argument, so gitleaks auto-discovers `.gitleaks.toml` at the repo root. **If you ever delete it because "no workflow names it", the two allowlists vanish and the scan starts failing on the Supabase publishable key and the local-dev mock AES key.** This is the single most dangerous grep-miss in the repo. Note the second allowlist's description still says *"from the removed secure-field function"* — the file is correct but its wording lags. |
| `render.yaml` | Deploy target for the live site. No workflow names it, but `DNS.md` does explicitly (*"Render static site (`render.yaml`)"*), and its `VITE_SOLANA_*` vars are live: `apps/web/src/features/phantom/lib/config.ts` reads all four and `@solana/web3.js` + three wallet adapters are real deps in `apps/web/package.json`. **Survived the marketplace removal on purpose.** |
| `turbo.json` | Every `turbo run …` in root `package.json` scripts |
| `deno.json`, `deno.lock` | `ci.yml` `functions` job runs `deno test …`; `deno.json` sets `nodeModulesDir: none` for exactly that |
| `.dockerignore` | `ci.yml` engine job: `docker build -f apps/engine-rs/Dockerfile` |
| `package.json`, `package-lock.json` | Build entry point; `ci.yml` caches on the lockfile |
| `.gitignore` | See "no gap found" below |
| `paper/Makefile`, `paper/README.md`, `paper/main.tex` | The build and its documentation |
| `paper/related/` (10 files, 9.3 MB) | Documented at `paper/README.md:26` as *"Open-access related-work reading pile … not part of the deposit"*. Tracked (10 files). Deliberate — KEEP. |
| `paper/.fragments/` (7 files, 100 KB) | Ignored, and **documented at `paper/README.md:27`** as hand-applied replacement blocks. Not read by the build (`main.tex` has no `\input`), but explicitly kept as working material. KEEP. |
| `apps/web/public/paper/sitesurveyor-preprint.pdf` | `zenodo.yml` hard-asserts it (`test -f …`) before uploading. **Cannot be deleted.** Flagged below because it is stale. |
| `.github/workflows/` (6) | All six have live triggers on existing branches/paths; no dangling trigger found. See below. |
| `.github/ISSUE_TEMPLATE/` (2) | GitHub convention; generic boilerplate, nothing stale |
| Root docs: `AUTHENTICATION.md`, `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `DEPLOYMENT.md`, `DESIGN.md`, `DNS.md`, `PRICING.md`, `SECURITY.md`, `USER_GUIDE.md`, `LICENSE` | All verified current. See the check below. |

**How the "current" verdict was reached.** Rather than eyeball them, every backticked path in every
root `.md` was extracted and tested for existence under each plausible prefix (`""`,
`apps/web/src/`, `apps/web/`, `supabase/`, `supabase/functions/`, `apps/engine-rs/`,
`apps/desktop/src-tauri/`, `packages/`). Everything resolved except `apps/mobile`/`apps/live`
(items 17–18, 21), two ESLint rule names, and the engine's runtime workspace dirs
(`data/raw`, `data/external`, `./state`), which `apps/engine-rs/src/analysis.rs:124,864` creates on
demand — those are correct. Notable specifically-cleared claims:

- `AUTHENTICATION.md` cites `lib/auth/ethereum-wallet.ts`, `lib/auth/siwe.ts`,
  `lib/auth/web3-auth.ts`; all three exist under `apps/web/src/lib/auth/`, and the
  `web3-auth` Edge Function ships. Ethereum/SIWE sign-in **survived** the marketplace removal.
- `PRICING.md` is current and is **cited by four migrations** (`20261103190000`, `20261107120000`,
  `20261114000000`, `20260823000000`) — deleting it would dangle immutable comments.
- `DNS.md` matches `render.yaml` and the live `/workbench` route (`apps/web/src/App.tsx:448`).
- `DEPLOYMENT.md` and `DESIGN.md` correctly describe the Sandbox as desktop-only, the current
  state — the "web workbench replaced by the desktop sandbox" story has **already been applied**.

### `.github/` — no deletions, one duplicated run

All six workflows have valid triggers: `main` exists, `v*` tags exist, no `paths:` filter points at
a missing directory. Nothing to delete. One finding that is a *change*, not a deletion:

**`ci.yml` runs twice on every push to `main`.** `ci.yml:5` triggers on `push: branches: ["main"]`,
and `release.yml:4` also triggers on `push: branches: ["main"]` and its `checks` job does
`uses: ./.github/workflows/ci.yml` (relying on the `workflow_call:` at `ci.yml:4`). `release.yml`'s
`if: startsWith(github.ref, 'refs/tags/v')` guards only the final `release` job (line 130), not
`checks`, `build-web` or `engine-image`. So each push to `main` runs all 7 CI jobs twice plus a web
build and an engine image build. **Needs a decision, not a deletion** — either drop the `push`
trigger from `ci.yml` (relying on the `workflow_call` from `release.yml`) or drop `release.yml`'s
`main` trigger. I did not change either; both are load-bearing for status checks.

---

## Surprises

1. **`paper/assets/` is two-thirds dead weight and one figure set is for a removed feature.** 12 of
   15 PNGs (2.38 MB, 2.27 MiB) are unreferenced by the manuscript, the build, the workflows and
   every doc — and two of them (`tour-marketplace.png`, `tour-market-detail.png`, 473 KB together)
   screenshot the marketplace that migration `20261231120000` deleted. The paper's own README
   already states only three assets are used, so the tree contradicts its documentation.
2. **The committed preprint PDF served to Zenodo is the pre-reframing manuscript.** `paper/README.md:58`
   admits it: *"That served copy is currently from an earlier manuscript and must be refreshed
   before the next deposit or site deploy (`zenodo.yml` uploads it)"*. The file is dated 2026-12-11;
   `main.tex` is dated 2026-12-16 and five paper commits landed in between. It **cannot** be deleted
   (`zenodo.yml` asserts its existence), so it is a *stale-but-required* artifact — the one thing in
   this audit that needs regenerating rather than removing. Do not let a "large binaries" sweep take it.
3. **`.gitleaks.toml` is used with no textual reference anywhere.** No workflow, no package.json, no
   doc names it. It works purely by gitleaks' root-config auto-discovery. A hygiene pass that trusts
   "no references" would delete the secret-scan allowlists and start failing the build on two
   known-safe values. This is the clearest example in the repo of "I found no reference" ≠
   "unreferenced".
4. **The marketplace lies that remain are in the *metadata* files, not the prose docs.** Every
   narrative document (`README`, `PRODUCT`, `DESIGN`, `USER_GUIDE`, `SECURITY`, `PRICING`) was
   scrubbed clean — 0–1 passing references each. The stale claims survived in `CITATION.cff` (the
   machine-readable citation) and in the Zenodo **software-record** description block, i.e. exactly
   the two places a reader is least likely to re-read and a crawler/DOI is most likely to consume.
5. **`packages/types/` is a ghost.** The root `workspaces` glob still includes `packages/*`, so
   `packages/types/` keeps getting a fresh `.turbo/` cache and `node_modules/` for a package that has
   no `package.json` and no tracked file. Nothing references `@sitesurveyor/types` — not a single
   match in source, configs or `package-lock.json`.
6. **Zero editor/OS droppings, and `.gitignore` has no gap.** A `find` across the whole tree for
   `.DS_Store`, `Thumbs.db`, `*.swp`, `*.swo`, `*.suo`, `.idea`, `.vscode`, `*.orig`, `*.rej`,
   `*.bak`, `*~`, `.project`, `.classpath` returned **nothing**, and `git status` is clean with no
   untracked files, so there is no unignored category to add. `.gitignore` already covers every kind
   of artefact this tree actually produces (turbo, target, coverage, `.env`, `gen/schemas`,
   `paper/main.pdf` via `paper/.gitignore`). **Nothing to propose here.**
7. **`paper/assets/logo.png` and `apps/web/public/logo.png` are byte-identical** (both
   `0d0c133a7e6887375ecfc5f42e698acd7af2ccf3`, 2.6 MB each). Not a deletion — the LaTeX build needs
   the first, the site serves the second — but 2.6 MB is stored twice. Worth a note, not a row.
8. **Two root `devDependencies` look unused, and I did not nominate them.** `@noble/ed25519@^3.2.0`
   and `@scure/bip39@^2.4.0` are imported by no `.ts` file as a bare specifier. The Edge Functions
   use pinned Deno specifiers instead (`npm:@noble/curves@1.9.7`, `npm:@noble/hashes@1.8.0`,
   `npm:@scure/base@2.4.0` — see `supabase/functions/_shared/web3-verify.ts:21-24`), and
   `@scure/base` is a real `apps/web` dependency. But removing the two root entries is a
   `package.json` edit plus a `deno.lock` refresh (`deno.lock` resolves them at
   `npm:@noble/ed25519@^3.2.0` / `npm:@scure/bip39@^2.4.0` because Deno reads the root manifest),
   not a file deletion — so it belongs in a dependency audit, not this manifest.

## Suggested order of work

1. Delete the 12 `paper/assets` PNGs — 2.27 MiB, zero doc edits needed, `make -C paper` still
   builds (it needs only `logo.png`, `tour-anchors.png`, `tour-assistant.png`).
2. Fix `CITATION.cff` and the software-record block in `paper/zenodo-metadata.md` — drop the
   marketplace sentence from both. Highest consequence, two sentences.
3. Fix `apps/mobile` in `README.md` (2 places) and `PRODUCT.md` (1 place).
4. Decide on `paper/zenodo-description.html` (delete + one line of `zenodo-metadata.md`, or
   regenerate it) and on `DOCS_AUDIT.md` (banner, keep).
5. Regenerate `apps/web/public/paper/sitesurveyor-preprint.pdf` from the current `main.tex` —
   separately from this manifest, since it is a *refresh*, not a deletion.
6. Optional local clean: `.turbo/` + `apps/web/coverage/` + `packages/types/` = ~53 MB, ignored by
   git, no repository effect.
