/**
 * The public surface of the site, and the only part of it a search engine is
 * meant to see.
 *
 * This table is the single source of truth for the pages that belong in the
 * sitemap, the canonical tags and the social share cards. The runtime writes
 * the same records into the document head, and the build script reads them to
 * emit `sitemap.xml` — so a page cannot be in one and missing from the other.
 *
 * Descriptions are lifted from what the pages actually say. Nothing here
 * promises a feature that is not shipped.
 */

export type ChangeFreq = "daily" | "weekly" | "monthly" | "yearly";

export interface PublicRoute {
  /** Path from the site root, always with a leading slash. */
  path: string;
  /** The document title, as it should read in a browser tab and a search result. */
  title: string;
  /** The meta description. Kept inside the length search engines display. */
  description: string;
  /** Share image path, relative to the site root. */
  image?: string;
  /** Sitemap priority, 0–1. The landing page is the one everything else hangs from. */
  priority?: number;
  /** How often the page changes, for the sitemap. */
  changefreq?: ChangeFreq;
}

export const SITE_NAME = "SiteSurveyor";

export const SITE_TAGLINE = "Plan the work. Prove the survey.";

/** The share card used when a route has no image of its own. */
export const DEFAULT_SHARE_IMAGE = "/og/site.jpg";

/**
 * The canonical, indexable pages, in sitemap order. The app is a system now:
 * the marketing pages moved to the standalone description repositories
 * (sitesurveyor-portfolio, sitesurveyor-marketplace, sitesurveyor-academy),
 * and the only public surface left — the shared-survey token view — is
 * per-token, so it cannot be listed. The table stays the single source of
 * truth; when a static public page returns, it returns here first.
 */
export const PUBLIC_ROUTES: PublicRoute[] = [];

/**
 * Paths that exist only for signed-in people. They are disallowed in
 * `robots.txt` and answered with `X-Robots-Tag: noindex` by the server, so a
 * crawler never lists the sign-in pages as results.
 */
export const APP_ONLY_PREFIXES = [
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/auth",
  "/onboarding",
  "/account",
  "/workspace",
];

/** The route table entry for a path, if it is one of the public pages. */
export function findPublicRoute(path: string): PublicRoute | undefined {
  return PUBLIC_ROUTES.find((route) => route.path === path);
}

/** True for the signed-in surfaces, which are kept out of the index. */
export function isAppOnlyPath(path: string): boolean {
  return APP_ONLY_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}
