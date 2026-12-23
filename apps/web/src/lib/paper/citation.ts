/**
 * The preprint's own record: what it is called, who wrote it, where it lives
 * and what it says.
 *
 * Every value here is copied from `CITATION.cff` at the repository root, which
 * is the machine-readable deposit record — the `preferred-citation` block for
 * the paper, the top-level `authors` block for the author and her ORCID, and
 * the abstract verbatim. Nothing is inferred and nothing is completed: a field
 * the citation file does not carry is left out of this object rather than
 * filled in from somewhere else.
 *
 * Both places therefore have to change together. Editing the title, the DOI,
 * the year or the abstract means editing `CITATION.cff` and this file in the
 * same breath; the paper page and the citation tags an index reads are both
 * built from this object, so a value that drifts here is a value that drifts
 * on the page and in the citation record at once.
 */

import { WHITE_PAPER_PDF_URL, WHITE_PAPER_URL } from "../../config/links.ts";

export interface PaperAuthor {
  /** Given names, as the citation file spells them. */
  givenNames: string;
  /** Family name, as the citation file spells it. */
  familyNames: string;
  /** The author's affiliation in the citation file. */
  affiliation: string;
  /** The author's ORCID, as the resolvable URL the citation file stores. */
  orcid: string;
}

export interface PaperMetadata {
  /** `preferred-citation.title`, the title typeset on the front page. */
  title: string;
  author: PaperAuthor;
  /** `preferred-citation.year`. The only date the citation file gives the paper. */
  year: number;
  /** `preferred-citation.doi`, bare, without the resolver prefix. */
  doi: string;
  /** The same DOI as the address a reader clicks. */
  doiUrl: string;
  /**
   * The paper as the app serves it, from `public/paper/`.
   *
   * The citation file gives the absolute form of this path in
   * `preferred-citation.url`; the path is what the app itself links to.
   */
  pdfPath: string;
  /** `repository-code`: where the software the paper describes is kept. */
  repositoryUrl: string;
  /** `url`: the project's own site. */
  siteUrl: string;
  /** The abstract verbatim, as one folded paragraph, exactly as it is deposited. */
  abstract: string;
}

/**
 * The DOI as the citation file stores it, written once so the resolver form
 * below cannot drift. The two addresses below it — where the PDF is served and
 * where the DOI resolves — are the app's own link constants rather than a
 * second copy, so the page, the sidebar and the share card cannot disagree
 * about either.
 */
const PAPER_DOI = "10.5281/zenodo.24288094";

export const PAPER: PaperMetadata = {
  title:
    "SiteSurveyor: A Hybrid On-Chain/Off-Chain Architecture for Secure and Verifiable Surveying Systems",
  author: {
    givenNames: "Consolation",
    familyNames: "Mangena",
    affiliation: "Eineva Labs",
    orcid: "https://orcid.org/0009-0006-2708-914X",
  },
  year: 2026,
  doi: PAPER_DOI,
  doiUrl: WHITE_PAPER_URL,
  pdfPath: WHITE_PAPER_PDF_URL,
  repositoryUrl: "https://github.com/ConsoleMangena/sitesurveyor-framework",
  siteUrl: "https://sitesurveyor.tech",
  abstract:
    "A reference implementation of an evidence-anchoring record for professional " +
    "service work: projects, jobs, quotes, invoices, evidence and payments kept in one " +
    "tenant-scoped PostgreSQL workspace guarded by row-level security, with wallet " +
    "sign-in, stablecoin settlement and a wallet-signed SHA-256 anchor for each " +
    "delivered file recorded in an append-only ledger. An AI assistant reaches the same " +
    "records only through a typed, allowlisted tool surface, reads its own writes back " +
    "and confirms destructive operations. The raster engine that produces most of the " +
    "anchored files runs in a desktop sandbox and appears as an appendix to the " +
    "accompanying paper; the service marketplace earlier versions of this software " +
    "shipped has been removed from the schema rather than hidden.",
};
