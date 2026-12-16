import type { ReactNode } from "react";
import AuthBackground from "../AuthBackground";
import SessionExpiredBanner from "../SessionExpiredBanner";
import AuthStoreNotice from "./AuthStoreNotice";
import { ThemeToggle } from "../theme/ThemeToggle";
import { cn } from "@/lib/utils";

export interface AuthShellProps {
  /** Page heading rendered above the working column. */
  title?: string;
  /** One-line subtitle rendered under the brand block. */
  description?: ReactNode;
  children: ReactNode;
  /** Widen the column's measure for the screens that work a wider field. */
  wide?: boolean;
  /**
   * Render the SiteSurveyor wordmark. Pages that show the brand in their own
   * content pass false and render it themselves.
   */
  showBrand?: boolean;
  /** Extra content pinned under the working column (cross-links, escape routes). */
  footer?: ReactNode;
  className?: string;
}

/**
 * Shared frame for every authentication screen: one calm page, not a pane.
 * The page is a single centred measure — a slim top bar (market escape, theme
 * toggle), the working column (brand moment, heading, controls), and a footer
 * band — over the faint drafting-board backdrop. The document scrolls
 * naturally; there is no boxed sheet with its own scroller.
 *
 * Each page supplies its own content so it can own its form state, validation
 * and loading states; this component owns only the chrome around it, which
 * is what keeps the seven screens visually identical.
 */
export default function AuthShell({
  title,
  description,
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
        <ThemeToggle />
      </header>

      <main className="auth-stage">
        <div className={cn("auth-col", wide && "auth-col--wide", className)}>
          {showBrand ? (
            <div className="auth-brand">
              {/* The official lockup draws the mark *and* the name, so it is
                  set alone: an <h1> beside it would say SiteSurveyor twice.
                  The name stays in the tree — for screen readers and for the
                  document outline — but not on the glass. */}
              <img
                src="/logo.svg"
                alt=""
                aria-hidden="true"
                className="auth-brand-lockup"
                width={200}
                height={138}
                decoding="async"
              />
              <h1 className="sr-only">SiteSurveyor</h1>
              {description ? (
                <p className="auth-tagline">{description}</p>
              ) : null}
            </div>
          ) : null}

          {/* The page heading is independent of the brand block: pages that
              render their own brand (the wallet screen) still need one. */}
          {title || (!showBrand && description) ? (
            <div className="auth-head">
              {title ? <h2 className="auth-title">{title}</h2> : null}
              {!showBrand && description ? (
                <p className="auth-tagline">{description}</p>
              ) : null}
            </div>
          ) : null}

          {/* Landing here with a stale token is the commonest way a reader
              meets this page, so the reason is stated in the column, above
              the form, rather than as an overlay over it. */}
          <SessionExpiredBanner />
          <AuthStoreNotice />

          {children}
        </div>
      </main>

      {footer ? <footer className="auth-foot">{footer}</footer> : null}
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
