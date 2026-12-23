/**
 * Keep the app out of the index, except on the pages that are meant to be in it.
 *
 * A path is indexable only when the route table publishes it. Everything else
 * is a signed-in surface or an address nothing claims: the root, which
 * redirects to the sign-in page, and the catch-all, which renders the
 * not-found screen for a typo or a dead link. The app answers all of those
 * with the shell and an HTTP 200 — a soft 404 as far as a crawler is
 * concerned — so the instruction has to be written into the document.
 *
 * Be precise about what actually enforces this. No `X-Robots-Tag` is set
 * anywhere in this repository, and nothing here adds one: the two guarantees
 * are the `robots.txt` the build emits, which keeps a crawler off the
 * signed-in prefixes, and the tag this hook writes, which is the only thing
 * that keeps an address out of the results page — `Disallow` on its own
 * leaves the bare URL eligible. If a deployment ever puts the header on these
 * responses it wins over both, because a header is seen before any bytes of
 * the document are.
 *
 * Public pages are left alone: they write their own `robots` tag, and
 * touching it here would overwrite theirs.
 */

import { useEffect } from "react";
import { useLocation } from "react-router-dom";

import { findPublicRoute } from "../lib/seo/routes.ts";

export function useNoIndexAppRoutes(): void {
  const { pathname } = useLocation();

  useEffect(() => {
    // A published page owns its robots tag, its canonical address and its
    // share card. Return before any of that is touched — and before the
    // canonical is dropped, since on a public page it points at the right
    // address and is exactly what should stay.
    if (findPublicRoute(pathname)) return;

    let meta = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "robots");
      document.head.appendChild(meta);
    }
    meta.setAttribute("content", "noindex, nofollow");

    // The static head names the landing page as canonical. On a signed-in
    // surface, or on an address that is not a page at all, that would point
    // the crawler at something it is not looking at, so the claim is dropped
    // instead of restated.
    document.head.querySelector('link[rel="canonical"]')?.remove();
  }, [pathname]);
}
