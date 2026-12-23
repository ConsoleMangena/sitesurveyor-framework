/**
 * The SEO files the server hands out.
 *
 *   sitemap.xml   the public pages the route table lists, so a crawler can
 *                 find them without following links through a single-page app
 *   robots.txt    the signed-in surfaces, listed once, plus an explicit allow
 *                 for every public page
 *   og/site.jpg   the 1200x630 brand card the head tags point at
 *   <path>/index.html
 *                 one document per published page, carrying that page's own
 *                 head, for every crawler that never runs the app
 *
 * The route table is the whole input. What is public in this repository is a
 * short list — the white paper and the two legal drafts — and every one of them
 * lives in `src/lib/seo/routes.ts`, so a page added there reaches the sitemap,
 * robots.txt and the built head without a second edit. An empty table is still
 * a valid input: it yields robots.txt and the brand card, and no sitemap at
 * all, because an empty <urlset> is a warning rather than a map.
 *
 * The TypeScript sources are bundled in memory with esbuild and imported from
 * there — the same modules the app uses, not a copy of them.
 */

import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const dist = path.join(appRoot, "dist");

const ORIGIN = (
  process.env.VITE_PUBLIC_APP_URL?.trim() || "https://sitesurveyor.tech"
).replace(/\/+$/, "");

const WIDTH = 1200;
const HEIGHT = 630;

/** Load the route table and the builders, straight from the sources. */
async function loadSiteModules() {
  const result = await build({
    stdin: {
      contents: [
        'export * from "./src/lib/seo/routes.ts";',
        'export * from "./src/lib/seo/meta.ts";',
        'export * from "./src/lib/seo/sitemap.ts";',
        'export * from "./src/lib/seo/robots.ts";',
      ].join("\n"),
      resolveDir: appRoot,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });

  const code = result.outputFiles[0].text;
  const file = path.join(appRoot, "node_modules", ".cache", "seo-modules.mjs");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, code, "utf8");
  return import(pathToFileURL(file).href);
}

function escapeXml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Escape a value for an HTML attribute. */
function escapeHtml(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function brandCardSvg({ title, kicker }) {
  // The card is the same world as the page it is shared from, so it uses the
  // palette in src/index.css: the dark canvas, the Rausch spine, and two steps
  // of grey — the title at full foreground, the rest a step back.
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
      <rect width="${WIDTH}" height="${HEIGHT}" fill="#141414"/>
      <rect x="0" y="0" width="10" height="${HEIGHT}" fill="#ff385c"/>
      <text x="72" y="300" font-family="Inter, 'DejaVu Sans', Arial, sans-serif" font-size="84" font-weight="700" fill="#f7f7f7">${escapeXml(title)}</text>
      <text x="72" y="380" font-family="Inter, 'DejaVu Sans', Arial, sans-serif" font-size="34" fill="#a1a1a1">${escapeXml(kicker)}</text>
      <text x="72" y="560" font-family="Inter, 'DejaVu Sans', Arial, sans-serif" font-size="26" fill="#a1a1a1" letter-spacing="2">SITESURVEYOR.TECH</text>
    </svg>`,
  );
}

/**
 * The head for a public landing page.
 *
 * The app writes its own tags at runtime, but a crawler that does not run
 * JavaScript only sees what the server sent. The landing page's records are
 * therefore printed into the document as well, from the same route table.
 */
function buildRouteHead(site, route, origin, jsonLd, extraTags = []) {
  const url = `${origin}${route.path === "/" ? "/" : route.path}`;
  const image = `${origin}${route.image ?? site.DEFAULT_SHARE_IMAGE}`;
  const tags = [
    `<title>${escapeHtml(route.title)}</title>`,
    `<meta name="description" content="${escapeHtml(route.description)}" />`,
    `<meta name="robots" content="index, follow" />`,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
    `<meta property="og:site_name" content="${escapeHtml(site.SITE_NAME)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(route.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(route.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(url)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:width" content="${WIDTH}" />`,
    `<meta property="og:image:height" content="${HEIGHT}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(route.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(route.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
  ];
  // Tags a page needs that no builder owns, such as the Highwire citation set
  // Google Scholar reads. Written after the standard tags so a page-specific
  // value is what a parser that takes the first match finds.
  for (const tag of extraTags) {
    tags.push(`<meta name="${escapeHtml(tag.name)}" content="${escapeHtml(tag.content)}" />`);
  }
  // One script per record: the structured data parsers expect a single object
  // in each block rather than an array.
  for (const record of jsonLd) {
    tags.push(`<script type="application/ld+json">${JSON.stringify(record)}</script>`);
  }
  return tags.join("\n    ");
}

/**
 * The head for a document that answers more than one path.
 *
 * With no landing route in the table, the built document is what the server
 * hands out for /login, /workspace and every address that does not exist. It is
 * named and described, and marked `noindex`: a path the table does not list is
 * not meant to be found. There is deliberately no rel=canonical and no og:url,
 * because there is no single address to point them at — a canonical here would
 * claim every one of those paths is the same page, and none of them is.
 *
 * The structured data is left out for the same reason: an Organization or a
 * WebSite record describes a page that this one is not.
 */
function buildSiteHead(site, origin) {
  const image = `${origin}${site.DEFAULT_SHARE_IMAGE}`;
  return [
    `<meta name="description" content="${escapeHtml(site.SITE_DESCRIPTION)}" />`,
    `<meta name="robots" content="noindex, nofollow" />`,
    `<meta property="og:site_name" content="${escapeHtml(site.SITE_NAME)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(site.SITE_NAME)}" />`,
    `<meta property="og:description" content="${escapeHtml(site.SITE_DESCRIPTION)}" />`,
    `<meta property="og:image" content="${escapeHtml(image)}" />`,
    `<meta property="og:image:width" content="${WIDTH}" />`,
    `<meta property="og:image:height" content="${HEIGHT}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(site.SITE_NAME)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(site.SITE_DESCRIPTION)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(image)}" />`,
    `<title>${escapeHtml(site.SITE_NAME)}</title>`,
  ].join("\n    ");
}

/**
 * Print the head into the built HTML.
 *
 * Which head is written depends on whether the table has a landing route. A
 * real "/" page gets its own, with a canonical and an og:url. Without one, the
 * document gets the site-level head: this script used to fall back to the
 * first public route, which printed that route's canonical into the one
 * document the server also hands out for /login, /workspace and every unknown
 * path — a canonical claiming all of them are the terms page.
 */
/** Swap the committed head block in a built document for a built one. */
function replaceHead(html, head) {
  // The markers are checked on the input, not by comparing the output: a head
  // that already matches what this script would write is a no-op, not a
  // missing block.
  if (!/<!--\s*seo-head:start\s*-->/.test(html)) {
    throw new Error("the seo-head markers are missing from a built document");
  }
  return html.replace(
    /<!--\s*seo-head:start\s*-->[\s\S]*?<!--\s*seo-head:end\s*-->/,
    `<!-- seo-head:start -->\n    ${head}\n    <!-- seo-head:end -->`,
  );
}

async function printStaticHead(site) {
  const landing = site.PUBLIC_ROUTES.find((route) => route.path === "/");
  const head = landing
    ? buildRouteHead(site, landing, ORIGIN, [
        site.organizationJsonLd(ORIGIN),
        site.websiteJsonLd(ORIGIN),
      ])
    : buildSiteHead(site, ORIGIN);

  const indexHtml = path.join(dist, "index.html");
  const html = await fs.readFile(indexHtml, "utf8");
  await fs.writeFile(indexHtml, replaceHead(html, head), "utf8");
  console.log(
    landing
      ? `[seo] head for ${landing.path} printed into dist/index.html`
      : "[seo] no landing route in the table; the site-level head printed into dist/index.html",
  );
}

/**
 * A real document per published page, next to the single-page one.
 *
 * The app answers every path with the same `index.html`, and that document is
 * deliberately `noindex` because it is also what the sign-in screens get. A
 * page meant to be found cannot inherit it: Google Scholar reads `citation_*`
 * tags out of the HTML and never runs the app, and a share card needs the right
 * title before any script executes.
 *
 * A static host serves a file before it applies the single-page fallback, so
 * `/paper` gets `dist/paper/index.html`. If the deployment rewrites everything
 * to `index.html` instead, these documents are simply unused — which is why
 * they are written beside the app rather than in place of it.
 */
async function printRouteDocuments(site) {
  const indexHtml = path.join(dist, "index.html");
  const html = await fs.readFile(indexHtml, "utf8");
  const pages = site.PUBLIC_ROUTES.filter((route) => route.path !== "/");

  for (const route of pages) {
    // The white paper is the one page a citation index should pick up, so its
    // Highwire tags are printed here as well as written by the page. Scholar
    // does not run JavaScript; only what is in the document counts.
    const extraTags =
      route.path === "/paper" ? site.paperCitationTags(ORIGIN) : [];
    const head = buildRouteHead(
      site,
      route,
      ORIGIN,
      [site.organizationJsonLd(ORIGIN), site.websiteJsonLd(ORIGIN)],
      extraTags,
    );
    const dir = path.join(dist, route.path.replace(/^\//, ""));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "index.html"), replaceHead(html, head), "utf8");
  }

  if (pages.length) {
    console.log(`[seo] ${pages.length} page document(s) written beside the app`);
  }
}

async function main() {
  const site = await loadSiteModules();

  // sharp is optional in a build environment that installed without scripts.
  // When it is missing the committed brand card is used for every share card
  // instead, so a card referenced by the head tags always exists.
  let sharp = null;
  try {
    const module = await import("sharp");
    sharp = module.default;
  } catch {
    console.warn("[seo] sharp is unavailable, using the committed brand card");
  }

  await fs.mkdir(path.join(dist, "og"), { recursive: true });

  const siteCardPath = path.join(dist, "og", "site.jpg");
  const staticCardPath = path.join(appRoot, "public", "og", "site.jpg");

  if (sharp) {
    const brandCard = await sharp(
      brandCardSvg({ title: "SiteSurveyor", kicker: "Plan the work. Prove the survey." }),
    )
      .jpeg({ quality: 88, progressive: true })
      .toBuffer();
    await fs.writeFile(siteCardPath, brandCard);
  } else {
    await fs.copyFile(staticCardPath, siteCardPath);
  }

  // The sitemap and the robots file, from the same route table the app uses.
  const entries = site.buildSitemapEntries(site.PUBLIC_ROUTES, ORIGIN);
  const sitemapPath = path.join(dist, "sitemap.xml");
  if (entries.length) {
    await fs.writeFile(sitemapPath, site.buildSitemapXml(entries), "utf8");
  } else {
    // An empty <urlset> is a Search Console warning rather than a sitemap, so
    // nothing is written when the table lists no page. A file left over from an
    // earlier build goes with it: a stale map is worse than no map, because a
    // crawler would keep following it.
    await fs.rm(sitemapPath, { force: true });
    console.log("[seo] the route table lists no public page, so sitemap.xml was not written");
  }
  await fs.writeFile(
    path.join(dist, "robots.txt"),
    site.buildRobotsTxt(ORIGIN, site.APP_ONLY_PREFIXES, site.PUBLIC_ROUTES),
    "utf8",
  );

  await printStaticHead(site);
  await printRouteDocuments(site);

  console.log(
    entries.length
      ? `[seo] sitemap (${entries.length} urls), robots.txt and the brand share card written to dist`
      : "[seo] robots.txt and the brand share card written to dist; there is no sitemap to write",
  );
}

await main();
