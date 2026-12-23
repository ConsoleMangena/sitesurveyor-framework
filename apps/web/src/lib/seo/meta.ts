/**
 * The head tags a public page needs, and the structured data that goes with
 * them.
 *
 * Search engines read the HTML, but chat clients, Slack, WhatsApp and X do not
 * run JavaScript — they read whatever the server sent. So the same records
 * have to exist twice: written into the document by {@link usePageMeta} for
 * crawlers that render, and printed into the static head for the ones that
 * cannot. These builders are what both sides share.
 */

import { DEFAULT_SHARE_IMAGE, SITE_NAME, SITE_TAGLINE } from "./routes.ts";

export interface JsonLd {
  "@context": "https://schema.org";
  "@type": string;
  [key: string]: unknown;
}

export interface PageMeta {
  /** Document title. */
  title: string;
  /** Meta description, and the body of the social share. */
  description: string;
  /** Path from the site root, e.g. "/journal/a-post". */
  path: string;
  /** Share image path, relative to the site root. */
  image?: string;
  /** Open Graph type. Articles carry a published date; pages do not. */
  type?: "website" | "article";
  /** Structured data to publish alongside the tags. */
  jsonLd?: JsonLd | JsonLd[];
  /** Keep the page out of the index. Used for signed-in surfaces. */
  noindex?: boolean;
}

/** Join an origin and a path into an absolute URL. */
export function absoluteUrl(origin: string, path: string): string {
  const base = origin.replace(/\/+$/, "");
  if (!path) return base;
  return path.startsWith("/") ? `${base}${path}` : `${base}/${path}`;
}

/**
 * The organisation the site belongs to. Search engines use this to connect the
 * pages to each other and to the brand.
 *
 * The repository and the record are the addresses `CITATION.cff` publishes, so
 * a crawler can tie this name to that work and not just to the name; the
 * founder is the person the same file names as its author.
 */
export function organizationJsonLd(origin: string): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: origin,
    slogan: SITE_TAGLINE,
    logo: absoluteUrl(origin, "/logo.svg"),
    sameAs: [
      "https://github.com/ConsoleMangena/sitesurveyor-framework",
      "https://doi.org/10.5281/zenodo.24288094",
    ],
    founder: { "@type": "Person", name: "Consolation Mangena" },
  };
}

/** The site itself, with its name and the pages it covers. */
export function websiteJsonLd(origin: string): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: SITE_NAME,
    url: origin,
    description: SITE_TAGLINE,
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      url: origin,
    },
  };
}

/** A journal post, with the details a rich result needs. */
export function articleJsonLd(input: {
  origin: string;
  title: string;
  description: string;
  path: string;
  image?: string;
  datePublished: string;
  dateModified?: string;
}): JsonLd {
  const url = absoluteUrl(input.origin, input.path);
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: input.title,
    description: input.description,
    url,
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    datePublished: input.datePublished,
    dateModified: input.dateModified ?? input.datePublished,
    image: [absoluteUrl(input.origin, input.image ?? DEFAULT_SHARE_IMAGE)],
    author: { "@type": "Organization", name: SITE_NAME },
    publisher: {
      "@type": "Organization",
      name: SITE_NAME,
      logo: {
        "@type": "ImageObject",
        url: absoluteUrl(input.origin, "/logo.svg"),
      },
    },
  };
}

export interface Breadcrumb {
  name: string;
  path: string;
}

/** The path a reader took to get here. */
export function breadcrumbJsonLd(origin: string, trail: Breadcrumb[]): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: absoluteUrl(origin, crumb.path),
    })),
  };
}

export interface FaqEntry {
  question: string;
  answer: string;
}

/** The help centre, published as a question-and-answer block. */
export function faqJsonLd(entries: FaqEntry[]): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: entries.map((entry) => ({
      "@type": "Question",
      name: entry.question,
      acceptedAnswer: { "@type": "Answer", text: entry.answer },
    })),
  };
}

/** The list of journal entries, as an item list. */
export function itemListJsonLd(
  origin: string,
  items: { name: string; path: string }[],
): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      url: absoluteUrl(origin, item.path),
    })),
  };
}

/**
 * The preprint's Highwire tags, which are what Google Scholar reads.
 *
 * Scholar does not run the app and ignores Open Graph: it looks for
 * `citation_*` in the bytes the server sent. Every value here is the one
 * `CITATION.cff` publishes for its preferred citation, so the page and the
 * record cannot disagree about which paper this is.
 */
export function paperCitationTags(origin: string): {
  name: string;
  content: string;
}[] {
  const title =
    "SiteSurveyor: A Hybrid On-Chain/Off-Chain Architecture for Secure and Verifiable Surveying Systems";
  const author = "Mangena, Consolation";
  const date = "2026";
  const doi = "10.5281/zenodo.24288094";

  return [
    { name: "citation_title", content: title },
    { name: "citation_author", content: author },
    { name: "citation_publication_date", content: date },
    // Absolute, never a path: Scholar discards a record whose PDF address is
    // relative, because it has no host to fetch the file from.
    {
      name: "citation_pdf_url",
      content: absoluteUrl(origin, "/paper/sitesurveyor-preprint.pdf"),
    },
    { name: "citation_doi", content: doi },
    { name: "citation_language", content: "en" },
    // The Dublin Core tags repeat the citation ones: a consumer that reads the
    // older vocabulary has to see the same paper, not a second one.
    { name: "dc.title", content: title },
    { name: "dc.creator", content: author },
    { name: "dc.date", content: date },
  ];
}
