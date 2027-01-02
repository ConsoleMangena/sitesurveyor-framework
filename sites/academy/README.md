# SiteSurveyor Academy project-description site

A self-contained, static one-page site that presents SiteSurveyor Academy — the
free, hands-on training arm of the product — as a sibling of the
[sitesurveyor-portfolio](https://github.com/ConsoleMangena/sitesurveyor-portfolio)
and
[sitesurveyor-marketplace](https://github.com/ConsoleMangena/sitesurveyor-marketplace)
description sites.

Like its siblings, it is intentionally independent of the workspace codebase:

- **No build step, no dependencies.** Plain HTML, CSS and a few lines of vanilla JS.
- **Own assets.** `assets/` carries its own copies of the logo and favicon, so
  nothing in `apps/` is referenced at runtime.
- **It describes a design, not a shipped feature.** The Academy is not currently
  part of the app — the public site and the academy module were removed from the
  framework repository, which today ships sign-in and the workspace. This site
  presents the curriculum design as it was specified.

## View it locally

Any static file server works. For example:

```bash
npx serve sitesurveyor-academy
# or
python -m http.server -d sitesurveyor-academy 8000
```

Then open the served URL (e.g. http://localhost:8000).

## Deploy

Upload the folder as-is to any static host (Render static site, Netlify, GitHub
Pages, Cloudflare Pages, Nginx). `index.html` is the entry point; no
configuration is required beyond serving the folder at the root of a
(sub)domain.

## Structure

```text
sitesurveyor-academy/
  index.html     The one-page site
  styles.css     The shared DLS family tokens, plus the numbered track cards
  script.js      Mobile navigation toggle
  assets/
    logo.svg     Brand mark (copied from apps/web/public/logo.svg)
    favicon.svg  Favicon (copied from apps/web/public/favicon.svg)
  README.md      This file
```

## Content sources

All copy is drawn from the Academy's design as it lived in the framework
repository before the module was removed — the public page's tagline, the three
tracks and their blurbs, the 100% quiz pass bar, the page-by-page reader with
reading points, and the certificate rules. If the Academy returns, update this
site to match what ships.
