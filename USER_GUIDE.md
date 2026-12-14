# SiteSurveyor user guide

**Plan the work. Execute the survey. Preserve the evidence. Settle the job.**

This guide covers the implemented app, in a browser and in the desktop shell. Personal and business
workspaces expose slightly different navigation; platform operators see additional administration
views. The desktop shell is a Tauri (Rust) window over the same web app, and it adds the one screen
a browser does not have: the Sandbox, whose engine runs in a Docker container on your own machine.

> **Private by default.** Original files stay in Supabase Storage. Hash-only anchoring writes only the
> attachment ID and SHA-256 digest to Solana. Full-file anchoring is a separate per-file choice and
> also keeps the file off-chain.

## 1. Getting started

**Personal** — an independent surveyor: own work, finances, files, contacts. **Business** — a firm:
quotes, projects, dispatch, staff, assets, billing. **Platform operator** — platform-level users,
workspaces, activity and audit; not needed for surveying work.

**Sign in with a wallet.** Choose the wallet flow your device offers, review the Sign In With Solana
message, and sign. A signature proves control of the wallet; it is not a payment. Complete the profile
and finish-setup steps, then confirm you landed in the intended workspace. Desktop is built around
Phantom; mobile supports Solflare hand-off. Never share a seed phrase to sign in — sign-in asks for a
signature, never a recovery phrase.

Development deployments use **Solana devnet**: devnet SOL and USDC have no monetary value and devnet
anchors are not production evidence. Check the network in the app and in your wallet before approving.

## 2. The workflow

**1. Plan and price.** Create a contact for the client, prepare a quote with line items, rates, taxes
and notes, create a project to group the record, drawings, files and settings, review the dashboard,
and identify required assets and crew. The AI can help create allowed records — check names, dates,
quantities, rates and coordinates before relying on the result.

**2. Prepare and execute.** Dispatch and Schedule organise jobs, dates, assignments and job events.
Projects hold drawings and CAD content. Team Chat and Notifications keep coordination beside the work.
Time & Expenses record effort; Assets track instruments with calibration and maintenance records.

Instrument calibration, field notes and QA flags are **coming soon** in the project tool area — use the
implemented asset and project records instead.

**3. Keep evidence with the work.** In File Manager you can upload, organise, preview, download,
version, restore or permanently delete according to your permissions. For sensitive material: use
private workspace storage, link the file to its project or job, keep names and descriptions free of
needless confidential detail, run **Verify integrity** to confirm the bytes still match the recorded
SHA-256, and preserve versions per your firm's retention policy. An integrity check detects change
relative to the hash; it does not certify that the survey is correct.

**4. Anchor a hash on Solana.** Connect the wallet you want as the anchor signer with enough SOL on the
selected cluster for the fee. In File Manager open the menu on a file that has a recorded hash, choose
**Anchor hash on Solana**, review the file, network, shortened hash and estimated fee, approve in the
wallet, and wait for confirmation — the attachment tracks pending, anchored or failed plus the
signature. The Memo is `ssv1:<attachment-id>:sha256:<file-digest>`.

Anchoring proves that wallet signed that ID and digest and the cluster confirmed it. It does not prove
authorship, land ownership, coordinate accuracy or legal sufficiency. Never put client names,
coordinates, legal descriptions or secrets in a custom memo.

**Optional full-file anchoring.** Pick **Full file** instead of **Hash only** in the same dialog and
supply a passphrase (the dialog shows the minimum length), review the chunk plan (256 KiB per chunk)
and fee, then approve one Memo transaction. Each chunk is encrypted with a fresh AES-256-GCM key
wrapped under your passphrase, and the chunks plus `manifest.json` are stored privately in workspace
storage. Solana receives one transaction with the file digest, manifest digest and chunk count — not
per-chunk digests and not the bytes. The chunk copies are only as recoverable as your passphrase:
there is no reset and no recovery service, and losing it leaves the original file and the chain record
intact but the copies unrebuildable. Verification downloads, decrypts, re-hashes each chunk against
the manifest and reassembles before offering the file. Anchors created before encryption existed are
labelled **unencrypted (legacy)**. Deleting a record removes private copies only; the Memo stays.

**Earth Observation.** A session is tied to a workspace job: enter the target coordinate and the
observation extent (AOI) — those two inputs measure the ground the survey covers — pick the survey
type and launch. Surveying is free: no credits are charged, however many surveys you run.

The engine behind the Sandbox is `apps/engine-rs`, a Rust service. **It runs on a desktop install
and nowhere else**: the shell starts it in a local Docker container on your own machine, so the
desktop app needs Docker installed and running. The web app keeps this survey form and the run
record; there is no hosted engine behind it, and nothing executes a guided run filed there — the
guided mineral screening, sensitivity reads and map-sheet export described below are still not
ported. The desktop engine answers the catalogue (sources, presets, constraints, the four weight
sets), moves the AOI, indexes and measures the workspace's GeoTIFFs from their own georeferencing,
keeps the settings a project saved, records field outcomes, fetches coverages (DE Africa WCS with
the operator's sandbox token when one is saved, otherwise the public STAC fallback for DEM,
landcover and Sentinel-2), tiles layers onto the map, scores prepared 0–1 rasters with the
per-category weighted overlays, and writes a summary dossier. A guided survey filed from the web
form is still not scored by anything. When the pipeline returns, a mineral run screens
nine deposit styles (gold, iron ore, nickel and PGM, chromium, copper-zinc-lead, lithium pegmatite,
manganese, bauxite, REE) and lists what this sensor set cannot screen (kimberlite diamonds, coal,
gemstones) rather than scoring them, and a system is only **indicated** when its top decile clears the
moderate band and the index varies across the area. No commodity result is a grade, tonnage or
economic assessment.

**Choosing inputs and exclusions.** The survey form's data choices (elevation model, land-cover
edition, optical source and composite year/season) are recorded on the run. You can also tick
hard exclusions per category (for example open water or floodway): excluded cells score as
no-data rather than merely scoring low. Scores are **relative to the survey area**: a 70 in one
AOI is not comparable with a 70 in another, and every result carries a sensitivity read (how far
the ranking moves if each weight is perturbed ±50%). Treat low-stability rankings as indicative
only.

**Sandbox.** **Open Sandbox** is a desktop-app button: the engine it opens runs in a container on
that machine, so a browser is never offered one. There is no engine URL to type either — the shell
starts the container, picks a loopback port and generates the shared secret the page presents. The
sandbox is deliberately category-free — it opens on a blank canvas with no preset survey type, so you
start afresh; guided categories (water, minerals, soil, hazard, with their weights and exclusions)
belong to the guided Earth Observation flow above. The Sandbox itself does the workspace side
in full: the engine's folders, layer upload, the layer index with a band picker and real
min/max/mean/std and histograms, fetched coverages draped on the map from their own
georeferencing, click-to-identify, per-category weighted overlays over prepared rasters, Rust
scripts (single-file or the seeded Cargo project), geodetic reads, and a summary dossier — all
gated on the engine's advertised capabilities, so an older engine build disables what it does
not serve. Your session (place, sources, styles, vectors) auto-saves and restores on
reopen; **New** in the header resets to a blank canvas, and the save/load buttons export/import it as
a `.sandbox.json` file.

**Field validation.** After fieldwork, record what you found: in the sandbox, the ✓/✗ buttons on a
candidate row record a hit/miss, and the engine's `/outcomes` route aggregates them. The run view
adds a confusion matrix from ground-truth points (`lng,lat,category[,label]`, one per line) against
the detected targets, but that needs a completed run, and runs do not complete on this engine yet.
Until enough outcomes exist for a category, its status honestly reads not validated against field
measurements.

**5. Invoice and settle.** Confirm delivered work, time, expenses and quote details, then create or
review the invoice. In Billing & Payments pick the rail: **Solana USDC** (verify cluster, recipient,
amount, mint and wallet prompt, and keep the signature) or **Card & mobile money** (a prepaid USD
balance funded by card or mobile money; sandbox in development, not live payment processing). Reconcile the invoice against the confirmed transaction
or provider result. A wallet signature, a pending payment or a sandbox reference is not proof of
settlement.

## 3. SiteSurveyor AI

The assistant streams responses and calls allowlisted tools against real workspace data. Useful
requests: summarise open quotes and overdue invoices; show upcoming jobs and flag missing assignments;
create a contact and confirm the saved record; prepare a quote and read back the total; list CAD layers
and count points by layer; inspect a CAD entity's recorded properties.

It can query allowlisted project, financial, scheduling, asset and CAD data; count and
summarise from returned results rather than inventing numbers; create and update allowlisted records
with read-back verification; schedule work through jobs and job events; inspect CAD layers and
entities; and retain history, rolling summaries and selected memory.

Creates and updates may execute immediately — be explicit about the target record and the change.
Permanent deletes need confirmation, so prefer archiving. CAD drafting commands are not available:
the assistant reads drawings but no screen executes commands against one. Always verify coordinates,
datums, units, totals, dates and record IDs; AI output is not a substitute for a licensed surveyor or
independent QA. Prompts and tool context go to the configured AI provider — check your client contract
before submitting restricted information.

## 4. Geodetic data

Some survey sources are **geodetic**: satellites that measure the shape, gravity and water height of
the Earth instead of taking pictures. They appear in the app under "Geodetic data", are listed in the
survey report as satellite measurements, and every reading says which datum it is in. Nothing in that
section is imagery, and nothing there is a site measurement either: a gravity model at ~60 km and a
GRACE-FO mascon at ~300 km describe a region, not a contact.

Heights need one datum to be comparable. ICESat-2 measures above the WGS84 ellipsoid while
Copernicus DEM measures above the EGM2008 geoid — about 25 m apart over Zimbabwe — so the engine
removes the geoid undulation before comparing and records what it removed and where it came from.
With no geoid grid provisioned it estimates the offset from the AOI itself and labels the reading
`aoi-median`; a difference too large to be a geoid is called a data disagreement instead of being
quietly absorbed.

Provision the geodetic inputs once, under the engine's state directory,
`ENGINE_STATE_DIR/data/external/` — in the desktop app, that is the state folder the shell mounts at
`/state`:

* `geoid_undulation.tif` — geoid undulation N in metres (EGM2008/GOCO06s export from ICGEM).
* `geodetic_goco06s_freeair.tif` — a free-air gravity grid (GOCO06s/WGM2012).

Two of the sources depend on someone else's service. ICESat-2 comes from SlideRule, which since v5
wants a free API key (get one at slideruleearth.io); the engine holds such credentials through its
`/settings/secrets` route, never in the browser. Copernicus DEM tiles come from the AWS open-data
mirror; the 30 m DEM is land-only, so an AOI over water reports that it has no tile instead of a
broken link.

In the Sandbox these reads run today, soft-fail style: `/geodetic` returns a labelled
not-judged reading when a credential or grid is missing instead of failing, `/timeseries`
inventories Sentinel-2 scenes per year, and `/sites` lists the strongest pixels of your latest
suitability outputs. The datum handling above is what the guided pipeline does with them once
it returns; the Sandbox panel shows each reading with its datum so the distinction stays visible.

A satellite gravity layer is written and tagged as a **modelled** field, so the gravity engine maps
it and reports it but never lets it score a prospectivity result.

## 5. Security habits

Use private storage for client evidence and share only through approved access control. Keep recovery
phrases offline and verify every signature request. Use a strong PIN for the built-in wallet and prefer
an reviewed external wallet for high-value funds. Keep devnet wallets and treasury addresses separate
from production. Restrict workspace membership and admin access. Review prompts for confidential data.
Keep originals, hashes, versions, signatures and network labels together. Maintain backups and a
retention policy outside the anchor. Read the [security model](SECURITY.md) before production use.

## 6. Offline and mobile

The app is responsive with PWA caching, offline status and cached-session handling. Live queries, AI
calls, uploads, payment confirmation and anchoring still need the network. An offline-cached screen is
never proof that a remote write or payment completed — reconnect and verify.

## 7. Troubleshooting

**Wallet sign-in does not complete** — confirm the wallet is unlocked, the browser flow is supported,
and a mobile hand-off returned to the same session. If the account is partially configured, finish the
setup form rather than creating a second identity.

**Network mismatch** — check `VITE_SOLANA_CLUSTER` and the RPC endpoint, and make sure signing and
payment use the same cluster. Do not switch to mainnet to clear a devnet warning.

**"Pay with Phantom" is unavailable** — the deployment has no Solana treasury address; the on-chain
action is hidden while `VITE_SOLANA_TREASURY_ADDRESS` is empty. Also check cluster and USDC mint.

**A file cannot be anchored** — it needs a recorded SHA-256 and a funded wallet on the selected
network. If confirmation timed out, inspect the retained signature on the correct cluster before
retrying.

**Integrity verification fails** — the bytes no longer match the digest. Stop distributing the file as
the anchored version, keep the mismatch detail, inspect version and access history, and follow your
evidence-handling procedure.

**AI chat is unavailable** — the deployment needs the `ai-chat` Edge Function or a configured gateway;
the browser holds no NVIDIA key. Admins should check server-side secrets without exposing them.

**The Sandbox will not open** — it is a desktop-app screen, and the desktop app needs Docker
installed and running: the shell starts the engine as a container and reports the Docker error it hit
rather than opening an empty window. `docker ps --filter name=sitesurveyor-engine` should list the
container while the app is open, and `docker info` should answer without a permission error. A
browser is sent back to the workspace, which is not a fault.

## 8. Terms

| Term | Meaning |
| --- | --- |
| Web3 | Wallet-based identity, transactions and proofs inside the app |
| SIWS | Sign In With Solana — authentication through a wallet-signed message |
| SHA-256 | Deterministic digest of a file's bytes; changed bytes give a different digest |
| Anchor | A wallet-signed Solana Memo carrying an attachment ID and file digest |
| Devnet | Solana's development network, without production-value assets |
| USDC | The supported SPL stablecoin for Solana payment flows |
| RLS | Supabase Row Level Security policies constraining database access |
| MCP | Model Context Protocol — optional interface exposing SiteSurveyor tools to agent runtimes |

Implementation detail: [DESIGN.md](DESIGN.md). Deployment controls: [SECURITY.md](SECURITY.md).
