# Paper

## Research series

Three standalone working drafts develop questions from the original preprint. Its Zenodo DOI belongs to the preprint alone. Each draft identifies proposed studies separately from completed checks.

| Draft | Question | Source |
| --- | --- | --- |
| [01 · Framework](framework.pdf) | How should storage, verification, and settlement be divided between off-chain records and Solana? | [LaTeX](framework.tex) |
| [02 · SiteSurveyor Earth Observation Engine: Open-Source Software Written in Rust](earth-observation.pdf) | How does the engine rank sites and measure sensitivity to criterion weights? | [LaTeX](earth-observation.tex) |
| [03 · Bounded AI agents](bounded-agents.pdf) | What evidence supports an assistant's report of a change? | [LaTeX](bounded-agents.tex) |

`framework.tex` is standalone: from `paper/`, build it with `tectonic framework.tex` or `make framework`; it does not use `series.sty`. The `series` target retains the full planned set and will require the other draft sources once they are present; it is not required for `framework.pdf`. The default `make` target still builds the original manuscript.

The framework has a dedicated vector cover on page 1 and the abstract starts on page 2. It carries six elements only: a masthead (SiteSurveyor mark left, `VERSION 1` and the date right, under a hairline rule), the exact title at 20 pt with a single `RESEARCH PAPER` kicker — the page names its document class once, not twice — the author block with the ORCID iD icon, the research question as a hairline pull quote, the three-domain trust-partition figure, which sits 8 mm above the text grid so the foot mark keeps its air and which carries the official Solana logomark in the public-ledger panel, and the Eineva Labs mark closing the foot of the page on the same 20 mm margin as the text column. There is no footer, legend, trademark line, or evidence note on the cover: those were removed at the author's request, so the page stays typographic and the lab mark carries the bottom of the page instead of a rule. The cover reads four assets and nothing else — `assets/logo-cover.png` (the 512 px warm-white flattening of `logo.png`), `assets/orcid-icon.png`, `assets/solana-logomark-white.png` (the official Solana gradient logomark at 700 px wide on the panel's white field, unaltered), and `assets/eineva-labs-lockup.png` (the lab mark, symbol over wordmark, set to the masthead mark's 15 mm height, its white field keyed to the page colour so no box shows; the tagline line is omitted because at 15 mm it would print near 1 pt, while this cut keeps EINEVA near 7 pt and the LABS line near 4 pt). `assets/eineva-labs-original.jpg` keeps the supplied 1024 px master, and `assets/eineva-labs-logo.png` the tagline-bearing lockup for any future use at a larger size. `assets/ATTRIBUTION.md` records the source URLs, vector masters, SHA-256 hashes, and `resvg` commands.

To repeat the checks at `67f5083` with dependencies installed:

| Directory | Command | Passed |
| --- | --- | ---: |
| `apps/web` | `npx vitest run src/features/phantom/anchor/chunkCrypto.test.ts src/features/phantom/anchor/fileAnchor.test.ts src/features/phantom/anchor/fullFileAnchor.test.ts src/features/phantom/payments/phantomPay.test.ts` | 64 |
| `apps/engine-rs` | `cargo test --offline` | 272 |
| Repository root | `deno test --allow-env --allow-read supabase/functions/_shared/ai-agent_test.ts` | 7 |

The documented `apps/web` run was repeated on 2027-01-01 in the inspected working tree based at HEAD `67f508319eacf4bbd6069a3d09035f5c2f03afa1` (short `67f5083`); the cited anchoring/payment files were unmodified, but unrelated pre-existing worktree changes were present.

The `apps/engine-rs` and `deno` rows are earlier documented results and were not rerun for this framework revision.

## Original preprint

Source for the SiteSurveyor preprint, kept separate from the application so that a
reader can find the publication without wading through the monorepo, and so that a
LaTeX build never touches the JS toolchain.

The manuscript is **"SiteSurveyor: A Hybrid On-Chain/Off-Chain Architecture for Secure
and Verifiable Surveying Systems"**. It is written for a security-engineering audience:
the record, the anchor and the bounded agent are argued, surveying is the working
case, and the earth observation engine is Appendix A. As built it is 18 pages, with
8 figures, 8 tables and 26 references, every one of them cited in the text. Sections
1 to 14 run Introduction, Related work, Requirements, Threat model and non-goals,
Architecture, Data/identity/tenancy, The agent as an operational actor, Evidence
integrity and anchoring, Controls and residual risk, Guided walkthrough, Engineering
evidence, Limitations, Availability, Conclusion, then Appendix A (Earth observation
engine) and Appendix B (Reproducing the evidence).

The front page is dated December 2026 and every count in the paper is pinned to commit
`f882cae`, tagged `v2.3.0`. The abstract printed on that front page is the paper's
abstract. It is stored in `CITATION.cff` under `preferred-citation.abstract` and repeated
in `apps/web/src/lib/paper/citation.ts`, which is what the `/paper` page and its
citation tags publish. The top-level `abstract` in `CITATION.cff` describes the
software and must not be published as the paper's abstract.

| File | Purpose |
| --- | --- |
| `main.tex` | The paper. Two-column layout with a hand-set front page (logo, title block, full-width abstract), except Section 10, which switches to `\onecolumn` for the walkthrough screenshots and returns with `\twocolumn` before Section 11. The architecture, lifecycle, verification, record and agent-path figures are TikZ; the only external assets are the logo on the front page and the two walkthrough screenshots (`tour-anchors.png`, `tour-assistant.png`) in Section 10. Citations are Harvard author–date via `natbib` (`\citep`/`\citeyearpar`), with the reference list as an alphabetised inline `thebibliography` block of 26 entries whose `\bibitem[Author(Year)]{key}` labels carry the citation text. There is no BibTeX run, and all 26 entries are cited in the text. |
| `references.bib` | Deleted: the bibliography has been inline `thebibliography` (Harvard author–date via `natbib` labels) since the numeric-citation draft, so no BibTeX file is needed |
| `Makefile` | `make` builds with `tectonic`, falling back to `latexmk` |
| `assets/logo.png` | The project mark, set above the title on the front page. Copied from `apps/web/public/logo.png`; refresh it from there if the logo changes |
| `assets/logo-cover.png`, `assets/solana-logomark-white.png`, `assets/orcid-icon.png`, `assets/eineva-labs-lockup.png` | The four marks `framework.tex` reads for its cover, and nothing else does. `logo-cover.png` is the 512 px warm-white flattening of `logo.png`. `solana-logomark-white.png` is the official gradient logomark at 700 px wide on a white field, used unaltered in the public-ledger panel; `solana-logomark.png` (900 px, warm-white field) is kept for reuse on the page background but is not currently referenced. `orcid-icon.png` is 384 px on the cover background. `eineva-labs-lockup.png` is the lab mark cut to symbol plus wordmark, its white field keyed to the page colour; `eineva-labs-original.jpg` keeps the supplied master and `eineva-labs-logo.png` the tagline-bearing version. `assets/ATTRIBUTION.md` holds the source URLs, the untouched vector masters (`solana-logomark-official.svg`, `orcid-icon-official.svg`), SHA-256 hashes and `resvg` commands. Do not recolour, redraw, crop or recombine the Solana or ORCID artwork: the Foundation's rules require the mark to stay unaltered and apart from other marks |
| `assets/*.png` | Four are referenced by the manuscript: `logo.png` on the front page, `tour-anchors.png` and `tour-assistant.png` in the walkthrough, and `rustengine.png` as the engine mark in Appendix A. The last is the sandbox icon from `apps/web/public/rustengine.png`, scaled to 512px here so the PDF stays small. The six `eo-*.png` and the six other `tour-*.png` files are retained, unreferenced, as material for the companion report on the raster engine. They document the pipeline that `apps/engine-rs` replaced and cannot be regenerated here. Every screenshot was rendered offline: the tour shots from the fixture harness in `apps/web/.tour-harness/` (production web bundle, no live database, wallet or tile host). Regenerate the tour shots with that harness; never edit the PNGs by hand |
| `related/` | Open-access related-work reading pile with gap notes (`related/README.md`). Not part of the manuscript |
| `.fragments/` | Replacement LaTeX blocks applied to `main.tex` by hand; working material, not part of the build or of `paper-source.zip`. `tables.tex` holds the consolidated threat table (`tab:threats`, one row per threat with the party who acts) that replaces `tab:risks` and `tab:attacks`; its own header lists the line ranges and the splice order. `refs.tex` held five bibliography additions (aulbach2008, sp800-53r5, saltzer1975, shostack2014, whitten1999); all five are already spliced into `main.tex`, so the fragment is retained as a record of where each entry was verified rather than as a queue |

## Build

Any standard TeX installation works; the paper uses only `article`, `geometry`,
`booktabs`, `array`, `amsmath`, `graphicx`, `float` (the walkthrough figures are
pinned with `[H]`), `microtype`, `tikz`, `natbib` and `hyperref`, plus `lmodern`,
`fontenc` and `inputenc` for the typeface and encoding.

There is no BibTeX step: the bibliography is inline in `main.tex`.

```bash
# fastest: self-contained engine, downloads what it needs on first run
cd paper && tectonic main.tex

# or a normal TeX Live / MiKTeX install
cd paper && latexmk -pdf main.tex

# or by hand
cd paper && pdflatex main.tex && pdflatex main.tex
```

`tectonic` resolves its bundle cache on first run, so it needs network access once;
after that the build is offline. The logo and the two walkthrough screenshots are read
from `assets/` relative to the build directory, which is why the commands above
`cd paper` first.

Commit each rebuilt PDF beside its source. The Vite configuration serves these files
directly during development and includes them in the production build.

## Distribution

There is no automated deposit and no publishing action in this repository, and no
deposit token or deposit metadata. The site serves [the original preprint](main.pdf) at
`/paper/sitesurveyor-preprint.pdf`, and the source in this folder is what a reader
compiles to reproduce it.

Whoever deposits the paper elsewhere owns the record: the title is the one typeset on
the front page, the abstract is the one printed there, and the author block carries the
ORCID already on it. Nothing in this repository needs to change for that to happen.

## Relationship to the rest of the repository

`CITATION.cff` **stays at the repository root**: GitHub looks for it there and renders
the "Cite this repository" button from it, so moving it into `paper/` would break
that. The citation file's `preferred-citation` block names the original preprint
and carries its abstract in `preferred-citation.abstract`, copied from the front page of
`main.tex`; the top-level fields describe the software, whose `version` is the released tag,
not the manuscript. `apps/web/src/lib/paper/citation.ts` repeats the same values for the
`/paper` page, so a change to the manuscript's title, abstract or author block means editing
all three places.

The original preprint describes the `v2.3.0` line, that is commit `f882cae`, and every count in
it is pinned to that commit. If the system changes materially (a new component, a
different trust boundary, a changed test strategy), update the paper in the same pull
request as the code, or state clearly in the paper which release it describes.

`framework.tex` separately pins its own inspection/test evidence in Section 11.
