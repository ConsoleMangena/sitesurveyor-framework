# Zenodo deposit metadata

The paper is published as its own Zenodo record with resource type
**Publication → Preprint**. It is deliberately separate from the software record:
the software record archives a tagged release of the code, this one archives the
manuscript, and the two are linked through related identifiers so either DOI leads
to the other.

Copy these values into the deposit form. Keep this file in sync with `main.tex`
when the paper changes; the bibliography is inline in `main.tex` (21 entries at
present, with five more queued in `paper/.fragments/refs.tex`), so there is no
separate `.bib` file to update. If the queued entries are spliced in before the
deposit, only the reference count in this file changes; the descriptions do not cite
a bibliography size.

The manuscript is now a security-engineering paper, not a geospatial one. It is
titled *Proving What Was Delivered*, 16 pages as built, with 7 figures, 8 tables and
Appendix A for the earth-observation engine. The earlier records on the same concept
DOI (v1–v6) carry the previous title and the broader scope; this file describes the
manuscript as it stands and must not be back-ported to them.

## Title

```
Proving What Was Delivered: Evidence Anchoring and Bounded Agency for Professional Service Records — Surveying as the working case, and one reference implementation
```

The version actually typeset on the front page is the title followed by the
subtitle line *Surveying as the working case, and one reference implementation*.
Paste the single line above into the form; it matches how the record title reads.

## Authors

```
Consolation Mangena (ORCID 0009-0006-2708-914X, Eineva Labs)
```

## Resource type

`Publication` → `Preprint`

## Description (abstract) — paper record

This is the description for the paper record (`10.5281/zenodo.24288094`, concept
DOI). Zenodo's description field accepts a limited subset of HTML. The block below is
the `main.tex` abstract verbatim, with one closing sentence naming Appendix A, so it
can be diffed against the manuscript in one pass. Paste it into the form.

Note that `paper/zenodo-description.html` still holds the **pre-reframing** abstract
(the pre-reframing phrasing, the Python screening worker, the counts at commit
`753d6f2`). It is out of date and must be regenerated from the block below before it
is pasted anywhere; do not cite it as the canonical copy.

```html
<p>A field survey leaves a trail: a quote, a crew schedule, observations, photographs, CAD drawings, an invoice, a payment. In most practices that trail is broken across paper field books, spreadsheets, shared drives and separate accounting software, so the deliverable handed to a client can no longer be tied to the record it came from. We built <strong>SiteSurveyor</strong> to close that gap, and this paper reports it as a security-engineering problem rather than a geospatial one: who can reach a record, what a third party can verify about a file once it leaves, and how much a model may do to the record unattended.</p><p>The system is an open-source reference architecture, released as a multi-tenant workspace where projects, jobs, quotes, invoices, evidence and payments share one PostgreSQL database guarded by row-level security. Confidential files stay off-chain. Solana is used only where the database cannot give the guarantee on its own: wallet sign-in, stablecoin settlement, and wallet-signed SHA-256 digests that let a third party confirm a file is byte-identical to the one anchored, without seeing its contents. Every anchoring attempt, success or failure, lands in an append-only ledger that database triggers protect from edits. An AI assistant works the same records through a typed, allowlisted tool surface, reads back what it wrote, and asks before deleting anything.</p><p>This paper gives the design, maps the cybersecurity risks of surveying practice onto the controls that answer them, states plainly what an anchored digest does not prove, and lists the automated checks (1,392 TypeScript tests, 173 edge-function test cases, 272 engine tests, 38 protocol-server tests and 53 model-contract checks, at commit f882cae) that hold those claims to account. Three pieces are meant to be lifted out and reused: the tenant-scoped data core, the evidence-anchoring service, and the allowlisted agent tool surface. The earth-observation engine that produces many of the anchored files is Appendix A: it appears as the heaviest workload the chain has to carry, not as an accuracy claim.</p>
```

## Description — software record

Published on the software record (`10.5281/zenodo.24287891`, v0.1.0). New versions
created by the tag-triggered workflow inherit this description; update it here and
on the record when the stack changes.

```html
<p><strong>SiteSurveyor</strong> is an open-source framework for keeping a professional service record continuous and provable, realised as a multi-tenant workspace in which projects, jobs, quotes, invoices, evidence and payments live in a single PostgreSQL database protected by row-level security.</p><p>Confidential survey files stay off-chain. Solana is used only where database guarantees are insufficient: wallet-based sign-in, stablecoin settlement, and wallet-signed SHA-256 digests that let a third party confirm a file presented later is byte-identical to the one anchored, without accessing its contents. Every anchoring attempt, successful or failed, lands in an append-only ledger that database triggers keep from being rewritten. An AI assistant operates on workspace records through a typed, allowlisted tool surface with read-back write verification and explicit confirmation for destructive operations.</p><p>Earth observation is an appendix-level workload: a container-hosted Rust engine fetches Sentinel-2 L2A surface reflectance, the 30 m Copernicus DEM and ESA WorldCover, derives and scores the criteria of a survey method, and writes a surface together with a sidecar recording the method, weights, masks and limitations. A method whose inputs are missing is refused rather than scored on a proxy, and nothing in the engine is an accuracy claim.</p><p>The stack includes a React 19 progressive web app installable on phone and desktop; Supabase (PostgreSQL with row-level security, Storage, Auth and edge functions); a Tauri desktop shell packaging the same frontend; an MCP server exposing the agent and screening surfaces to external hosts; and an optional self-hosted Node gateway for the agent contract. A service marketplace that earlier versions of this software shipped has since been removed from the schema and its routes, rather than left hidden in the build.</p><p>Released under the MIT licence. See the linked paper for the system design, the threat model, and an explicit statement of what an anchored digest does and does not prove.</p>
```

## Fields

| Field | Value |
| --- | --- |
| Publication date | date of first publication |
| Version | the next version number on the existing paper record — v6 (`10.5281/zenodo.24508764`) is the newest published, so do **not** reuse `1` / `v1.0`; Zenodo numbers versions of the record it already has |
| Software release described | `v2.3.0`, the tag at commit `f882cae` that every count in the manuscript is taken at (Availability section) |
| Language | English |
| License | CC BY 4.0 (the manuscript; the software is MIT) |
| Keywords | `surveying`, `software provenance`, `evidence`, `row-level security`, `Solana`, `AI agents` |
| Communities | add only if a genuinely relevant community exists; do not create one for this |

The keyword list is the manuscript's own (`main.tex`, front page, in that order).
`geospatial` and `earth observation` were dropped when the paper was reframed: the
engine is now Appendix A and the paper makes no imagery claim.

## Files

| File | Why |
| --- | --- |
| `main.pdf` | The readable manuscript (16 pages, 7 figures, 8 tables) |
| `paper-source.zip` | `main.tex`, `Makefile` and the `assets/` directory, so a reader can rebuild the PDF exactly |

Build the archive from the repository root so the paths are stable:

```bash
cd paper && zip -r ../paper-source.zip main.tex Makefile assets && cd ..
```

The archive deliberately carries every PNG in `assets/`, not only the three the
manuscript references (`logo.png`, `tour-anchors.png`, `tour-assistant.png`): the
`eo-*.png` and the unused `tour-*.png` screenshots are retained for the companion
report on the engine and cannot be regenerated from the repository. `paper/.fragments/`
is working material and is not part of the deposit.

Zenodo stores files up to 50 GB per record, so size is not a constraint here.

## Related identifiers

The two records are linked from both sides. Both DOIs already exist, so these are
not placeholders:

| Record | Relation | Target |
| --- | --- | --- |
| Paper | *is supplement to* | software concept DOI `10.5281/zenodo.24287890` |
| Software | *is documented by* | paper concept DOI `10.5281/zenodo.24288094` |

Use the **concept DOI** of the software (`10.5281/zenodo.24287890`, the one that
always resolves to the newest version) rather than a version DOI, so the link does
not break when a new release is published. The manuscript's Availability section
makes the same link in prose, and the front page prints the paper concept DOI, so
the two statements agree.

## Publishing order

1. Deposit the software release first, through the tag-triggered workflow, and copy
   its concept DOI.
2. Build `main.pdf` and `paper-source.zip`.
3. The front page already prints the paper **concept** DOI
   (`10.5281/zenodo.24288094`), not a version DOI, so reserving a DOI for this
   revision changes nothing in the PDF and no rebuild is needed for that reason.
   Reserve one only if you also want the Availability section to name the new
   version DOI in prose.
4. Upload both files, fill the fields above, add the related identifier, publish.
5. Record the paper DOI in `paper/README.md` and, if the paper should be offered as
   the preferred citation, in `CITATION.cff` at the repository root.

Zenodo mints a DOI immediately on publish and does not gate publication on
endorsement or moderation, so the paper is citable as soon as you finish the form.
A later revision is published as a **new version** of the same record: the concept
DOI stays stable and the version DOI changes.

## Published DOIs (filled 2026-11-16, updated 2026-11-24)

| Record | Concept DOI | First version DOI |
| --- | --- | --- |
| Software | `10.5281/zenodo.24287890` | `10.5281/zenodo.24287891` (v0.1.0) |
| Paper | `10.5281/zenodo.24288094` | `10.5281/zenodo.24288095` (v1) |

**v6, `10.5281/zenodo.24508764`** (published 2026-11-24) is the newest version on
the record, and it is **superseded** by the manuscript in `paper/` today. It carries
the previous title and the broader scope, with verified counts pinned to commit
`753d6f2` (911 TS tests, 109 edge-function test cases, 53 model-contract checks, 71
migrations, 41 RLS tables / 171 policies), the payments-and-settlement subsection
with its state-machine figure, record-lifecycle and EO-pipeline diagrams, "we" voice
throughout, and Harvard author–date references via `natbib`.

The current manuscript is **not yet deposited and has no DOI of its own**. When it
is published it becomes the next version on the same record: retitled *Proving What
Was Delivered*, narrowed to the record, the anchor and the bounded agent, the raster
engine demoted to Appendix A with no imagery figures, and every count re-pinned to
`v2.3.0` / commit `f882cae` (1,392 TS tests, 173 edge-function test cases, 272
engine tests, 38 protocol-server tests, 53 model-contract checks, 90 database
assertions across seven pgtap suites).

The software record's related identifiers carry *is documented by* the paper concept
DOI, and the paper carries *is supplement to* the software concept DOI. The header
in `main.tex` prints the paper **concept DOI** (`10.5281/zenodo.24288094`), so
future revisions need no header change.
History: v1 `24288095` (two authors), v2 `24290109` (author correction),
v3 `24290209` (header switched to the concept DOI), v4 `24301833` (risk mapping,
ledger, EO detail, walkthrough), v5 `24350648` (sole-author front matter,
declarations, expanded EO methodology, humanised prose),
v6 `24508764` (superseded by the reframed manuscript).

## Versioning policy

The paper grows with the framework. Publish revisions as **new versions of this
same record** — never as separate records — so the concept DOI keeps resolving to
the newest manuscript and every old citation stays valid.

**How the DOIs work:**

| DOI | Behaviour |
| --- | --- |
| Concept DOI (`10.5281/zenodo.NNNNNNN`) | Always resolves to the newest version. Cite this one. |
| Version DOI (`10.5281/zenodo.MMMMMMM`) | Pinpoints one revision. Use it only when a claim must be tied to an exact manuscript. |

**When to mint a new version:**

| Change | Action |
| --- | --- |
| Typo, wording, reference fix | Update the files only; do not mint a version for trivia |
| New component, changed security boundary, changed test strategy, new evidence | New version — same rule as `paper/README.md`: paper changes ride along with the material code change |
| Genuinely new framework capability | New version, and revisit the abstract and the Version field |

**Keep the two records' versions honest:** the paper's Version field should name
the software release it describes, and the *Software release described* row above
does that — the current manuscript describes `v2.3.0`. The software record versions
automatically from `v*` git tags via the tag-triggered workflow, while the paper
versions only when the manuscript meaningfully changes. The related identifiers
above use the software's concept DOI precisely so this link survives every release
on either side.
