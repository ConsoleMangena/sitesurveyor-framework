import type { ReactNode } from "react";
import { PublicHeader } from "./PublicHeader.tsx";
import { PublicFooter } from "./PublicFooter.tsx";
import { PublicWebOnly } from "./PublicWebOnly.tsx";

interface PublicPageProps {
  section?: string;
  children: ReactNode;
}

/** Shared public header and footer. `/` stays public; the app lives at `/workspace`. */
export function PublicPage({ section, children }: PublicPageProps) {
  return (
    <PublicWebOnly>
      <div className="web3-surface">
        <a
          href="#public-main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow focus:ring-2 focus:ring-ring"
        >
          Skip to main content
        </a>
        <PublicHeader section={section} showSkipLink={false} />
        <main id="public-main-content" tabIndex={-1}>
          {children}
        </main>
        <PublicFooter />
      </div>
    </PublicWebOnly>
  );
}
