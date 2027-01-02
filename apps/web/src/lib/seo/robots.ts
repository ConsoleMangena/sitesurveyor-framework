/**
 * `robots.txt`, built from the route table and the list of app-only paths.
 *
 * Disallowing a path keeps a crawler from spending its budget on it, but it
 * does not stop the URL appearing in results as a bare link — and a crawler
 * that is forbidden to fetch a page cannot read a `noindex` tag on it either.
 * So the two files do different jobs and both are needed: this one keeps the
 * crawl out of the signed-in surfaces, and the tag the app writes is what
 * actually keeps an address off the results page.
 *
 * Nothing in this repository sends `X-Robots-Tag`, although a `Disallow` line
 * here would be the natural place to mirror one. If the deployment adds the
 * header, it wins over both of them.
 */

import { absoluteUrl } from "./meta.ts";
import type { PublicRoute } from "./routes.ts";

/**
 * The robots document.
 *
 * Every public route is written as an explicit `Allow:` before the `Disallow:`
 * block. `robots.txt` settles a conflict in favour of the longest matching
 * rule, and ties in favour of the least restrictive one, so the explicit allow
 * keeps a public page crawlable even when it sits under a prefix that is
 * disallowed later — and because both lists arrive here from the same route
 * table, a page cannot be public in one file and blocked in the other. A
 * `routes` list that is empty leaves the document as it was.
 */
export function buildRobotsTxt(
  origin: string,
  disallow: string[],
  routes: PublicRoute[] = [],
): string {
  const lines = ["User-agent: *", "Allow: /"];
  for (const route of routes) {
    // The root is the opening `Allow:` line already; listing it twice would be
    // a duplicate directive in a file crawlers parse literally.
    if (route.path === "/") continue;
    lines.push(`Allow: ${route.path}`);
  }
  for (const path of disallow) {
    lines.push(`Disallow: ${path}`);
  }
  lines.push("", `Sitemap: ${absoluteUrl(origin, "/sitemap.xml")}`, "");
  return lines.join("\n");
}
