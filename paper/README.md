# Paper

Source for the SiteSurveyor preprint, kept separate from the application so that a
reader can find the publication without wading through the monorepo, and so that a
LaTeX build never touches the JS toolchain.

The manuscript is **"Proving What Was Delivered: Evidence Anchoring and Bounded
Agency for Professional Service Records"**, subtitled *Surveying as the working case,
and one reference implementation*. It is written for a security-engineering audience:
the record, the anchor and the bounded agent are argued, surveying is the working
case, and the earth-observation engine is Appendix A. As built it is 16 pages, with
7 figures, 8 tables and 26 references. Sections 1–14 run Introduction, Related work,
Requirements, Threat model and non-goals, Architecture, Data/identity/tenancy, The
agent as an operational actor, Evidence integrity and anchoring, Controls and residual
risk, Guided walkthrough, Engineering evidence, Limitations, Availability,
Conclusion, then Appendix A.

| File | Purpose |
| --- | --- |
| `main.tex` | The paper. Two-column layout with a hand-set front page (logo, title block, full-width abstract), except Section 10, which switches to `\onecolumn` for the walkthrough screenshots and returns with `\twocolumn` before Section 11. The architecture, lifecycle, verification, record and agent-path figures are TikZ; the only external assets are the logo on the front page and the two walkthrough screenshots (`tour-anchors.png`, `tour-assistant.png`) in Section 10. Citations are Harvard author–date via `natbib` (`\citep`/`\citeyearpar`), with the reference list as an alphabetised inline `thebibliography` block of 21 entries whose `\bibitem[Author(Year)]{key}` labels carry the citation text --- still no BibTeX run, with five more entries queued in `.fragments/refs.tex` |
| `references.bib` | Deleted: the bibliography has been inline `thebibliography` (Harvard author–date via `natbib` labels) since the numeric-citation draft, so no BibTeX file is needed |
| `zenodo-metadata.md` | Values for the Zenodo deposit form: title, both descriptions, keywords, files, related identifiers and publishing order |
| `Makefile` | `make` builds with `tectonic`, falling back to `latexmk` |
| `assets/logo.png` | The project mark, set above the title on the front page. Copied from `apps/web/public/logo.png`; refresh it from there if the logo changes |
| `assets/*.png` | Only three are referenced by the manuscript: `logo.png` on the front page, and `tour-anchors.png` plus `tour-assistant.png` in the walkthrough. The six `eo-*.png` and the six other `tour-*.png` files are retained, unreferenced, as material for the companion report on the raster engine --- they document the pipeline that `apps/engine-rs` replaced and cannot be regenerated here. Every screenshot was rendered offline: the tour shots from the fixture harness in `apps/web/.tour-harness/` (production web bundle, no live database, wallet or tile host). Regenerate the tour shots with that harness; never edit the PNGs by hand |
| `related/` | Open-access related-work reading pile with gap notes (`related/README.md`) --- not part of the deposit |
| `.fragments/` | Replacement LaTeX blocks applied to `main.tex` by hand; working material, not part of the build or of `paper-source.zip`. `tables.tex` holds the consolidated threat table (`tab:threats`, one row per threat with the party who acts) that replaces `tab:risks` and `tab:attacks`; its own header lists the line ranges and the splice order |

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
The copy the site serves is `apps/web/public/paper/sitesurveyor-preprint.pdf` — after
every rebuild, copy it over: `cp paper/main.pdf apps/web/public/paper/sitesurveyor-preprint.pdf`.
That served copy is currently from an earlier manuscript and must be refreshed before
the next deposit or site deploy (`zenodo.yml` uploads it).

## Publishing

The manuscript is deposited on Zenodo as a **Publication → Preprint** record, with
a DOI minted on publish. Zenodo does not gate publication on endorsement, so there
is no separate account-approval step to wait for.

1. Build `main.pdf` and read it once. Check that every `\ref` resolved: no `??` in
   the output, and no literal `ef{...}`, which is what a lost backslash before
   `\ref` prints instead (the 16 December build has three, all in the Section 9
   lead-in); and that the bibliography printed after the appendix, where it belongs.
2. Follow `zenodo-metadata.md` for the form values, the files to upload and the
   related identifiers.
3. Publish the software release first if it is not already published, so the paper
   can link to its concept DOI from the start.
4. Record the paper DOI in this file once it exists.

## Published DOIs

| Record | DOI |
| --- | --- |
| Software (concept DOI, always newest version) | [10.5281/zenodo.24287890](https://doi.org/10.5281/zenodo.24287890) |
| Paper (concept DOI, always newest version) | [10.5281/zenodo.24288094](https://doi.org/10.5281/zenodo.24288094) |
| Paper v6 (previous manuscript: verified counts pinned to commit 753d6f2, payments/settlement subsection with state-machine figure, record-lifecycle and EO-pipeline diagrams, "we" voice, Harvard author–date references) --- superseded by the reframed manuscript in this folder | [10.5281/zenodo.24508764](https://doi.org/10.5281/zenodo.24508764) |
| Paper v5 (sole-author front matter, declarations, EO mineral-exploration detail and the guided walkthrough) | [10.5281/zenodo.24350648](https://doi.org/10.5281/zenodo.24350648) |
| Paper v4 (adds the risk mapping, the operation ledger, the EO pipeline detail and the guided walkthrough) | [10.5281/zenodo.24301833](https://doi.org/10.5281/zenodo.24301833) |

The manuscript in this folder is **not yet deposited and has no version DOI**. It
becomes the next version on the paper concept DOI when it is; `zenodo-metadata.md`
holds its field values.

Paper v1 (`10.5281/zenodo.24288095`) listed two authors and is superseded;
v2 (`10.5281/zenodo.24290109`) corrected the author list but still printed the
v1 DOI in the header; v3 (`10.5281/zenodo.24290209`) was the sole-author revision
that switched the header to the concept DOI; v4 (`10.5281/zenodo.24301833`) added
the risk mapping, ledger, EO detail and walkthrough. All remain online because
version DOIs are permanent. The header prints the **concept DOI**, so future
revisions need no header change.

## Relationship to the rest of the repository

`CITATION.cff` **stays at the repository root**. GitHub and Zenodo both look for it
there: GitHub renders the "Cite this repository" button from it, and Zenodo reads it
when it archives a release. Moving it into `paper/` would break both, so this folder
holds the manuscript only. Its `preferred-citation` block names this paper; the
top-level fields describe the software, whose `version` is the released tag, not the
manuscript.

The paper describes the `v2.3.0` line, that is commit `f882cae`, and every count in
it is pinned to that commit. If the system changes materially (a new component, a
different trust boundary, a changed test strategy), update the paper in the same pull
request as the code, or state clearly in the paper which release it describes.
