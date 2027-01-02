import { Download, ExternalLink } from "lucide-react";
import { Link } from "react-router-dom";

import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicSection } from "../../components/shared/PublicSection.tsx";
import { WHITE_PAPER_PDF_FILENAME } from "../../config/links.ts";
import { usePublicMeta } from "../../hooks/usePublicMeta.ts";
import { PAPER } from "../../lib/paper/citation.ts";
import { getPublicWebOrigin } from "../../lib/platform.ts";
import {
  absoluteUrl,
  organizationJsonLd,
  paperCitationTags,
  type JsonLd,
} from "../../lib/seo/meta.ts";

/** The author as a sentence names her: given names, then family name. */
const AUTHOR_NAME = `${PAPER.author.givenNames} ${PAPER.author.familyNames}`;

/** The ORCID without its resolver prefix, for the link's visible label. */
const ORCID_LABEL = PAPER.author.orcid.replace(/^https:\/\/orcid\.org\//, "");

/**
 * The abstract, as paragraphs.
 *
 * The manuscript sets the abstract as one block, so it arrives here as one
 * string. It is split at sentence ends and then grouped into paragraphs of a
 * readable length: no word is rewritten, reordered or dropped, so what a reader
 * and a crawler get is the deposited text, divided so the reading column is not
 * a single wall of type and no paragraph is a lone short sentence.
 */
const ABSTRACT_PARAGRAPHS = groupSentences(PAPER.abstract, 420);

function groupSentences(text: string, maxChars: number): string[] {
  const sentences = text.split(/(?<=\.)\s+/).filter((s) => s.trim().length > 0);
  const paragraphs: string[] = [];
  let current = "";

  for (const sentence of sentences) {
    const candidate = current ? `${current} ${sentence}` : sentence;
    if (current && candidate.length > maxChars) {
      paragraphs.push(current);
      current = sentence;
    } else {
      current = candidate;
    }
  }
  if (current) paragraphs.push(current);

  return paragraphs;
}

/**
 * The Harvard form `README.md` publishes, word for word, with the year and the
 * DOI read from the citation record so the page and the repository cannot
 * print different addresses. The pieces are joined with single spaces, exactly
 * as the README's block quote folds them.
 */
const HARVARD_CITATION = [
  `Mangena, C. (${PAPER.year}) ‘SiteSurveyor: a hybrid on-chain/off-chain`,
  "architecture for secure and verifiable surveying systems’.",
  "Zenodo. Available at:",
  `${PAPER.doiUrl} (Accessed: 16 December 2026).`,
].join(" ");

/**
 * The paper as structured data: the organisation that publishes it and the
 * article itself.
 *
 * A module-level function rather than an inline arrow, because `usePublicMeta`
 * memoises the callback it is handed: a stable identity means the record is
 * serialised once, not on every render.
 */
function paperJsonLd(origin: string): JsonLd[] {
  const url = absoluteUrl(origin, "/paper");
  return [
    organizationJsonLd(origin),
    {
      "@context": "https://schema.org",
      "@type": "ScholarlyArticle",
      headline: PAPER.title,
      name: PAPER.title,
      abstract: PAPER.abstract,
      url,
      mainEntityOfPage: { "@type": "WebPage", "@id": url },
      datePublished: String(PAPER.year),
      inLanguage: "en",
      isAccessibleForFree: true,
      sameAs: [PAPER.doiUrl],
      identifier: {
        "@type": "PropertyValue",
        propertyID: "DOI",
        value: PAPER.doi,
      },
      author: {
        "@type": "Person",
        name: AUTHOR_NAME,
        affiliation: {
          "@type": "Organization",
          name: PAPER.author.affiliation,
        },
        sameAs: [PAPER.author.orcid],
      },
    },
  ];
}

/**
 * The paper, at /paper: the one public page a scholarly index reads.
 *
 * The frame is the same one the terms and privacy pages use (`PublicPage` +
 * `PublicSection`, one `article` holding the measure), because a reader who
 * arrives here from a search result should land on the site they recognise.
 *
 * The citation metadata covers only the original preprint. The
 * venue is Zenodo because that is where the DOI resolves and what the
 * repository's own citation says; the year, the title, the author, the ORCID
 * and the abstract all come from `CITATION.cff` through
 * `lib/paper/citation.ts`. There is no licence line, no volume, no page range
 * and no accepted date, because the citation record names none of them.
 *
 * The abstract is in the HTML rather than behind a toggle: it is the text a
 * search engine and Google Scholar index, and a record whose abstract never
 * reaches the DOM is a record nobody finds.
 */
export default function PaperPage() {
  // The origin has to be read here, outside the callback below: the citation
  // tags are plain options, and Scholar discards a PDF address that is a path.
  const origin = getPublicWebOrigin();

  usePublicMeta("/paper", {
    jsonLd: paperJsonLd,
    extraTags: paperCitationTags(origin),
  });

  return (
    <PublicPage section="White paper">
      <PublicSection>
        <article className="mx-auto w-full max-w-[72ch]">
          <header>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              {PAPER.title}
            </h1>
            <p className="mt-3 text-base text-foreground">{AUTHOR_NAME}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {PAPER.author.affiliation} ·{" "}
              <a
                href={PAPER.author.orcid}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-foreground underline underline-offset-4 hover:text-primary focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                ORCID {ORCID_LABEL}
              </a>
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Preprint · Zenodo · {PAPER.year}
            </p>
          </header>

          <h2 className="mt-8 text-lg font-semibold text-foreground sm:text-xl">
            Abstract
          </h2>
          {ABSTRACT_PARAGRAPHS.map((paragraph, index) => (
            <p
              key={`abstract-p${index}`}
              className="mt-3 text-base leading-relaxed text-foreground"
            >
              {paragraph}
            </p>
          ))}

          <div className="public-home-hero-actions paper-actions">
            <a
              href={PAPER.pdfPath}
              download={WHITE_PAPER_PDF_FILENAME}
              className="public-home-primary"
            >
              <Download className="size-4" aria-hidden="true" />
              Download the PDF
            </a>
            <a
              href={PAPER.doiUrl}
              target="_blank"
              rel="noreferrer"
              className="public-home-secondary"
            >
              <ExternalLink className="size-4" aria-hidden="true" />
              Read it at Zenodo
            </a>
          </div>

          <h2 className="mt-10 text-lg font-semibold text-foreground sm:text-xl">
            How to cite
          </h2>
          <div className="paper-cite">
            <p className="paper-cite-text">{HARVARD_CITATION}</p>
          </div>

          <section aria-labelledby="drafts" className="mt-10 border-t border-border pt-6">
            <h2 id="drafts" className="text-lg font-semibold sm:text-xl">
              Research series · Working drafts
            </h2>
            <p className="mt-3 text-base leading-relaxed">
              Each two-page paper explores one question from the preprint. The Zenodo citation above applies only to the original paper.
            </p>
            <ol className="mt-4 list-decimal space-y-3 pl-5">
              {[
                ["framework", "How can a client verify a delivered survey file?"],
                ["earth-observation", "SiteSurveyor Earth Observation Engine: Open-Source Software Written in Rust"],
                ["bounded-agents", "What can an AI assistant verify after changing a record?"],
              ].map(([slug, question]) => (
                <li key={slug}>
                  <a href={`/paper/${slug}.pdf`} className="font-medium underline underline-offset-4 hover:text-primary">
                    {question} (PDF)
                  </a>
                </li>
              ))}
            </ol>
          </section>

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
