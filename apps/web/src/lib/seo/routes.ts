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

/**
 * What the site is, in one sentence.
 *
 * This is the description the committed head in `index.html` carries, kept here
 * so the document the build script writes for a site with no landing route and
 * the one committed in the template say the same thing.
 */
export const SITE_DESCRIPTION =
  "One open workspace that runs a survey job from quote to cash, with the crew, site files and evidence connected throughout.";

/** The share card used when a route has no image of its own. */
export const DEFAULT_SHARE_IMAGE = "/og/site.jpg";

/**
 * Every page that is meant to be found by a search engine, in sitemap order.
 *
 * Membership is the rule. A path listed here is public: it gets a canonical of
 * its own, a head built from the record below, a line in `sitemap.xml` and an
 * explicit `Allow:` in `robots.txt` — all of them from this one edit. A path
 * that is not listed is treated as a signed-in surface and kept out of the
 * index: a `noindex` tag written by the app, and a `Disallow` line in
 * `robots.txt` built from {@link APP_ONLY_PREFIXES}.
 *
 * What the table cannot express is a per-token page, such as the shared-survey
 * view, where there is one address per token and nothing static to list.
 *
 * Descriptions are lifted from what the pages actually say. Nothing here
 * promises a feature that is not shipped.
 */
export const PUBLIC_ROUTES: PublicRoute[] = [
  {
    // The landing page. Without this entry the build warns that the table has no
    // landing route and gives the site a head but no canonical and no sitemap
    // line — the one page that everything else hangs from was the only one a
    // crawler could not find by following the sitemap.
    path: "/",
    title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
    priority: 1,
    changefreq: "weekly",
  },
  {
    path: "/paper",
    title: "The SiteSurveyor white paper",
    description:
      "The SiteSurveyor white paper: an evidence-anchoring record for professional service work, with a wallet-signed SHA-256 digest recorded per delivered file.",
    priority: 0.8,
    changefreq: "yearly",
  },
  {
    path: "/terms",
    title: "Terms of Service — SiteSurveyor",
    description:
      "Draft terms for using SiteSurveyor: your account, workspace data, payments, AI features, survey accuracy and liability.",
    priority: 0.3,
    changefreq: "yearly",
  },
  {
    path: "/privacy",
    title: "Privacy Policy — SiteSurveyor",
    description:
      "Draft privacy policy for SiteSurveyor: what is collected, who receives it, how long it is kept, and the choices you have.",
    priority: 0.3,
    changefreq: "yearly",
  },
];

/**
 * Paths that exist only for signed-in people. Every one of them is written as
 * a `Disallow:` line in `robots.txt`, and the app also marks anything outside
 * {@link PUBLIC_ROUTES} `noindex`, so a crawler neither spends its budget on
 * the sign-in pages nor lists them as results.
 *
 * A `Disallow:` line alone would not stop a bare URL appearing in the results,
 * which is why the tag matters: a crawler that never fetches the page cannot
 * read a directive on it. Nothing in this repository sends `X-Robots-Tag` — if
 * the deployment ever adds one, it takes precedence over both.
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
