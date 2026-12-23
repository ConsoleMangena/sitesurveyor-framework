import { Link } from "react-router-dom";

import { LegalDraftNotice } from "../../components/legal/LegalDraftNotice.tsx";
import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicSection } from "../../components/shared/PublicSection.tsx";
import { usePageMeta } from "../../hooks/usePageMeta.ts";
import {
  LEGAL_EFFECTIVE_DATE,
  PRIVACY_POLICY,
  legalEffectiveDateLabel,
} from "../../lib/legal/documents.ts";

/**
 * The public Privacy Policy, at /privacy.
 *
 * Same frame and the same content module as the terms page: the copy lives in
 * `lib/legal/documents.ts`, the draft notice in `LegalDraftNotice`, and this
 * file only decides how a document is laid out on the page.
 *
 * `noindex` on purpose: a draft under review should not be crawled as if it
 * were the published policy. Signing the copy off means removing the flag and
 * adding the route to `lib/seo/routes.ts`.
 */
export default function PrivacyPage() {
  usePageMeta({
    title: "Privacy Policy — SiteSurveyor",
    description:
      "Draft privacy policy for SiteSurveyor: what is collected, who receives it, how long it is kept, and the choices you have.",
    path: "/privacy",
    noindex: true,
  });

  return (
    <PublicPage section="Privacy Policy">
      <PublicSection>
        <article className="mx-auto w-full max-w-[72ch]">
          <header>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              {PRIVACY_POLICY.title}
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
            {PRIVACY_POLICY.summary}
          </p>

          {PRIVACY_POLICY.sections.map((section) => (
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
