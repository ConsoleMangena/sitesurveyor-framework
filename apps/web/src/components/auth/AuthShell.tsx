import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Store } from "lucide-react";
import AuthBackground from "../AuthBackground";
import BlocksAnimation from "./BlocksAnimation";
import { ThemeToggle } from "../theme/ThemeToggle";
import { cn } from "@/lib/utils";
import { isDesktopShell } from "@/lib/platform";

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
 * Shared frame for every authentication screen: the sheet is split like a
 * plan — a decorative animation on the left, the working column
 * (brand, heading, controls, escape hatch) on the right.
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

      <div className="auth-sheet">
        <aside className="auth-plat" aria-hidden="true">
          <BlocksAnimation />
        </aside>

        <section className="auth-side">
          <header className="auth-side-bar">
            {!isDesktopShell() && (
              <Link to="/market" className="auth-escape" aria-label="Surveyor's Market">
                <Store className="size-4" aria-hidden="true" />
                <span className="auth-escape-full">Surveyor's Market</span>
                <span className="auth-escape-short">Market</span>
              </Link>
            )}
            <ThemeToggle />
          </header>

          <div className={cn("auth-side-body", wide && "auth-side-body--wide", className)}>
            {showBrand ? (
              <div className="auth-brand">
                <img
                  src="/logo.svg"
                  alt=""
                  className="auth-brand-mark"
                  width={34}
                  height={34}
                />
                <div className="auth-brand-text">
                  <h1 className="auth-wordmark">SiteSurveyor</h1>
                  {description ? (
                    <p className="auth-tagline">{description}</p>
                  ) : null}
                </div>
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

            {children}
          </div>

          {footer ? <footer className="auth-side-foot">{footer}</footer> : null}
        </section>
      </div>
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
