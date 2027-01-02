# Surveyor's Market project-description site

A self-contained, static one-page site that presents the Surveyor's Market — the
public marketplace of SiteSurveyor — separate from the system itself, like its
sibling repo [sitesurveyor-portfolio](https://github.com/ConsoleMangena/sitesurveyor-portfolio).

Like the portfolio site, it is intentionally independent of the workspace codebase:

- **No build step, no dependencies.** Plain HTML, CSS and a few lines of vanilla JS.
- **Own assets.** `assets/` carries its own copies of the logo and favicon, so nothing
  in `apps/` is referenced at runtime. The market's CC BY-SA listing photographs are
  deliberately *not* copied: attribution for them lives with the app's
  `ATTRIBUTIONS.json`, and a description site does not need to re-host them.
- **The market's own character.** The product brief keeps the public market's character
  (map, chart, ticker, mono data chrome) on the shared tokens, so this site uses the
  same DLS family as the portfolio site plus the market's mono data labels and a ticker
  strip. The ticker is decorative, `aria-hidden`, and labelled a specimen — the live
  SOL/USDC terminal runs in the app.

## View it locally

Any static file server works. For example:

```bash
npx serve marketplace
# or
python -m http.server -d marketplace 8000
```

Then open the served URL (e.g. http://localhost:8000).

## Deploy

Upload the folder as-is to any static host (Render static site, Netlify, GitHub
Pages, Cloudflare Pages, Nginx). `index.html` is the entry point; no configuration
is required beyond serving the folder at the root of a (sub)domain.

## Structure

```text
marketplace/
  index.html     The one-page site
  styles.css      DLS family tokens + the market's mono data chrome
  script.js       Mobile navigation toggle
  assets/
    logo.svg      Brand mark (copied from apps/web/public/logo.svg)
    favicon.svg   Favicon (copied from apps/web/public/favicon.svg)
  README.md       This file
```

## Content sources

All copy is drawn from the framework repository's own documentation and the
market page as it was when the public site shipped: the hero, the five listing
categories, discovery mechanics (search, filters, saved searches, the synchronized
map), the two settlement rails and the on-chain verification rule, and the
synthetic-demo-data honesty note from `PRODUCT.md`. The market now lives inside
the workspace (sign in to browse); if the product changes, update this site to
match.
