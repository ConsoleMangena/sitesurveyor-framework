/**
 * Maps `sitesurveyor://app/…` deep-link paths (the shell navigates the window to
 * them verbatim) onto the SPA's `?view=` routing.
 */

const PATH_VIEWS: Record<string, string> = {
  "/dashboard": "dashboard",
  "/projects": "projects",
  "/billing": "billing",
  "/settings": "settings",
  "/marketplace": "marketplace",
  "/transport": "transport",
  "/surveys": "surveys",
  "/academy": "academy",
  "/assistant": "assistant",
  "/notifications": "notifications",
};

/**
 * If the current location is a deep-linked in-app path the SPA router does not
 * know, rewrite it to the equivalent `/?view=…` URL (keeping the query string,
 * which is where payment returns and auth callbacks carry their tokens).
 * Returns true when a rewrite happened.
 */
export function applyDeepLinkRouting(): boolean {
  if (typeof window === "undefined") return false;
  const { pathname, search } = window.location;
  if (pathname === "/" || pathname === "/index.html") return false;

  // Already an SPA route (e.g. the auth bridge forwards /auth/callback).
  if (pathname.startsWith("/auth/")) return false;

  // Payment return: sitesurveyor://app/payment/return?pesepay=wallet-return&deposit=…
  if (pathname === "/payment/return") {
    window.location.replace(`/?view=billing${search}`);
    return true;
  }

  const view = PATH_VIEWS[pathname];
  if (view) {
    window.location.replace(`/?view=${view}${search}`);
    return true;
  }

  // /project/<id>, /survey/<id>: open the section with the record highlighted.
  const record = /^\/(project|survey)\/([0-9a-f-]{36})/.exec(pathname);
  if (record) {
    const [, kind, id] = record;
    const view = kind === "project" ? "projects" : "surveys";
    window.location.replace(`/?view=${view}&open=${id}${search}`);
    return true;
  }

  return false;
}
