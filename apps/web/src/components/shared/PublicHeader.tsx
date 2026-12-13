import { type ReactNode } from "react";
import { Link } from "react-router-dom";
import { BrandMark } from "../brand/BrandMark.tsx";
import { ThemeToggle } from "../theme/ThemeToggle.tsx";
import { useAuthStore } from "../../lib/auth/auth-store.ts";

interface PublicHeaderProps {
  section?: string;
  /** Page tools, when a public surface needs one. */
  actions?: ReactNode;
  /** Signed-in account menu supplied by pages that have one. */
  account?: ReactNode;
  /** Set false when the page shell owns an equivalent skip link. */
  showSkipLink?: boolean;
}

/**
 * Minimal top bar for the last public chrome (the shared-survey token view):
 * brand, page actions, theme toggle and the door to the system. The marketing
 * navigation is gone with the public site.
 */
export function PublicHeader({ section, actions, account, showSkipLink = true }: PublicHeaderProps) {
  const user = useAuthStore((state) => state.user);

  return (
    <>
      {showSkipLink ? (
        <a
          href="#public-main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow focus:ring-2 focus:ring-ring"
        >
          Skip to main content
        </a>
      ) : null}
      <header className="public-site-header" data-account={user && account ? "true" : undefined}>
      <div className="public-site-header-inner">
        <div className="public-site-header-left">
          <Link to="/" aria-label="SiteSurveyor home" className="web3-brand">
            <BrandMark className="web3-brand-logo" />
            {section ? <span className="sr-only">: {section}</span> : null}
          </Link>
        </div>

        <div className="public-site-actions">
          {actions}
          <ThemeToggle className="size-9" />
          {user && account ? account : (
            <Link to={user ? "/workspace" : "/login"} className="public-sign-in-link">
              {user ? "Open workspace" : "Sign in"}
            </Link>
          )}
          <Link to={user ? "/workspace" : "/signup"} className="public-header-cta">
            {user ? "Workspace" : "Get started"}
          </Link>
        </div>
      </div>
    </header>
    </>
  );
}
