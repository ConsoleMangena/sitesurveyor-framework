# Binaries and media — deletion manifest

**Area:** committed images (png/jpg/svg/ico/icns), PDFs, archives, fonts, fixtures.
**Repository:** `sitesurveyor-framework` @ `7f8da22`
**Audited:** 2026-12-16 15:18 UTC
**Mode:** read only. Nothing was deleted, moved, renamed or edited. This file is the only write.

---

## 0. Correctness problem — the committed preprint PDF is stale (this is not a byte problem)

`apps/web/public/paper/sitesurveyor-preprint.pdf` — **5,558,092 bytes, 25 pages**, `/CreationDate D:20261127041938`.
A rebuild from the current `paper/main.tex` — `paper/main.pdf`, present on disk but **git-ignored** — is **16 pages**, `/CreationDate D:20261216150001`.

`paper/.gitignore` states the policy the PDF violates:

> `# LaTeX build artefacts. The PDF is generated, never committed: Zenodo and any`
> `# later venue compile from source, and a checked-in PDF goes stale unnoticed.`

**Evidence of staleness (three independent lines):**

| Evidence | Served copy | Rebuilt from current `main.tex` |
|---|---|---|
| Pages | 25 | 16 |
| Creation date | 2026-11-27 | 2026-12-16 |
| Section 9 | `9 Earth-observation engine` + 9.1–9.4 | `9 Controls and residual risk` |
| Appendix | 0 mentions | 8 mentions |
| "threat model" | 0 mentions | 5 mentions |

`git log` ordering confirms it: the PDF was last written in `33586e8` (2026-11-27), while `paper/main.tex` has been rewritten in four later commits — `f200bec`, `c362fa1`, `c16f9a8`, `7f8da22` (2026-12-16). The served copy is the pre-reframe manuscript, the one `f200bec` describes as *"the engine the paper described is not the one that ships"*.

**What uploads it** — `.github/workflows/zenodo.yml`, step *"Upload the preprint PDF"*:

```
:121   test -f apps/web/public/paper/sitesurveyor-preprint.pdf
:122   curl ... --upload-file apps/web/public/paper/sitesurveyor-preprint.pdf \
:122        "${bucket}/sitesurveyor-preprint-${TAG}.pdf"
```

The workflow runs on every `v*` tag push and mints a **new version of the published Zenodo record** (`concept DOI 10.5281/zenodo.24288094`). So every tagged release re-publishes the stale 25-page manuscript to Zenodo as new. The `test -f` guard means deleting the file turns that job red rather than failing safely.

`paper/README.md:54-59` already documents the gap:

> `The copy the site serves is apps/web/public/paper/sitesurveyor-preprint.pdf — after`
> `every rebuild, copy it over: cp paper/main.pdf apps/web/public/paper/sitesurveyor-preprint.pdf.`
> `That served copy is currently from an earlier manuscript and must be refreshed before`
> `the next deposit or site deploy (zenodo.yml uploads it).`

**Verdict: KEEP the path, refresh the bytes.** `cp paper/main.pdf apps/web/public/paper/sitesurveyor-preprint.pdf` before the next tag. Deleting it is not an option while `zenodo.yml` names it. Also note the site serves this file at `/paper/sitesurveyor-preprint.pdf`, so the stale text is publicly readable today.

---

## Counts

| Bucket | Files | Bytes | MiB |
|---|---:|---:|---:|
| **Safe to delete** | **34** | **2,432,674** | **2.32** |
| **Needs a decision** | **38** | **4,685,601** | **4.47** |
| **Kept because referenced** | **58** | **27,209,403** | **25.95** |
| Total tracked media | 130 | 34,327,678 | 32.74 |

No file on the safe list is over 1 MB; the largest is 281,870 bytes.

---

## How the classification was reached

**Enumeration.** `git ls-files` (1077 tracked files) piped through `file -b --mime-type`. Nine mime types were non-text: 34 `image/png`, 67 `image/jpeg`, 17 `image/svg+xml`, 2 `image/vnd.microsoft.icon`, 1 `image/x-icns`, 9 `application/pdf` = **130 media files**. No fonts (`woff/woff2/ttf/otf/eot`) and no archives (`zip/tar/gz/...`) are tracked at all.

**Two `file(1)` false positives were excluded, not counted:** `supabase/functions/_shared/fileDigest.ts` reports `application/octet-stream` because it contains exactly one stray NUL byte (14426 bytes → 14425 after `tr -d '\0'`); it is real TypeScript and out of scope. Nine `text/x-c` and three `text/x-asm` hits are Rust/C sources that magic-database guessing mislabels. `paper/related/rfc6962-certificate-transparency.txt` is text.

**Duplicates.** `sha256sum` over all 130, grouped by hash — not by name. See [§4](#4-true-duplicates-sha256-16-groups).

**References.** `git grep` over **tracked** files, matched as fixed strings on each basename (`git grep -n -I -F -f basenames.txt -- .`, 122 unique basenames). Every match was then read in context, because a basename hit is not automatically a reference: `logo.png` also matches `email-logo.png`, and `solanaLogo.svg` occurs only inside a *comment*.

**Dynamic paths were ruled out explicitly** — this is the trap that would make the orphans below look dead when they are not. There is no template-literal or concatenated `/images/` path anywhere: `git grep -n 'images/' -- '*.ts' '*.tsx' | grep -E '\$\{|`|\+'` returns **0**. Image paths enter the app only as literals in `apps/web/src/lib/content/surveyPhotos.ts`. One genuine convention-based reference does exist and is honoured — Vite's implicit `publicDir` (see §3, tour harness).

**Wording used below.** *"0 references"* means **I searched and found none**: tracked-file grep as above, plus a direct read of `index.html`, `public/manifest.json`, `tauri.conf.json`, the MSIX manifest, `paper/main.tex`, `paper/README.md`, `paper/related/README.md`, every `.github/workflows/*`, and the tour harness. It does **not** mean the file is unreachable — a URL under `apps/web/public/` is publicly served whether or not code names it, and that residual risk is stated per row.

**Out of scope, deliberately not measured:** `node_modules/`, `target/`, `.git/`. I ran no recursive `du` over them.

**Ignored media on disk (not candidates, listed for completeness).** `apps/web/dist/**` (a build copy of every public asset), `apps/web/coverage/**` (istanbul's own pngs) and `paper/main.pdf` are all git-ignored build output. They are regenerable and disappear with `git clean -Xdf`; I did not propose them and they carry no manifest entry.

---

## 1. Safe to delete — 34 files, 2,432,674 bytes

Nothing references these. None is a manuscript asset, a fixture asset, or reachable as a declared icon/share card.

### 1a. Vite scaffold leftovers — 57,747 bytes

These are the stock `npm create vite` template assets. They survive from the scaffold; the app's real brand mark is `public/logo.svg`.

| Path | Bytes | Why dead | Proof | Risk if deleted |
|---|---:|---|---|---|
| `apps/web/src/assets/react.svg` | 4,120 | Stock Vite/React template asset | `git grep -n -I 'assets/react.svg' -- .` → **0 hits** | None. Not imported; nothing resolves it |
| `apps/web/src/assets/vite.svg` | 8,708 | Stock Vite template asset | `git grep -n -I 'assets/vite.svg' -- .` → **0 hits** | None |
| `apps/web/src/assets/hero.png` | 44,919 | Leftover hero image from an earlier landing page | `git grep -n -I 'assets/hero.png' -- .` → **0 hits**; no `import ... from './assets/...'` anywhere | None. **Careful:** 12 `assets.ts` repository imports match a loose `assets` grep — those are `lib/repositories/assets.ts`, unrelated |

Deleting the last three files also empties `apps/web/src/assets/`, which then has no reason to exist.

### 1b. Unreferenced public assets — 158,586 bytes

| Path | Bytes | Why dead | Proof | Risk if deleted |
|---|---:|---|---|---|
| `apps/web/public/icons.svg` | 4,943 | Icon sprite nobody consumes | `git grep -n -I 'icons.svg' -- .` → **0 hits** | Low. Served at `/icons.svg` but nothing requests it |
| `apps/web/public/favicon.svg` | 9,314 | Not the declared icon: `index.html:5` links `/logo.svg` | `git grep -n -I 'favicon' -- .` → **0 hits**. `index.html` has exactly one `rel="icon"` and it points at `/logo.svg` | Low. Browsers auto-request `/favicon.ico`, never `/favicon.svg`; only a tool that guesses this exact path would 404. The declared icon is unaffected |
| `apps/web/public/SiteSurveyor.ico` | 53,003 | Legacy `.ico`; the web app never names it, and it is not `favicon.ico` so it is not auto-requested | `git grep -n -I 'SiteSurveyor.ico' -- .` → **0 hits**. `grep -rn '\.ico'` finds only `tauri.conf.json:46` and a mime map in `ai-gateway/ai-gateway-server.ts:568` | Low. The desktop icons are a different file (`src-tauri/icons/icon.ico`), untouched |
| `apps/web/public/images/workspace-preview.png` | 91,326 | Marketing screenshot with no consumer; byte-identical to a retained paper asset | `git grep -n -I 'workspace-preview' -- .` → **0 hits**. `sha256 63d33c34…` is the same blob as `paper/assets/tour-dashboard.png` | None for the app. The image survives in `paper/assets/` (KEEP below), so nothing is lost |

### 1c. `images/market/` orphans — 22 files, 1,420,658 bytes

These have **neither** a code reference **nor** an entry in `apps/web/public/images/market/ATTRIBUTIONS.json`. The directory grep is the decisive one: `git grep -n -I -F 'market/professionals'`, `'market/firms'`, `'market/placeholders'`, `'market/events'` each return **0 hits** across the whole repository — nothing reaches these directories by prefix or convention either.

Root: `apps/web/public/images/market/`

| Path (relative) | Bytes | Duplicate of a kept file? |
|---|---:|---|
| `equipment/digital-level-precision.jpg` | 166,072 | — |
| `equipment/drone-autel-evo.jpg` | 45,289 | — |
| `events/event-drone-mapping.jpg` | 104,080 | — |
| `events/event-gnss-training.jpg` | 82,159 | yes — `placeholders/event.jpg` (also orphan) |
| `firms/firm-cape-town-aero.jpg` | 81,718 | — |
| `firms/firm-nairobi-survey.jpg` | 61,781 | — |
| `firms/firm-thames-ground.jpg` | 106,609 | yes — `placeholders/firm.jpg` (also orphan) |
| `jobs/gis-utility.jpg` | 111,628 | — |
| `placeholders/drone.jpg` | 49,736 | — |
| `placeholders/event.jpg` | 82,159 | yes — `events/event-gnss-training.jpg` |
| `placeholders/firm.jpg` | 106,609 | yes — `firms/firm-thames-ground.jpg` |
| `placeholders/professional.jpg` | 30,928 | yes — `professionals/tendai-moyo.jpg` |
| `professionals/amara-okonkwo.jpg` | 28,035 | — |
| `professionals/anna-de-klerk.jpg` | 42,517 | — |
| `professionals/chiedza-ncube.jpg` | 27,223 | — |
| `professionals/grace-wanjiru.jpg` | 39,868 | — |
| `professionals/james-whitfield.jpg` | 21,958 | — |
| `professionals/kofi-mensah.jpg` | 61,712 | — |
| `professionals/pieter-van-der-merwe.jpg` | 49,598 | — |
| `professionals/rui-almeida.jpg` | 31,392 | — |
| `professionals/sarah-kimani.jpg` | 58,659 | — |
| `professionals/tendai-moyo.jpg` | 30,928 | yes — `placeholders/professional.jpg` |

**Why dead:** `git grep -n -I -F '<basename>' -- .` → **0 hits** for every basename above; none appears in `ATTRIBUTIONS.json` (verified by parsing its 36 `target` values); no directory-prefix reference exists.

**Risk if deleted:** the app renders no broken image — nothing requests them. Two caveats worth knowing: (a) they are real CC-licensed Wikimedia photos whose provenance is *not* recorded anywhere, so removal loses any chance of attribution-compliant reuse; (b) the `professionals/` portraits look like seed data for a person-directory feature that may not exist yet — if the market UI is about to grow a "professionals" surface, these are the intended images. If that is planned, move this sublist to *needs a decision*.

### 1d. Transport placeholders — 5 files, 795,683 bytes

Root: `apps/web/public/images/transport/placeholders/`

| Path | Bytes | Why dead |
|---|---:|---|
| `bakkie-4x4.jpg` | 281,870 | `git grep -n -I -F 'images/transport' -- .` → **0 hits**; `crew-van`, `executive-suv`, `heavy-truck`, `rapid-runner` all **0 hits** |
| `crew-van.jpg` | 121,713 | same |
| `executive-suv.jpg` | 104,035 | same |
| `heavy-truck.jpg` | 157,780 | same |
| `rapid-runner.jpg` | 130,285 | same |

**Note the near-miss:** `git grep -F 'bakkie'` returns **2 hits**, both in `supabase/migrations/20261104120000_transport_network.sql:588,1411` — a vehicle *class* in seed SQL (`'Bakkie', 'SPC 4003', 'Single-cab bakkie with a canopy'`), not this image. There is no attribution file for `images/transport/` at all (`git ls-files apps/web/public/images/transport` lists exactly these five jpgs).

**Risk if deleted:** low. The transport tables exist in migrations, so a transport UI is plausible; if one lands, these five placeholders are its intended imagery. This is the weakest of the four safe groups.

---

## 2. Needs a decision — 38 files, 4,685,601 bytes

### 2a. Referenced only by the licence ledger — 26 files, 4,458,034 bytes

These are listed, by exact path, in `apps/web/public/images/market/ATTRIBUTIONS.json` — but the ledger file itself is referenced by **nothing** (`git grep -n -I 'ATTRIBUTIONS' -- .` → 0 hits). So the chain is: image → data file → nothing.

Each has an entry carrying the Commons file, author, licence and sha `target`. Deleting an image therefore **requires editing `ATTRIBUTIONS.json` in the same change**, or the ledger acquires dangling `target` values. That coordinated edit, plus the CC BY-SA attribution obligation, is why these are not "safe".

Root: `apps/web/public/images/market/`

| Path (relative) | Bytes | Path (relative) | Bytes |
|---|---:|---|---:|
| `equipment/accessory-prism.jpg` | 95,504 | `equipment/total-station-leica.jpg` | 190,474 |
| `equipment/accessory-rod.jpg` | 87,745 | `equipment/total-station-topcon.jpg` | 92,038 |
| `equipment/accessory-tribrach.jpg` | 143,116 | `equipment/total-station-trimble.jpg` | 142,107 |
| `equipment/accessory-tripod.jpg` | 338,413 | `events/event-calibration-clinic.jpg` | 253,879 |
| `equipment/drone-dji-matrice.jpg` | 237,098 | `events/event-hydrography.jpg` | 89,937 |
| `equipment/echo-sounder.jpg` | 124,607 | `firms/firm-harare-geomatics.jpg` | 151,806 |
| `equipment/gnss-antenna-leica.jpg` | 127,379 | `jobs/hydrographic-survey.jpg` | 223,834 |
| `equipment/gnss-emlid-reach.jpg` | 183,646 | `jobs/mine-survey.jpg` | 187,564 |
| `equipment/laser-scanner-faro.jpg` | 128,681 | `placeholders/accessory.jpg` | 95,504 |
| `equipment/laser-scanner-trimble.jpg` | 161,382 | `placeholders/controller.jpg` | 140,575 |
| — | — | `placeholders/digital-level.jpg` | 122,749 |
| — | — | `placeholders/gnss-receiver.jpg` | 251,413 |
| — | — | `placeholders/job.jpg` | 448,122 |
| — | — | `placeholders/laser-scanner.jpg` | 161,382 |
| — | — | `placeholders/service.jpg` | 116,948 |
| — | — | `placeholders/total-station.jpg` | 162,131 |

**Evidence:** `git grep -n -I -F '<basename>' -- .` returns exactly one file, `ATTRIBUTIONS.json`; none is named in `surveyPhotos.ts`. **Risk:** deleting without the ledger edit leaves stale provenance; deleting with it loses attribution for real CC BY-SA photos. Note `placeholders/job.jpg` (448,122) is byte-identical to `jobs/survey-assistant.jpg`, which *is* used — so this group's cheapest win is to drop the duplicate placeholder and its entry together.

### 2b. Eight unreferenced desktop icons — 197,488 bytes, one command to regenerate

The whole `apps/desktop/src-tauri/icons/` set is **generated**: `apps/desktop/package.json:11` → `"icon": "tauri icon ../web/public/logo.png"`, and `apps/desktop/README.md:203` → `icons/  Generated from apps/web/public/logo.png`.

Nine are named by build config and are KEEP: `tauri.conf.json:41-47` lists `32x32.png`, `128x128.png`, `128x128@2x.png`, `icon.icns`, `icon.ico`; `msix/build-msix.ps1:53` plus `msix/AppxManifest.xml:27,59,60` use `StoreLogo.png`, `Square44x44Logo.png`, `Square150x150Logo.png`, `Square310x310Logo.png`. These eight are named **nowhere**:

| Path | Bytes | Named in a config? |
|---|---:|---|
| `apps/desktop/src-tauri/icons/icon.png` | 106,637 | **no** — `tauri.conf.json` omits it (it lists `icon.icns`/`icon.ico`, not `icon.png`) |
| `apps/desktop/src-tauri/icons/Square284x284Logo.png` | 45,879 | no |
| `apps/desktop/src-tauri/icons/Square142x142Logo.png` | 15,897 | no |
| `apps/desktop/src-tauri/icons/Square107x107Logo.png` | 10,032 | no |
| `apps/desktop/src-tauri/icons/Square89x89Logo.png` | 7,572 | no |
| `apps/desktop/src-tauri/icons/Square71x71Logo.png` | 5,361 | no |
| `apps/desktop/src-tauri/icons/64x64.png` | 4,466 | no |
| `apps/desktop/src-tauri/icons/Square30x30Logo.png` | 1,644 | no |

**Why decision, not safe:** standard `tauri icon` output, committed by convention. No workflow regenerates them (`grep -rn 'tauri icon|msix|icons/' .github/workflows/` → 0 hits), so if a future packaging step expects `icons/icon.png`, deleting it breaks a build nobody would notice until release. They regenerate in seconds with `cd apps/desktop && npm run icon` — but that also rewrites the nine KEEP icons. **Risk:** low-to-moderate; `icon.png` is the only one I would hesitate over, since Tauri tooling treats it as the canonical source in some configurations.

### 2c. Brand assets present but not wired — 4 files, 30,079 bytes

| Path | Bytes | Finding | Risk if deleted |
|---|---:|---|---|
| `apps/web/public/pesepay-logo.svg` | 7,300 | `git grep -n -I -i 'pesepay-logo' -- .` returns **only the file's own `id="pesepay-logo"` attribute** (and it is absent from the harness copy's consumers). Yet PesePay is an actively used provider: `BillingPage.tsx:49-55` imports `initiatePesepayCheckout`, `getPesepayWallet` | Moderate. The billing UI is real and live (`PaymentSource = "crypto" \| "pesepay"`), so this logo is plausibly *about to* be used. No code path renders it today |
| `apps/web/.tour-harness/public/pesepay-logo.svg` | 7,300 | Byte-identical copy in the harness `publicDir`; unnecessary because the app never requests `/pesepay-logo.svg` | Low, if the production one stays |
| `apps/web/public/solanaLogo.svg` | 6,165 | Its only mention is a **comment**: `SolanaLogos.tsx:53` *"Full official Solana Logo (mark + wordmark) from solanaLogo.svg."* The component inlines the SVG paths instead (`viewBox="0 0 646 96"`), so the file is never loaded | Low functionally; moderate as provenance — it is the source the inline paths were traced from. Note `solanaLogoMark.svg` (the mark) *is* loaded and is KEEP |
| `apps/web/.tour-harness/public/favicon.svg` | 9,314 | Byte-identical to `apps/web/public/favicon.svg`; the harness `index.html` has **no** `rel="icon"` link, so even the harness never requests it | None for screenshots — `capture.mjs` output is unaffected |

---

## 3. Kept because referenced — 58 files, 27,209,403 bytes

### 3a. The manuscript — 15 files, 5,155,723 bytes (`paper/assets/`)

**KEEP.** Exactly as stated: `paper/main.tex` references three assets, and only three.

| Path | Bytes | Referencing line |
|---|---:|---|
| `paper/assets/logo.png` | 2,603,430 | `main.tex:50` — `\includegraphics[height=2.4cm]{assets/logo.png}` |
| `paper/assets/tour-anchors.png` | 86,436 | `main.tex:964` — `\includegraphics[width=\textwidth]{assets/tour-anchors.png}` |
| `paper/assets/tour-assistant.png` | 85,242 | `main.tex:985` — `\includegraphics[width=\textwidth]{assets/tour-assistant.png}` |

The other **12 are KEEP by your instruction** — retained deliberately for the companion report on the raster engine, not proposed for deletion. The repository already documents this intent in `paper/README.md:25`:

> `| assets/*.png | Only three are referenced by the manuscript: logo.png on the front page, and tour-anchors.png plus tour-assistant.png in the walkthrough. The six eo-*.png and the six other tour-*.png files are retained, unreferenced, as material for the companion report on the raster engine — they document the pipeline that apps/engine-rs replaced and cannot be regenerated here.`

| Path | Bytes | Referenced by `main.tex`? |
|---|---:|---|
| `eo-mineral-evidence.png` | 606,491 | no — companion report |
| `eo-mineral-prospectivity.png` | 421,854 | no — companion report |
| `eo-workbench-analysis.png` | 121,889 | no — companion report |
| `eo-workbench-data.png` | 110,543 | no — companion report |
| `eo-workbench-publish.png` | 113,231 | no — companion report |
| `eo-workbench-targets.png` | 105,862 | no — companion report |
| `tour-credits.png` | 64,035 | no — companion report |
| `tour-dashboard.png` | 91,326 | no — companion report (byte-identical to `apps/web/public/images/workspace-preview.png`, which §1b deletes; the retained copy is this one) |
| `tour-files.png` | 60,136 | no — companion report |
| `tour-market-detail.png` | 381,203 | no — companion report |
| `tour-marketplace.png` | 92,155 | no — companion report |
| `tour-signin.png` | 211,890 | no — companion report |

### 3b. Related-work reading pile — 8 files, 9,429,776 bytes (`paper/related/`)

**KEEP** — each PDF is named by filename in `paper/related/README.md`, which is the reading list. Confirmed referenced, not merely "not found":

| Path | Bytes | Referencing line (`paper/related/README.md`) |
|---|---:|---|
| `mdpi-ijgi-2021-serbia-blockchain-land.pdf` | 3,056,197 | §Blockchain in land administration, row 2 |
| `bacp-lrs-2025-blockchain-ipfs-land-records.pdf` | 1,776,485 | §Blockchain…, row 4 |
| `hyperledger-fabric-eurosys2018.pdf` | 1,094,374 | §Systems / security design exemplars, row 1 |
| `fig2018-blockchain-cadastre-boundaries.pdf` | 912,587 | §Blockchain…, row 3 |
| `sigstore-usability-arxiv2025.pdf` | 725,025 | §Systems…, row 2 |
| `toolformer-arxiv2023.pdf` | 657,966 | §AI agent as operational actor, row 2 |
| `react-language-models-arxiv2022.pdf` | 633,805 | §AI agent…, row 1 |
| `jedem-2023-blockchain-land-registration-review.pdf` | 573,337 | §Blockchain…, row 1 |

`paper/README.md:26` adds that `related/` is *"not part of the deposit"*. So these are versioned reference material, not published artefacts — a **policy** question, not a cleanliness one. Per your rule ("referenced by a README → KEEP") they stay. If you ever decide a reading pile should not live in the repository, this is the single largest block at **8.99 MB**, and it is pure `.pdf` with no build dependency. That decision is yours, not this manifest's.

### 3c. Web public assets — 7 files, 2,665,567 bytes

| Path | Bytes | Referencing line |
|---|---:|---|
| `logo.png` | 2,603,430 | `public/manifest.json:18` (`"src": "logo.png"`); `src/lib/printDocument.ts:245` (`/logo.png` in print header); **and** `apps/desktop/package.json:11` — `"icon": "tauri icon ../web/public/logo.png"`, i.e. the master source for all 17 desktop icons (`apps/desktop/README.md:203`). Byte-identical to `paper/assets/logo.png`, but both copies are load-bearing: one is the build source, the other the manuscript figure |
| `email-logo.png` | 11,965 | 14 Supabase templates, e.g. `supabase/templates/confirmation.html:18`, `magic_link.html`, `recovery.html`, `invite.html` — all `<img src="https://sitesurveyor.tech/email-logo.png">`; plus `AUTHENTICATION.md:169`. Served over HTTP, so it must stay in `public/` |
| `logo.svg` | 15,427 | `index.html:5` (`rel="icon"`), `public/manifest.json:12`, `BrandMark.tsx:28`, `AuthShell.tsx:61`, `app-sidebar.tsx`, `lib/seo/meta.ts`, `styles/brand.css`, `README.md:2` |
| `og/site.jpg` | 26,549 | `src/lib/seo/routes.ts:36` — `DEFAULT_SHARE_IMAGE = "/og/site.jpg"`; `scripts/generate-seo.mjs:90,167,168`; `hooks/usePageMeta.test.tsx:56` |
| `metamask.svg` | 4,721 | `WalletMethodsCard.tsx:69`; `BillingPage.tsx:124` |
| `solflare.svg` | 981 | `WalletMethodsCard.tsx:63,169`; `BillingPage.tsx:126` |
| `solanaLogoMark.svg` | 2,494 | `WalletMethodsCard.tsx:57`; `BillingPage.tsx:128`; `WalletMethodsCard.test.tsx:14` (a test asserts it) |
| `solanaLogo.svg` | — | **not here** — see §2c, comment-only |
| transport/`*` | — | **not here** — see §1d |

### 3d. Production `src/` asset — 1 file, 261,771 bytes

| Path | Bytes | Referencing line |
|---|---:|---|
| `apps/web/src/components/auth/blocks.svg` | 261,771 | `BlocksAnimation.tsx:1` — `import blocksSvg from "./blocks.svg?raw";` (a real ES import, `?raw` inlined) |

This is the only media file outside the six asset directories; it is imported, not served.

### 3e. Desktop icons named by build config — 9 files, 844,192 bytes

| Path | Bytes | Referencing line |
|---|---:|---|
| `icon.icns` | 660,093 | `tauri.conf.json:41-47` |
| `icon.png` | — | **decision, §2b** |
| `icon.ico` | 54,157 | `tauri.conf.json:46` |
| `Square310x310Logo.png` | 51,915 | `msix/build-msix.ps1:53` |
| `Square284x284Logo.png` | — | **decision, §2b** |
| `Square150x150Logo.png` | 17,298 | `msix/AppxManifest.xml:59`; `build-msix.ps1:53` |
| `Square142x142Logo.png` | — | **decision, §2b** |
| `Square107x107Logo.png` | — | **decision, §2b** |
| `Square89x89Logo.png` | — | **decision, §2b** |
| `Square71x71Logo.png` | — | **decision, §2b** |
| `Square44x44Logo.png` | 2,705 | `msix/AppxManifest.xml:60`; `build-msix.ps1:53` |
| `Square30x30Logo.png` | — | **decision, §2b** |
| `StoreLogo.png` | 3,198 | `msix/AppxManifest.xml:27`; `build-msix.ps1:53` |
| `128x128@2x.png` | 39,569 | `tauri.conf.json:44` |
| `128x128.png` | 13,467 | `tauri.conf.json:43` |
| `64x64.png` | — | **decision, §2b** |
| `32x32.png` | 1,790 | `tauri.conf.json:42` |

### 3f. `surveyPhotos.ts` hero photographs — 10 files (`images/market/`)

**KEEP** — all ten appear as literal `src` values in `apps/web/src/lib/content/surveyPhotos.ts`.

`jobs/survey-assistant.jpg` 448,122 · `equipment/calibration-service.jpg` 116,948 · `jobs/laser-scan-tech.jpg` 132,814 · `equipment/gnss-receiver-trimble.jpg` 251,413 · `jobs/cadastral-survey.jpg` 284,037 · `jobs/rail-setting-out.jpg` 108,055 · `equipment/drone-wingtra-vtol.jpg` 165,429 · `equipment/digital-level-sokkia.jpg` 210,961 · `equipment/blockchain-ledger-wallet.jpg` 159,311 · `equipment/blockchain-wallet-signing.jpg` 358,747

### 3g. Tour-harness assets — 7 files, 1,058,445 bytes (`apps/web/.tour-harness/public/`)

**KEEP, but for an indirect reason — read this before deleting.** `apps/web/.tour-harness/vite.config.ts:19` sets `root: here` and **never overrides `publicDir`**, so Vite defaults to `<root>/public` = `apps/web/.tour-harness/public/`. The harness therefore serves its *own* copies of the absolute URLs the app hardcodes. Delete them and the harness build still succeeds, but the logo/wallet branding vanishes from the screenshots that `capture.mjs` writes back into `paper/assets/tour-*.png`. This is a **config-glob-style reference**, so these are KEEP and not duplicates to prune.

| Path | Bytes | Why it is needed |
|---|---:|---|
| `public/logo.svg` | 15,427 | app requests `/logo.svg` → served from harness `publicDir` |
| `public/metamask.svg` | 4,721 | `WalletMethodsCard.tsx:69`, `BillingPage.tsx:124` |
| `public/solflare.svg` | 981 | `WalletMethodsCard.tsx:63,169`, `BillingPage.tsx:126` |
| `public/solanaLogoMark.svg` | 2,494 | `WalletMethodsCard.tsx:57`, `BillingPage.tsx:128` |
| `public/fixtures/media/total-station.jpg` | 183,123 | `fixtures.ts:222` — `photos: ['/fixtures/media/total-station.jpg']` |
| `public/fixtures/media/gnss-rover.jpg` | 338,495 | `fixtures.ts:223` |
| `public/fixtures/media/uav.jpg` | 513,204 | `fixtures.ts:224` |

(`public/favicon.svg` and `public/pesepay-logo.svg` are **not** kept — see §2c.)

### 3h. The served preprint — 1 file

| Path | Bytes | Referencing line |
|---|---:|---|
| `apps/web/public/paper/sitesurveyor-preprint.pdf` | 5,558,092 | `.github/workflows/zenodo.yml:121-122`; `paper/README.md:56-59` — **KEEP the path, refresh the bytes.** See §0 |

---

## 4. True duplicates (sha256) — 16 groups

Hashed by content, not by name. 32 files carry 16 distinct payloads; each group below is one redundant copy. "Prune target" names the copy that no reference needs.

| # | Payload (sha256, first 8) | Files | Action |
|---|---|---|---|
| 1 | `02090ebf` | `apps/web/public/solflare.svg` = `apps/web/.tour-harness/public/solflare.svg` | both needed (prod + harness) |
| 2 | `130ed32f` | `public/solanaLogoMark.svg` = `.tour-harness/public/solanaLogoMark.svg` | both needed |
| 3 | `40bd98e6` | `market/events/event-gnss-training.jpg` = `market/placeholders/event.jpg` | **both safe** (§1c) |
| 4 | `40daeff5` | `public/pesepay-logo.svg` = `.tour-harness/public/pesepay-logo.svg` | both decision (§2c) |
| 5 | `47a09334` | `public/logo.svg` = `.tour-harness/public/logo.svg` | both needed |
| 6 | `52d86cde` | `market/firms/firm-thames-ground.jpg` = `market/placeholders/firm.jpg` | **both safe** (§1c) |
| 7 | `63d33c34` | `apps/web/public/images/workspace-preview.png` = `paper/assets/tour-dashboard.png` | **prune the web copy** (§1b); paper copy is retained |
| 8 | `737fda71` | `market/equipment/laser-scanner-trimble.jpg` = `market/placeholders/laser-scanner.jpg` | both decision (§2a) |
| 9 | `7cafbff9` | `market/equipment/accessory-prism.jpg` = `market/placeholders/accessory.jpg` | both decision (§2a) |
| 10 | `82ab43ea` | `public/favicon.svg` = `.tour-harness/public/favicon.svg` | **both unreferenced** (§1b + §2c) |
| 11 | `b9308c61` | `market/jobs/survey-assistant.jpg` = `market/placeholders/job.jpg` | record image KEEP; **placeholder is decision** (§2a) — cheapest single prune in the ledger group |
| 12 | `bbf8dacc` | `public/metamask.svg` = `.tour-harness/public/metamask.svg` | both needed |
| 13 | `c27bea34` | `market/equipment/gnss-receiver-trimble.jpg` = `market/placeholders/gnss-receiver.jpg` | record KEEP; placeholder decision |
| 14 | `cbfa1130` | `market/placeholders/professional.jpg` = `market/professionals/tendai-moyo.jpg` | **both safe** (§1c) |
| 15 | `d1e5e7f2` | `market/equipment/calibration-service.jpg` = `market/placeholders/service.jpg` | record KEEP; placeholder decision |
| 16 | `ef87861a` | `apps/web/public/logo.png` = `paper/assets/logo.png` | **keep both** — build source for 17 desktop icons *and* the manuscript front-page figure |

Same-name-different-content cases that are *not* duplicates, checked so they are not mistaken for dead weight: `logo.svg` (15,427) vs `logo.png` (2,603,430) are different formats by design; `apps/web/.tour-harness/public/fixtures/media/total-station.jpg` (183,123) is a *different photograph* from `market/equipment/total-station-trimble.jpg` (142,107) despite the shared stem.

---

## 5. Assets over 1 MB — and why deletion will not reclaim them

The safe list contains **no** file over 1 MB; its largest is 281,870 bytes. The six tracked media files above 1 MB are all KEEP:

| Path | Bytes | Status |
|---|---:|---|
| `apps/web/public/paper/sitesurveyor-preprint.pdf` | 5,558,092 | KEEP — refresh (§0) |
| `paper/related/mdpi-ijgi-2021-serbia-blockchain-land.pdf` | 3,056,197 | KEEP — README |
| `apps/web/public/logo.png` | 2,603,430 | KEEP — Tauri icon source |
| `paper/assets/logo.png` | 2,603,430 | KEEP — `main.tex:50` |
| `paper/related/bacp-lrs-2025-blockchain-ipfs-land-records.pdf` | 1,776,485 | KEEP — README |
| `paper/related/hyperledger-fabric-eurosys2018.pdf` | 1,094,374 | KEEP — README |

### Git history keeps every byte

Deleting a tracked file removes it from the tip only. Its blobs stay reachable from history and stay in the packfile. Measured on this repository:

| Measure | Value |
|---|---|
| Tracked media now (130 files) | 34,327,678 bytes (**32.74 MB**) |
| Media bytes reachable across all history | 61,148,823 bytes (**58.32 MB**) |
| Distinct blobs of the served preprint PDF | **4**, totalling **22,200,684 bytes (21.17 MB)** |
| Media paths in history but absent from the working tree | **10** |

That last row is the proof by example — these were deleted from the tip at some point and are still in `.git`:

```
apps/web/public/python-logo.svg
apps/web/public/images/market/equipment/accessory-tablet-bracket.jpg
apps/web/public/images/market/equipment/controller-leica-cs20.jpg
apps/web/public/images/market/events/event-cpd-seminar.jpg
apps/web/public/images/market/events/event-laser-scanning.jpg
store/box-art-1080x1080.png        store/box-art-2160x2160.png     (727,193 bytes)
store/poster-art-1440x2160.png     store/poster-art-720x1080.png
store/store-logo-300x300.png
```

`.git` is **126 MB**. Consequences for your plan:

- Deleting the 2.32 MB safe list shrinks the **working tree**, not the repository. `.git` stays ~126 MB.
- The single biggest history liability is the **served PDF, re-committed 4 times = 21.17 MB** (`9c3e854`, `28b4ec0`, `d754c28`, `33586e8`). PDFs are already-compressed streams, so git stores each version nearly whole — that is ~21 MB of the 126 MB, and it grows by ~5.5 MB **per corrected upload**. The lesson reinforces §0: refresh it rarely, and prefer compiling in CI so a rebuilt PDF never enters history again.
- Reclaiming anything requires a history rewrite (`git filter-repo` / BFG) plus a force-push, which breaks every clone and every commit SHA — and would break the `CITATION.cff`/Zenodo links. Out of scope here; flagged so the byte figures are not mistaken for savings.

---

## 6. Surprises

1. **The committed PDF is a different paper, not an older draft of this one.** 25 pages vs 16, and it still contains `9 Earth-observation engine` with 9.1–9.4 — the section `f200bec` ("the engine the paper described is not the one that ships") exists to remove. Every `v*` tag currently republishes it to Zenodo as a new version. `paper/README.md` predicted this outcome word for word; `paper/.gitignore` bans the file one directory over. The policy and the practice diverged by exactly one directory.

2. **`paper/related/README.md` lists a PDF that is not in the repository.** Row 5 of the first table is `cadastre-smart-contracts-vision-2018.pdf` (Martyn, Baltic Surveying 8, 2018), but `git ls-files paper/related` has 8 PDFs and that is not one of them. The reverse of a deletion candidate — a dangling reference in a reading list. Same file also claims "No related-work section ... none of the five cadastral papers above is cited yet", while `main.tex` now has `2 Related work` and the last commit is *"five reviews, one table, verified references"*; those gap notes are stale.

3. **A licence ledger that nothing reads.** `apps/web/public/images/market/ATTRIBUTIONS.json` carries 36 full provenance records (Commons file, author, licence, `sha256`, dimensions) and is referenced by **no** code, script or README. It is the only thing keeping 26 CC BY-SA images from being untraceable. Worth wiring into a build check, or it will rot — and it is the reason a quarter of the "unused" images are not safely deletable.

4. **A PNG in the paper assets is the same file as a marketing screenshot.** `workspace-preview.png` and `tour-dashboard.png` share a blob. The database-free tour harness renders the "dashboard as a day plan" shot, and the marketing copy was taken from it — so the redundant copy is the one in `public/`, not the one in the manuscript folder.

5. **The tour harness has a second, invisible copy of the brand assets, and it is load-bearing.** `root: here` with no `publicDir` override means Vite serves `apps/web/.tour-harness/public`. A tidy-up that "removed duplicated SVGs" would silently strip the logo and wallet marks from every regenerated `paper/assets/tour-*.png` — a break with no build error and no failing test.

6. **`file(1)` calls a TypeScript file binary.** `supabase/functions/_shared/fileDigest.ts` contains one stray NUL byte (14,426 bytes, 14,425 after stripping NULs), so it classifies as `application/octet-stream` and will look binary to `git diff`, `git grep` and most tooling. Harmless today, but it is exactly the kind of thing that makes a future grep-based audit silently skip the file — including this one; I verified it by hand rather than trusting the classifier.

7. **Zero fonts, zero archives.** Despite `public/` being 16.50 MB, every font on the site comes from `fonts.googleapis.com` (`index.html` preconnects to it), and no `.zip`/`.tar` is tracked — `paper-source.zip` exists only as a `/paper-source.zip` `.gitignore` entry. The fonts are a network dependency, not a repository blob.

8. **`git grep` counts a comment as a reference.** `solanaLogo.svg` looks referenced until you read `SolanaLogos.tsx:53` and see it is prose describing where the inlined paths came from. Both it and `pesepay-logo.svg` are brand assets that the app genuinely does not load — and `pesepay-logo.svg` is missing from a billing page that does import `initiatePesepayCheckout`.

---

## Applying this

Safe list, 34 files, 2,432,674 bytes:

```bash
cd sitesurveyor-framework
git rm apps/web/src/assets/react.svg apps/web/src/assets/vite.svg apps/web/src/assets/hero.png \
       apps/web/public/icons.svg apps/web/public/favicon.svg apps/web/public/SiteSurveyor.ico \
       apps/web/public/images/workspace-preview.png \
       apps/web/public/images/transport/placeholders/{bakkie-4x4,crew-van,executive-suv,heavy-truck,rapid-runner}.jpg \
       apps/web/public/images/market/professionals/*.jpg \
       apps/web/public/images/market/placeholders/{drone,event,firm,professional}.jpg \
       apps/web/public/images/market/{equipment/digital-level-precision,equipment/drone-autel-evo,events/event-drone-mapping,events/event-gnss-training,firms/firm-cape-town-aero,firms/firm-nairobi-survey,firms/firm-thames-ground,jobs/gis-utility}.jpg
```

Verify nothing new appeared in the meantime. Write the safe basenames out, then grep; this must print nothing:

```bash
cat > /tmp/safe-basenames.txt <<'EOF'
react.svg
vite.svg
hero.png
icons.svg
favicon.svg
SiteSurveyor.ico
workspace-preview.png
bakkie-4x4.jpg
crew-van.jpg
executive-suv.jpg
heavy-truck.jpg
rapid-runner.jpg
digital-level-precision.jpg
drone-autel-evo.jpg
event-drone-mapping.jpg
event-gnss-training.jpg
firm-cape-town-aero.jpg
firm-nairobi-survey.jpg
firm-thames-ground.jpg
gis-utility.jpg
drone.jpg
event.jpg
firm.jpg
professional.jpg
amara-okonkwo.jpg
anna-de-klerk.jpg
chiedza-ncube.jpg
grace-wanjiru.jpg
james-whitfield.jpg
kofi-mensah.jpg
pieter-van-der-merwe.jpg
rui-almeida.jpg
sarah-kimani.jpg
tendai-moyo.jpg
EOF
git grep -n -I -F -f /tmp/safe-basenames.txt -- . ':!cleanup'
```

If that prints anything, read it before deleting — it is a new reference since this audit.

Then `npm run build --workspace apps/web` and `cd apps/web/.tour-harness && npx vite build` — the harness build is the one that would catch a mistake in §3g.

**Not in this manifest, because it is not the file to delete:** refresh `apps/web/public/paper/sitesurveyor-preprint.pdf` from a current `paper/main.pdf` before the next tag (§0).
