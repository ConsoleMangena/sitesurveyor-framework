import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import AuthBackground from "../AuthBackground";
import SessionExpiredBanner from "../SessionExpiredBanner";
import AuthStoreNotice from "./AuthStoreNotice";
import AuthDownloads from "./AuthDownloads";
import { ThemeToggle } from "../theme/ThemeToggle";
import { cn } from "@/lib/utils";

export interface AuthShellProps {
  /** Page heading rendered at the top of the card. */
  title?: string;
  /** One-line subtitle rendered under the heading. */
  description?: ReactNode;
  /**
   * Rendered on the heading's own line, right-aligned — the template's
   * "Already have an account?" / "Don't have an account?" slot.
   */
  headingAside?: ReactNode;
  children: ReactNode;
  /** Widen the card for the screens that work a wider field. */
  wide?: boolean;
  /**
   * Render the SiteSurveyor lockup in the page chrome. Pages that show the
   * brand in their own content pass false and render it themselves.
   */
  showBrand?: boolean;
  /**
   * Extra content rendered in the band under the card, after the downloads
   * (cross-links, escapes). The band itself is always drawn, so a page's own
   * footer text has somewhere to sit even when this build offers no download.
   */
  footer?: ReactNode;
  className?: string;
}

/**
 * Shared frame for every authentication screen, following the Mantis auth
 * layout: the brand lockup in the page chrome, a single shadowed card centred
 * over a blurred brand backdrop, and a footer band beneath it.
 *
 * The card is the template's `AuthCard` — no border, a soft shadow, and the
 * template's own measures (400px on a phone, 475px from `sm`, 16/24/32/40px of
 * padding by breakpoint). `wide` widens it for the two-column signup form.
 *
 * Each page supplies its own content so it can own its form state, validation
 * and loading states; this component owns only the chrome around it, which is
 * what keeps the eight screens visually identical.
 *
 * The band under the card holds what a visitor can take without an account —
 * the Windows build — so a reader who arrived to sign in can still install the
 * app. The paper is not offered here: `/paper` is the page for it, with the
 * abstract, the citation and the DOI in view before anything is downloaded.
 */
export default function AuthShell({
  title,
  description,
  headingAside,
  children,
  showBrand = true,
  wide = false,
  footer,
  className,
}: AuthShellProps) {
  return (
    <div className="auth-board">
      <AuthBackground />

      <header className="auth-topbar">
        {showBrand ? (
          <Link to="/login" className="auth-brand" aria-label="SiteSurveyor home">
            {/* The official lockup draws the mark *and* the name, so it is set
                alone: an <h1> beside it would say SiteSurveyor twice. The name
                stays in the tree — for screen readers and for the document
                outline — but not on the glass. */}
            <img
              src="/logo.svg"
              alt=""
              aria-hidden="true"
              className="auth-brand-lockup"
              width={200}
              height={138}
              decoding="async"
            />
          </Link>
        ) : (
          <span aria-hidden="true" />
        )}
        <ThemeToggle />
      </header>

      <main className="auth-stage">
        <div className={cn("auth-col", wide && "auth-col--wide", className)}>
          {showBrand ? <h1 className="sr-only">SiteSurveyor</h1> : null}

          {/* Landing here with a stale token is the commonest way a reader
              meets this page, so the reason is stated once, at the top of the
              card and above the heading — the first thing read, not an
              interruption between the title and the form. */}
          <SessionExpiredBanner />

          {/* The heading is independent of the brand block: pages that render
              their own brand (the wallet screen) still need one. */}
          {title || description ? (
            <div className="auth-head">
              {title || headingAside ? (
                <div className="auth-head-row">
                  {title ? <h2 className="auth-title">{title}</h2> : null}
                  {headingAside ? (
                    <div className="auth-head-aside">{headingAside}</div>
                  ) : null}
                </div>
              ) : null}
              {description ? <p className="auth-tagline">{description}</p> : null}
            </div>
          ) : null}

          <AuthStoreNotice />

          {children}
        </div>
      </main>

      <footer className="auth-foot">
        <AuthDownloads />
        {footer}
      </footer>
    </div>
  );
}

/**
 * The monument marker used by the state screens (verify, callback, sent,
 * done). A ruled square with an inset second rule — the mark a surveyor
 * draws around a recovered corner — rather than a generic tinted circle.
 */
export function AuthMark({
  tone = "primary",
  children,
}: {
  tone?: "primary" | "danger" | "success";
  children: ReactNode;
}) {
  return (
    <span className="auth-mark" data-tone={tone} aria-hidden="true">
      {children}
    </span>
  );
}

/** Ruled divider with a drafting annotation in the middle. The annotation is
 *  the point of it, so it stays readable text — `role="separator"` would
 *  claim an empty structural rule and drop the words from the tree. */
export function AuthRule({ children }: { children: ReactNode }) {
  return <p className="auth-rule">{children}</p>;
}
