# Paper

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

Output is `main.pdf`. Build artefacts are ignored by `paper/.gitignore`; the PDF is
not committed here, because it is a generated binary that would silently go stale.
The copy the site serves is `apps/web/public/paper/sitesurveyor-preprint.pdf`. After
every rebuild, copy it over: `cp paper/main.pdf apps/web/public/paper/sitesurveyor-preprint.pdf`.

## Distribution

There is no automated deposit and no publishing action in this repository, and no
deposit token or deposit metadata. The built PDF is the artefact: the site serves the copy in
`apps/web/public/paper/sitesurveyor-preprint.pdf` at
`/paper/sitesurveyor-preprint.pdf`, and the source in this folder is what a reader
compiles to reproduce it.

Whoever deposits the paper elsewhere owns the record: the title is the one typeset on
the front page, the abstract is the one printed there, and the author block carries the
ORCID already on it. Nothing in this repository needs to change for that to happen.

## Relationship to the rest of the repository

`CITATION.cff` **stays at the repository root**: GitHub looks for it there and renders
the "Cite this repository" button from it, so moving it into `paper/` would break
that. This folder holds the manuscript only. Its `preferred-citation` block names this paper
and carries its abstract in `preferred-citation.abstract`, copied from the front page of
`main.tex`; the top-level fields describe the software, whose `version` is the released tag,
not the manuscript. `apps/web/src/lib/paper/citation.ts` repeats the same values for the
`/paper` page, so a change to the manuscript's title, abstract or author block means editing
all three places.

The paper describes the `v2.3.0` line, that is commit `f882cae`, and every count in
it is pinned to that commit. If the system changes materially (a new component, a
different trust boundary, a changed test strategy), update the paper in the same pull
request as the code, or state clearly in the paper which release it describes.
