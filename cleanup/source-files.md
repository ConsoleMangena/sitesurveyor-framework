# Deletion manifest — dead or orphaned source files

**Scope:** `apps/web` (React+Vite), `apps/desktop` (Tauri/Rust), `apps/engine-rs` (Rust),
`ai-gateway` (Node/TS + `sitesurveyor-mcp`), `packages`.
**Audited:** 2026-12-16, working tree clean, branch `main`.
**Mode:** read only. Nothing was deleted, moved, renamed or edited. This file is the only write.

Every row states whether the path is **tracked** or **ignored**, its size, why it is dead, the
command that proves nothing references it, and the risk if it is deleted.

**Legend for the proof column**

* **B** = basename sweep. Every text file in the repository (excluding `node_modules`, `.git`,
  `.turbo`, `dist`, `coverage`, `target`) was read and searched for the path's own file name.
  `0` means no file anywhere mentions it.
* **S** = exported-symbol sweep. Every exported identifier of the file was searched repo-wide the
  same way. `0` means nothing outside the file uses any name it exports.
* `git grep …` = the concrete re-check you can run yourself; I ran each one and quote its output.

The sweeps were done by a throwaway scanner written to `%TEMP%\cleanup-audit\` (outside the
repository, nothing committed). "No reference" below always means *the sweep and the quoted grep
both returned nothing* — never "I did not look".

---

## How reachability was computed, and the five traps closed

A file is not dead because a `grep` for its name missed. These are the reference mechanisms that
bypass a naive name grep, and how each was accounted for:

1. **The import graph, not just names.** `apps/web` was parsed as a graph: every `import … from`,
   bare `import '…'`, `export … from`, `import('…')` and `require('…')` was extracted from all 621
   files under `apps/web/src`, then resolved through the `@` → `src` alias (declared in
   `vite.config.ts:95` and `tsconfig.app.json:15`) and through relative paths with extension
   candidates. 605 files carry edges; exactly **1** specifier in the whole tree did not resolve
   (`./blocks.svg?raw`) and was handled by hand.

2. **Vitest's glob.** `vite.config.ts` overrides `test.setupFiles` but **not** `test.include`, so
   Vitest's default glob `**/*.{test,spec}.?(c|m)[jt]s?(x)` applies. Every `*.test.ts(x)` is
   therefore an entry point. `main.tsx` and `test-setup.ts` were added as roots. Result: 575 of 621
   files reachable, 46 not.

3. **Dynamic imports with a computed specifier.** A regex only catches `import('literal')`.
   `ai-gateway/openclaw-runner.ts` is imported through
   `pathToFileURL(path.resolve(here, "openclaw-runner.ts"))` at `ai-gateway-server.ts:120`, which
   no literal-import scan sees. It was found by grepping the *basename* and is **KEEP** — this is
   the single most likely file to be deleted by mistake in this repository.

4. **`vi.mock` paths.** A mocked module is a real textual reference that the graph does not model.
   I enumerated every `vi.mock(` target in `apps/web/src` (60+ of them). Exactly one names a file in
   this manifest — `test-setup.ts:23` → `BlocksAnimation`. That moved `BlocksAnimation` out of the
   safe list. `jest.mock` / `import.meta.glob` / variable dynamic imports: none present
   (`grep -rn "import.meta.glob" apps/web/src` → nothing;
   `grep -rnE "import\(" apps/web/src | grep -v "'"` → nothing).

5. **Rust is a module tree, not an import graph.** `mod x;` declarations were resolved from
   `main.rs` / `lib.rs` with `#[path]` handling, for both crates. A `.rs` file no `mod` declares is
   dead. `pub` items are *not* judged dead — a binary crate's `pub` is internal API, and both crates
   compile with no `dead_code` warnings (see toolchain evidence).

`apps/web` CSS was also checked separately, because `@import` in CSS is invisible to a TS graph:
`src/index.css:2-10` imports 9 stylesheets and two more are imported directly by components. All 11
are referenced (see [Kept because referenced](#kept-because-referenced)).

---

## Counts

| Bucket | Files | Bytes |
| --- | --- | --- |
| **Safe now — DELETE** (tracked) | **33** | **166,600** |
| Safe now — local/ignored (no git effect) | 1 dir | 55 |
| **Needs a decision** | **9** | **267,908** |
| **Kept because referenced** | **86** | — (tour harness alone is 1.2 MB) |

Total bytes of the tracked safe list: **166,600 bytes (162.7 KiB)**.

Rust: **0** dead modules in `apps/engine-rs` (34/34 reachable) and **0** in `apps/desktop`
(3/3 reachable). The Rust side of this repository is clean — see [Surprises](#surprises).

> **Overlap with a sibling manifest.** `apps/web/src/assets/{react.svg,vite.svg,hero.png}`
> (57,747 bytes total) are also listed in `cleanup/binaries-and-media.md` §1a with the same
> conclusion. They appear here because they live in the source tree. **Do not count those three
> twice.**

---

## Safe now — DELETE (tracked)

All are tracked, so they are recoverable from git history, which is why risk reads "low" rather
than "none". None is imported, referenced by a registry, or named by a test.

### A. `shadcn-admin` template leftovers + one unused barrel (10 files, 21,091 bytes)

Commit `38042c0` ("implement shadcn-admin design elements and components") ported the template
wholesale. The app then moved to the `WorkspaceShell` layout (`components/workspace/WorkspaceShell.tsx`
imports `layout/{app-sidebar,header,main,search,skip-to-main}`), leaving these stranded.

| # | Path | Git | Bytes | Why it is dead | Proof nothing references it | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `apps/web/src/components/layout/top-nav.tsx` | tracked | 3,429 | Template top-bar. The shell renders `header.tsx` + `nav-group.tsx` instead. | B 0 · S(`TopNav`, `TopNavLink`) 0 · `git grep -n "components/layout"` → only `app-sidebar`, `header`, `main`, `search`, `skip-to-main` | Low — nav lives in `WorkspaceShell` |
| 2 | `apps/web/src/components/layout/types.ts` | tracked | 108 | A one-line re-export barrel (`export type { WorkspaceNavGroup }`). Nothing imports the path; callers take `WorkspaceNavGroup` from `features/workspace/types` directly (e.g. `features/business/navigation.ts:1`). | B/S 0 · `git grep -n "layout/types"` → nothing | Low |
| 3 | `apps/web/src/components/long-text.tsx` | tracked | 2,226 | Template `LongText` table-cell component (Popover). | B 0 · S(`LongText`) 0 | Low |
| 4 | `apps/web/src/components/coming-soon.tsx` | tracked | 1,028 | Template "Coming Soon!" placeholder page. No route renders it; "coming soon" *state* is data, handled by `features/projects/tools/toolRegistry.ts` (kept, see below). | B 0 · S(`ComingSoon`) 0 | Low |
| 5 | `apps/web/src/components/SelectDropdown.tsx` | tracked | 1,104 | Thin wrapper over `components/ui/select.tsx`; every real select imports the primitive directly. | B 0 · S(`SelectDropdown`, `SelectDropdownProps`, `SelectOption`, default) 0 | Low — `ui/select.tsx` is untouched |
| 6 | `apps/web/src/components/date-picker.tsx` | tracked | 1,660 | Template date picker; the only consumer of `ui/calendar.tsx` (row 7). | B 0 · S(`DatePicker`, `DatePickerProps`) 0 · the only `Calendar` hits are `lucide-react`'s `CalendarIcon` in this file and `pages/personal/SchedulePage.tsx:9` | Low — no screen offers a date picker |
| 7 | `apps/web/src/components/ui/calendar.tsx` | tracked | 8,073 | shadcn `Calendar` over `react-day-picker`; sole importer is row 6. | B 0 · `git grep -n "ui/calendar"` → only `date-picker.tsx:4` (row 6) | Low. **Follow-up:** `react-day-picker` then has no importer (`git grep -n "react-day-picker"` → only `package.json:64`) |
| 8 | `apps/web/src/components/ui/breadcrumb.tsx` | tracked | 2,465 | shadcn breadcrumb; no screen renders breadcrumbs. | B 0 · `git grep -n "Breadcrumb"` → only `lib/seo/meta.ts:108,114,117`, which is an unrelated JSON-LD `Breadcrumb` interface and schema `@type` string, not this component | Low |
| 9 | `apps/web/src/components/ui/toggle.tsx` | tracked | 640 | shadcn `Toggle`; the toggle UI in use is `ui/toggle-group.tsx`, which imports `toggle-variants.ts` directly and never `./toggle`. | B 0 · `git grep -n "\bToggle\b"` → `AdminSettingsPage.tsx:36` defines its **own local** `function Toggle`, plus unrelated "Toggle sidebar" strings | Low. **Follow-up:** `@radix-ui/react-toggle` then has no importer |
| 10 | `apps/web/src/components/data-table/index.ts` | tracked | 358 | A barrel re-exporting six siblings. Nothing imports the directory or the barrel; all six consumers reach past it into the individual modules. | B is not meaningful for the name `index.ts`; the real test is `git grep -n "data-table"` → only `@/components/data-table/{bulk-actions,column-header,pagination,toolbar}` at `pages/admin/AdminUsersPage.tsx:29-32` and `@/components/data-table/{column-header,pagination,toolbar}` at `AdminWorkspacesPage.tsx:26-28` — never `@/components/data-table` | Low — the 6 sibling modules and their importers are untouched |

### B. `features/web3/components/` + its hook — a whole dead cluster (6 files, 55,900 bytes)

`git grep -n "features/web3"` over the whole tree returns **one** hit, and it is a CSS comment
(`styles/web3.css:11`). Every file in `features/web3/components/` is reachable only from inside that
directory. Commit `5faa78d` ("retire legacy stylesheets and rebuild market chrome on tokens") built a
replacement and left these behind.

| # | Path | Git | Bytes | Why it is dead | Proof nothing references it | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| 11 | `features/web3/components/MarketTicker.tsx` | tracked | 5,579 | Market ticker; no page renders it. | B 0 · S(`MarketTicker`) 0 | Low |
| 12 | `features/web3/components/MarketStatTiles.tsx` | tracked | 4,043 | Market KPI tiles; no page renders them. | B 0 · S(`MarketStatTiles`) 0 | Low |
| 13 | `features/web3/components/PortfolioPanel.tsx` | tracked | 6,681 | Portfolio panel; no page renders it. | B 0 · S(`PortfolioPanel`) 0 | Low |
| 14 | `features/web3/components/SolanaMarketChart.tsx` | tracked | 25,380 | The largest file in this list; no page renders it. | B 0 · S(`SolanaMarketChart`, `SolanaMarketChartProps`, `MarketToken`) 0 | Low |
| 15 | `features/web3/components/SolanaLogos.tsx` | tracked | 12,336 | Logo marks; exported names are used only by rows 11-14. | B 3 — all three are rows 11,13,14 · S(`SolanaLogoMark`, `UsdcLogoMark`) → the same files | Low. **Cross-manifest note:** `cleanup/binaries-and-media.md` §2c records that `public/solanaLogo.svg`'s *only* mention is the comment at `SolanaLogos.tsx:53`. Deleting this file removes that last mention, so `solanaLogo.svg` becomes fully unreferenced. The wallet marks (`solanaLogoMark.svg`, `solflare.svg`, `metamask.svg`) are unaffected — they are named by live code (`BillingPage.tsx:124-128`, `WalletMethodsCard.tsx:57-69`) |
| 16 | `features/web3/hooks/useWeb3Portfolio.ts` | tracked | 1,881 | Its only consumer is `PortfolioPanel.tsx` (row 13). | B 0 · S(`useWeb3Portfolio`, `Web3PortfolioFeed`) 0 | Low |

### C. Small dead clusters (6 files, 14,983 bytes)

Each is internally consistent but has no live entry point. Delete the group, not one file of it.

| # | Path | Git | Bytes | Why it is dead | Proof nothing references it | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| 17 | `components/shared/PublicHero.tsx` | tracked | 1,206 | Public landing hero; the public pages use `PublicHeader`/`PublicPage`/`PublicSection`. | B 0 · S(`PublicHero`) 0 | Low |
| 18 | `components/shared/SurveyPhoto.tsx` | tracked | 1,321 | Its only importer is row 17. | `git grep -n "SurveyPhoto"` → only `PublicHero.tsx:3,24` and its own file | Low |
| 19 | `lib/content/surveyPhotos.ts` | tracked | 4,636 | Its only importers are rows 17-18. | `git grep -n "surveyPhotos"` → only `PublicHero.tsx:4`, `SurveyPhoto.tsx:2` | Low. **Coupling:** 10 `images/market/*.jpg` files are named *by this file's string literals* and are KEEP in `binaries-and-media.md` §3f. They are **not** in this manifest's safe list, so deleting this file strands them — delete rows 17-19 together, or none |
| 20 | `components/shared/NearbyPrompt.tsx` | tracked | 4,533 | Market "nearby" prompt; nothing renders it. | B 0 · S(`NearbyPrompt`, `DistanceChip`) 0 | Low |
| 21 | `features/settings/components/content-section.tsx` | tracked | 707 | `features/settings/` contains exactly these two files and nothing imports either. | B 0 · S(`ContentSection`) 0 · `git ls-files apps/web/src/features/settings` → 2 files | Low — the directory ceases to exist |
| 22 | `features/settings/components/sidebar-nav.tsx` | tracked | 2,580 | Second and last file of that directory. | B 0 · S(`SidebarNav`, `SidebarNavItem`) 0 | Low |

### D. `components/finance/` rows nothing renders (4 files, 9,882 bytes)

The rest of `components/finance/` is live (24 files); only these four are not.

| # | Path | Git | Bytes | Why it is dead | Proof nothing references it | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| 23 | `finance/DocumentHeader.tsx` | tracked | 1,211 | Printable-document header; the print path is `lib/printDocument.ts`, which builds its own HTML. | B 0 · S(`DocumentHeader`) 0 | Low |
| 24 | `finance/DocumentMetadata.tsx` | tracked | 1,192 | Same print-document family. | B 0 · S(`DocumentMetadata`) 0 | Low |
| 25 | `finance/DocumentTotals.tsx` | tracked | 1,760 | Same family. | B 0 · S(`DocumentTotals`) 0. **Careful:** `lib/printDocument.ts:47` declares an *interface* named `DocumentTotals` — independent of this component; deleting the file does not touch it | Low |
| 26 | `finance/LineItemTable.tsx` | tracked | 5,719 | Same family; the live editor is `finance/LineItemsEditor.tsx`. | B 0 · S(`LineItemTable`) 0 | Low |

### E. Two dead hooks and one dead error page (3 files, 6,997 bytes)

| # | Path | Git | Bytes | Why it is dead | Proof nothing references it | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| 27 | `lib/hooks/useSatelliteSurveys.ts` | tracked | 3,617 | Exports `useSurveyRuns` / `useSurveyDetail`; no component uses either. | B 0 · `git grep -n "useSurveyRuns\|useSurveyDetail\|useSatelliteSurveys"` → **only the definitions in this file** | Low |
| 28 | `lib/serverStatus.ts` | tracked | 2,470 | Exports `useServerStatus`; nothing consumes it. | B 0 · `git grep -n "serverStatus\|useServerStatus"` → only this file | Low |
| 29 | `features/errors/maintenance-error.tsx` | tracked | 910 | Template 503 page. The app's error surfaces are `components/AppErrorPage.tsx` and `components/ErrorBoundary.tsx` (both live). | B 0 · S(`MaintenanceError`) 0 | Low |

### F. Stock Vite scaffold assets (3 files, 57,747 bytes)

Already proposed in `cleanup/binaries-and-media.md` §1a — repeated here for completeness of the
source tree, **not** to be counted twice.

| # | Path | Git | Bytes | Why it is dead | Proof nothing references it | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| 30 | `apps/web/src/assets/hero.png` | tracked | 44,919 | `npm create vite` leftover; the brand mark is `public/logo.svg`. | B 0 across every text file (incl. docs, CSS, HTML) | None |
| 31 | `apps/web/src/assets/react.svg` | tracked | 4,120 | Stock template asset. | B 0 | None |
| 32 | `apps/web/src/assets/vite.svg` | tracked | 8,708 | Stock template asset. | B 0 | None |

Deleting rows 30-32 empties `apps/web/src/assets/`.

### G. Directory placeholder that is no longer needed (1 file, 0 bytes)

| # | Path | Git | Bytes | Why it is dead | Proof nothing references it | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| 33 | `apps/desktop/.gitkeep` | tracked | 0 | A `.gitkeep` exists only to keep an otherwise-empty directory in git. `apps/desktop/` now holds `package.json`, `README.md`, `msix/`, `src-tauri/`. | `git grep -n "gitkeep"` → only `DOCS_AUDIT.md:57`, which refers to the **removed** `apps/live` and `apps/mobile`, not this file | None |

---

## Needs a decision

| # | Path | Git | Bytes | What it is | Why it needs your call | Risk if deleted |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | `apps/web/src/components/auth/BlocksAnimation.tsx` | tracked | 331 | The animated "auth plate" SVG component. | Nothing imports it. **But `test-setup.ts:23-25` mocks its path**: `vi.mock("@/components/auth/BlocksAnimation", …)`. Deleting the file alone leaves a `vi.mock` pointing at a module that does not exist, so it must go **with** those three lines of `test-setup.ts` — that is an edit, hence a decision. It was superseded by `components/auth/AuthShell.tsx`, which renders `AuthBackground` and is imported by 7 auth pages. | Low *if* the mock is removed in the same change |
| D2 | `apps/web/src/components/auth/blocks.svg` | tracked | 261,771 | 256 KiB inline SVG, imported only by D1 (`./blocks.svg?raw`). | `cleanup/binaries-and-media.md` §3d marks this **KEEP** because "it is imported, not served" — true, but the importer is D1, which nothing renders. So the real choice is: keep the plate animation, or delete D1+D2 and optionally the now-dead `.auth-blocks` rules. **61% of all bytes in this manifest sit in this one file.** | None if D1 also goes; the app renders no plate |
| D3 | `apps/web/dashboard-layout-preview.html` | tracked | 293 | A standalone dev preview page that mounts `WorkspaceShell` with fixture data. | It is a real HTML entry: `git grep -n "dashboard-layout-preview"` → only the HTML's own `<script src>`. `vite.config.ts` sets **no** `build.rollupOptions.input`, so `vite build` emits `index.html` only and this page is reachable **in `vite dev` alone**; CI's `npm run build` never sees it. It is not part of `.tour-harness` (a separate, tracked harness). Keep as a dev tool, or delete D3+D4 together. | Low; a developer loses a preview URL |
| D4 | `apps/web/src/dashboard-layout-preview.tsx` | tracked | 1,718 | The preview page's entry module. | Referenced only by D3. B 1 — that one hit is D3. | Low (same as D3) |
| D5 | `ai-gateway/sitesurveyor-mcp/src/cad.ts` | tracked | 2,934 | CAD drawing readers (`fetchDrawing`, `entityArray`, `capModel`, `serializeModel`, `modelError` + 3 interfaces). | **Zero code references**: no `from "./cad.js"`, and none of its 8 exported identifiers appears anywhere else in the repo. It was never imported by any commit (`git log -S 'from "./cad.js"' -- ai-gateway` → nothing), and a stale `dist/cad.js` still sits in the ignored build output. Its job was taken over by inline helpers in `tools.ts` (`cadArr`, the `get_cad_drawing` branch). **However `DOCS_AUDIT.md:59` cites `ai-gateway/sitesurveyor-mcp/src/cad.ts:52`** as evidence about `project_cad_drawings`. Deleting the file makes that citation dangle, so either delete it and amend the audit, or keep it. | Low to the build; a doc citation breaks |
| D6-D9 | `packages/tsconfig/{base,node,react,package}.json` | tracked | 340 + 168 + 192 + 161 = **861** | A shared tsconfig package, `@sitesurveyor/tsconfig`. | **No tsconfig in the repo extends it.** Every `extends` was enumerated: `packages/tsconfig/node.json:3` and `react.json:3` extend `./base.json`; the four real projects (`apps/web/tsconfig*.json`, `ai-gateway/sitesurveyor-mcp/tsconfig.json`) declare **no** `extends`. Its only other mentions are generated: `package-lock.json:6361,22820`. So it is dead config — but it is an npm **workspace** (root `package.json:8` has `packages/*`), so removing it needs `npm install` to regenerate `package-lock.json`, or CI's `npm ci` may complain about the stale lock entry. | Low functionally; the lockfile must be regenerated in the same change |

### Also safe — local/ignored, no git effect

| Path | Git | Bytes | Note |
| --- | --- | --- | --- |
| `packages/types/` (whole directory) | **ignored / untracked** | 55 | An empty workspace shell: `node_modules/.bin/` (empty dirs) plus `.turbo/turbo-typecheck.log` (55 B, matched by `.gitignore:17`). There is **no `package.json` and no source** — the shared-types package was removed from git, and only this debris and a stale `deno.lock:10206` workspace entry remain (`git grep -n "packages/types"` → `deno.lock:10206` only). `rm -rf packages/types` changes nothing in git; it just brings the disk in line with what git already says. Optionally drop the `deno.lock` entry in a separate change. |

---

## Kept because referenced

86 files. Each group names the registry that holds it — I checked the registry, not just the name.

| Group | Files | Referenced by (the registry) |
| --- | --- | --- |
| `apps/web/src/styles/*.css` | 11 | **`src/index.css`** imports 9 (`index.css:2-10`: theme, brand, auth-background, auth-plat, auth-blocks, web3, public-site, public-editorial, survey-workbench). `dialog.css` is imported by `ui/{alert-dialog,dialog,sheet}.tsx`; `workbench-register.css` by `features/workbench/RegisterWorkspace.tsx:6`. All 11 are referenced, so all 11 are KEEP |
| `apps/web/src/test-shims/rpc-websockets.ts` | 1 | **`vite.config.ts:119-121`** `resolve.alias` under the `VITEST` branch — a config alias, invisible to any import scan |
| `apps/web/src/features/projects/tools/toolRegistry.ts` | 1 | **`apps/web/README.md:102-103`**: "`features/projects/tools/toolRegistry.ts` lists unimplemented tools. Keep their `soon` behaviour…". Also `DOCS_AUDIT.md:75`. Documented as deliberately inert → KEEP |
| `apps/web/.tour-harness/**` | 19 | **`paper/README.md:25`** and **`paper/main.tex:1100`** name the harness as how the `tour-*.png` screenshots are regenerated; `.gitignore:49-51` ignores only its profiles and output PNGs. A figure instruction → KEEP (1.2 MB on disk) |
| `apps/desktop/msix/identity.example.json` | 1 | **`msix/build-msix.ps1:26`** and **`msix/README.md:22`** — the build script's error message tells you to copy it |
| `ai-gateway/ai-gateway-server.ts` | 1 | **`ai-gateway/package.json`** `"start": "node ai-gateway-server.ts"` |
| `ai-gateway/openclaw-runner.ts` | 1 | **`ai-gateway-server.ts:120-121`** — computed dynamic import (`pathToFileURL(path.resolve(here, "openclaw-runner.ts"))`). Also `ai-gateway/README.md:11` |
| `ai-gateway/openclaw.config.json` | 1 | `ai-gateway/README.md:11,102`; it is the example config whose `mcp.servers.sitesurveyor` launches the MCP server |
| `ai-gateway/sitesurveyor-mcp/src/*` | 9 | `src/index.ts` is the entry (`package.json` `"main": "dist/index.js"`, `openclaw.config.json` args). The other 8 are reached from it: `toolDefs`, `tools`, `memory`, and their transitive imports |
| `apps/engine-rs/src/**` | 34 | **`src/main.rs:28-56`** declares 29 modules; **`src/api/mod.rs:9-12`** declares `files`, `layers`, `tiles`, `tools`. All 34 files reachable — 0 dead |
| `apps/desktop/src-tauri/src/**` | 3 | `main.rs` calls `sitesurveyor_desktop_lib::run()`; `lib.rs` declares `mod engine;`. 3/3 reachable — 0 dead |
| `apps/web/src/features/web3/{data,lib}` source | 4 | `portfolio.ts`, `solanaMarket.ts`, `solanaRpc.ts`, `lib/format.ts`. **Referenced only by their own tests** (`portfolio.test.ts`, `solanaMarket.test.ts`, `format.test.ts`) once rows 11-16 are deleted. Referenced by a test → KEEP per the rule; not proposed because the tests test logic that still exists and passes |

**Not candidates, checked and cleared:** `apps/web/src/features/{business,personal}/navigation.ts`
(reference `WorkspaceNavGroup` only), `components/shared/PublicHeader.tsx`,
`components/dashboard/GettingStartedCard.tsx` — a broad regex over the candidate names hits these,
but each is a substring false positive ("Toggle", "Solana", …); their import blocks were read and
contain none of the candidate paths.

---

## Toolchain evidence

| Check | Command | Result |
| --- | --- | --- |
| Web typecheck (baseline) | `cd apps/web && ./node_modules/.bin/tsc -b --noEmit` | **exit 0**, no output. Removing files that no other file imports cannot introduce an unresolved-import error |
| Web lint on every candidate | `../../node_modules/.bin/eslint <26 candidate paths>` | **exit 0**, 0 problems |
| MCP typecheck | `cd ai-gateway/sitesurveyor-mcp && ../../node_modules/.bin/tsc -p tsconfig.json --noEmit` | **exit 0** (root tsc 5.9.3, deps hoisted; this package's own `node_modules` is empty) |
| Engine (Rust) | `cd apps/engine-rs && cargo check --offline --locked` | **`Finished dev profile … in 45.28s`**, no warnings — no `dead_code`, consistent with 34/34 modules reachable |
| Desktop (Rust) | `cd apps/desktop/src-tauri && cargo check --offline --locked` | **`Finished dev profile … in 3m 27s`, exit 0, no warnings** — no `dead_code`, consistent with 3/3 modules reachable. (A first attempt hit my 280 s cap while still compiling `bollard-stubs`/`windows`, exit `143` = SIGTERM; re-run without the cap it completes clean.) |

CI context (`(3)` in the risk column): `.github/workflows/ci.yml` runs, per area,
`npm run lint -- --max-warnings 43`, `npm run typecheck`, `npm run test:coverage`, `npm run build`
for `apps/web`; `cargo check`/`clippy`/`fmt` for both Rust crates; `npm test` + `npm run build` for
the MCP. **No workflow names any path in this manifest** (`grep -rn "tour-harness\|dashboard-layout-preview\|packages/tsconfig\|packages/types\|cad.ts" .github/` → nothing).

One thing worth knowing about the coverage floors: `vite.config.ts` sets
`thresholds { statements: 20, branches: 18, functions: 16, lines: 20 }` over
`include: ['src/**/*.{ts,tsx}']`. Deleting uncovered files *raises* those percentages, so rows 1-33
cannot push CI below a floor. That is not a reason to delete them; it is a reason they are not
blocked by the thresholds.

---

## Surprises

1. **The Rust is clean, and that is the surprising result.** Both crates resolve every module
   (`engine-rs` 34/34, `desktop` 3/3) and `cargo check` on the engine emits **no** `dead_code`
   warning. A repository this size usually hides at least one orphaned `.rs`; there is none. The
   area was expected to be the richest and is the emptiest.

2. **A near-miss that would have been a false positive.** My first pass at `engine-rs` module
   declarations ended in `| head -60`, which cut off `api/mod.rs:12` — `pub mod tools;`. That made
   `src/api/tools.rs` (1,667 lines, eleven routes wired at `api/mod.rs:222-246`) *look* undeclared.
   It is declared and live. This is why the final Rust answer comes from resolved module trees
   rather than from a truncated grep, and why nothing in the Rust direction is proposed for deletion.

3. **`openclaw-runner.ts` is the booby trap.** It is imported through a computed
   `pathToFileURL(...)` specifier. Every literal-import scan reports it as unused, and deleting it
   would break the opt-in OpenClaw path at runtime with no compile error (the import is `await`-ed
   inside a branch).

4. **`features/web3` is a feature with no production consumer.** Six files — including the
   *largest* component here (`SolanaMarketChart.tsx`, 25 KB) — have zero production importers, while
   `styles/web3.css` is still imported by `index.css` and README/paper prose still describes a
   market surface. Four more modules (`data/`, `lib/format.ts`, ~29 KB) are kept alive **only** by
   their own tests. The market UI was removed from the app but its stylesheet, data layer and tests
   stayed. Adopting rows 11-16 means deciding whether the market is coming back.

5. **One 256 KiB SVG is 61% of the bytes here.** `blocks.svg` (261,771 B) dwarfs everything else
   combined. It is imported by exactly one component, which is rendered nowhere and *mocked away*
   in tests. It is also the one candidate another manifest already marked KEEP. Numbers this
   lopsided are worth a second look before deleting — hence the decision bucket.

6. **`cad.ts` was dead on arrival.** It has never been imported by any commit
   (`git log -S 'from "./cad.js"'` → no results), yet `DOCS_AUDIT.md:59` cites `cad.ts:52` as
   evidence and a stale `dist/cad.js` is still in the ignored build output. A file can be
   simultaneously the least-used and the most-cited thing in a directory.

7. **The shared packages are shadows.** `packages/tsconfig` is a workspace that no tsconfig
   extends, and `packages/types` is an empty directory with a `.turbo` log and a `deno.lock` entry.
   Both look like live build infrastructure in `package.json`'s `workspaces: ["packages/*"]`, and
   neither is used at all.

8. **`apps/web` passes all three gates while carrying 33 dead files** — `tsc -b`, `eslint .`, and
   the build. That is expected for unimported modules (with `noUnusedLocals: false`, no tool is
   asked to look), and it is the reason this manifest exists rather than a lint rule.

---

## Suggested order of work

1. **Rows 30-32** (`src/assets/*`) — already agreed in `binaries-and-media.md` §1a; do them once,
   not twice.
2. **Row 33** (`apps/desktop/.gitkeep`) — one file, zero bytes, zero risk.
3. **Groups B and C** (rows 11-22) — delete per cluster, then `npm run typecheck && npm run test`
   in `apps/web`. Rows 17-19 carry the `surveyPhotos.ts` ↔ `images/market` coupling; if you delete
   those three, revisit `binaries-and-media.md` §3f in the same commit.
4. **Groups A, D and E** (rows 1-10, 23-29) — 17 independent files, same check.
5. **Decisions**, in ascending cost: `cad.ts` (amend one doc line) → `dashboard-layout-preview`
   (a dev tool you may use) → `BlocksAnimation` + `blocks.svg` + the `test-setup.ts` mock (one
   coherent change) → `packages/tsconfig` (+ `npm install` to refresh the lock).

Then, once the tree is quiet:

```bash
cd apps/web && ./node_modules/.bin/tsc -b --noEmit && ../../node_modules/.bin/eslint . \
  && npm run test -- --run && npm run build
cd ../../apps/engine-rs && cargo check --locked
cd ../desktop/src-tauri && cargo check --locked
```

Before applying, re-run the one check that would catch a reference added since this audit:

```bash
cd "$(git rev-parse --show-toplevel)"
cat > /tmp/safe-basenames.txt <<'EOF'
coming-soon.tsx
data-table/index.ts
date-picker.tsx
DocumentHeader.tsx
DocumentMetadata.tsx
DocumentTotals.tsx
LineItemTable.tsx
top-nav.tsx
long-text.tsx
SelectDropdown.tsx
NearbyPrompt.tsx
PublicHero.tsx
SurveyPhoto.tsx
surveyPhotos.ts
breadcrumb.tsx
calendar.tsx
toggle.tsx
maintenance-error.tsx
content-section.tsx
sidebar-nav.tsx
MarketTicker.tsx
MarketStatTiles.tsx
PortfolioPanel.tsx
SolanaMarketChart.tsx
SolanaLogos.tsx
useWeb3Portfolio.ts
useSatelliteSurveys.ts
serverStatus.ts
EOF
git grep -n -I -F -f /tmp/safe-basenames.txt -- . ':!cleanup'
```

No output means nothing has started referencing them. Anything printed must be read first.

## Not in this manifest, on purpose

* **No test is proposed for deletion.** Every candidate is production or template code. The three
  web3 test files (`portfolio.test.ts`, `solanaMarket.test.ts`, `format.test.ts`) test logic that
  still exists and passes; they become the *only* consumers of `features/web3/data` and
  `lib/format.ts`, which is why those four modules are in KEEP and flagged, not proposed.
* **`apps/web/coverage/`** — 35 MB of ignored HTML report. A build artifact, not source; the
  hygiene manifest owns that class of file.
* **`apps/web/.env`** — ignored (`.gitignore:31`), local only, and read by the dev server.
* **Package dependencies a deletion would orphan** (`react-day-picker` via `calendar.tsx`,
  `@radix-ui/react-toggle` via `toggle.tsx`) — real follow-ups, but they are `package.json` edits
  plus a lockfile refresh, a different change from a file deletion.
