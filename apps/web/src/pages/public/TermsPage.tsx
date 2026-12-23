import { Link } from "react-router-dom";

import { LegalDraftNotice } from "../../components/legal/LegalDraftNotice.tsx";
import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicSection } from "../../components/shared/PublicSection.tsx";
import { usePageMeta } from "../../hooks/usePageMeta.ts";
import {
  LEGAL_EFFECTIVE_DATE,
  TERMS_OF_SERVICE,
  legalEffectiveDateLabel,
} from "../../lib/legal/documents.ts";

/**
 * The public Terms of Service, at /terms.
 *
 * Rendered from `lib/legal/documents.ts` rather than written into the JSX, so
 * the copy has one home. The frame is the public one (`PublicPage` +
 * `PublicSection`) because this is a page a signed-out visitor reads, and the
 * measure is held to a prose width at every size — the 390 px case included.
 *
 * `noindex` on purpose: a draft under review should not be crawled as if it
 * were the published terms. When the copy is signed off, removing the flag and
 * adding the route to `lib/seo/routes.ts` is what puts it in the sitemap.
 */
export default function TermsPage() {
  usePageMeta({
    title: "Terms of Service — SiteSurveyor",
    description:
      "Draft terms for using SiteSurveyor: your account, workspace data, payments, AI features, survey accuracy and liability.",
    path: "/terms",
    noindex: true,
  });

  return (
    <PublicPage section="Terms of Service">
      <PublicSection>
        <article className="mx-auto w-full max-w-[72ch]">
          <header>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              {TERMS_OF_SERVICE.title}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Last updated{" "}
              <time dateTime={LEGAL_EFFECTIVE_DATE}>
                {legalEffectiveDateLabel()}
              </time>
            </p>
          </header>

          <div className="mt-6">
            <LegalDraftNotice />
          </div>

          <p className="mt-6 text-base leading-relaxed text-foreground">
            {TERMS_OF_SERVICE.summary}
          </p>

          {TERMS_OF_SERVICE.sections.map((section) => (
            <section key={section.heading} className="mt-8">
              <h2 className="text-lg font-semibold text-foreground sm:text-xl">
                {section.heading}
              </h2>
              {section.paragraphs.map((paragraph, index) => (
                <p
                  key={`${section.heading}-p${index}`}
                  className="mt-3 text-base leading-relaxed text-foreground"
                >
                  {paragraph}
                </p>
              ))}
              {section.bullets?.length ? (
                <ul className="mt-3 list-disc space-y-2 pl-5 text-base leading-relaxed text-foreground">
                  {section.bullets.map((bullet, index) => (
                    <li key={`${section.heading}-b${index}`}>{bullet}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ))}

          <p className="mt-10 border-t border-border pt-6 text-sm">
            <Link
              to="/login"
              className="font-medium text-foreground underline underline-offset-4 hover:text-primary focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Back to sign in
            </Link>
          </p>
        </article>
      </PublicSection>
    </PublicPage>
  );
}
