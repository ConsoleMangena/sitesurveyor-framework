# SiteSurveyor project-description site

A self-contained, static one-page site that presents the SiteSurveyor project — the
problem it solves, what it is, its capabilities, architecture, contributions and honest
limits — separate from the system itself.

It is intentionally independent of the workspace codebase:

- **No build step, no dependencies.** Plain HTML, CSS and a few lines of vanilla JS.
- **Own assets.** `assets/` carries its own copies of the logo, favicon and workspace
  preview, so nothing in `apps/` is referenced at runtime.
- **Shared identity.** It uses the same design language as the web app: the Manrope
  typeface, the DLS-inspired white/ink surface, and the Rausch `#ff385c` accent.

## View it locally

Any static file server works. For example:

```bash
npx serve portfolio
# or
python -m http.server -d portfolio 8000
```

Then open the served URL (e.g. http://localhost:8000).

## Deploy

Upload the folder as-is to any static host (Render static site, Netlify, GitHub Pages,
Cloudflare Pages, Nginx). `index.html` is the entry point; no configuration is required
beyond serving the folder at the root of a (sub)domain.

## Structure

```text
portfolio/
  index.html              The one-page site
  styles.css              Design tokens and layout
  script.js               Mobile navigation toggle
  assets/
    logo.svg              Brand mark (copied from apps/web/public/logo.svg)
    favicon.svg           Favicon (copied from apps/web/public/favicon.svg)
    workspace-preview.png Hero screenshot (copied from apps/web/public/images)
  README.md               This file
```

## Content sources

All copy is drawn from the repository's own documentation — `README.md`, `PRODUCT.md`
and `DESIGN.md` — including the stated non-claims. If the product docs change, update
this site to match.
