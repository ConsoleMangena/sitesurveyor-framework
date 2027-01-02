# SiteSurveyor Find

A self-contained, static one-page site that presents **Find** — the trade directory
of the SiteSurveyor workspace: surveyors, geomaticians, firms, instruments and
training, searchable by discipline and by distance, served at
`find.sitesurveyor.tech`.

It lives in the monorepo under `sites/find`, beside its sibling `sites/academy`,
and it is intentionally independent of the workspace codebase:

- **No build step, no dependencies.** Plain HTML, CSS and a few lines of vanilla JS.
  No `package.json`, so `npm ci` and turbo never touch it.
- **Own assets.** `assets/` carries its own copy of the brand mark, which the header
  draws and the tab uses as its favicon, so nothing in `apps/` is referenced at
  runtime. The CC BY-SA listing photographs behind the app's directory are
  deliberately *not* copied: attribution for them lives with the app's
  `ATTRIBUTIONS.json`, and a description site does not need to re-host them.
- **A directory, not a marketplace.** Find is where a visitor finds a practitioner,
  a firm or a tool. Buying, hiring and settlement happen in the workspace that
  published the entry, which is why the page describes discovery and points at the
  app for the transaction.
- **The trade's own character.** The page keeps the directory's character (map,
  chart, ticker, mono data chrome) on the shared DLS tokens, so it uses the same
  family as the app plus the mono data labels and a ticker strip. The ticker is
  decorative, `aria-hidden`, and labelled a specimen — the live SOL/USDC terminal
  runs in the app.

## View it locally

Any static file server works. For example:

```bash
npx serve sites/find
# or
python -m http.server -d sites/find 8000
```

Then open the served URL (e.g. http://localhost:8000).

## Deploy

`.github/workflows/deploy-cpanel.yml` mirrors this folder over FTPS to
`~/sites/find` on the cPanel host, and `find.sitesurveyor.tech` serves that
directory — outside `public_html`, so the main site's mirror cannot reach it. Any
static host works the same way: the folder is served as-is, and `.htaccess` carries
the HTTPS redirect, HSTS, caching and the `.git` deny where the host is Apache or
LiteSpeed.

## Structure

```text
sites/find/
  index.html     The one-page site
  styles.css     DLS family tokens + the directory's mono data chrome
  script.js      Mobile navigation toggle
  .htaccess      HTTPS-only, HSTS, cache policy, `.git`/`.env` denied
  assets/
    logo.svg     Brand mark and favicon (copied from apps/web/public/logo.svg)
  README.md      This file
```

## Content sources

All copy is drawn from the framework repository's own documentation: who the
directory lists (surveyors, geomaticians, firms, instruments and software,
training), the discovery mechanics (search, filters, saved searches, the
synchronized map), where a purchase or commission actually settles, and the
synthetic-demo-data honesty note from `PRODUCT.md`. The directory itself lives
inside the workspace (sign in to search); if the product changes, update this site
to match.
