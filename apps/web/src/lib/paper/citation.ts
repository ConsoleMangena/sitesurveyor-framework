/**
 * The preprint's own record: what it is called, who wrote it, where it lives
 * and what it says.
 *
 * Two sources, and they have to agree. The bibliographic values come from
 * `CITATION.cff` at the repository root, which is the machine-readable deposit
 * record: the `preferred-citation` block for the paper, and the top-level
 * `authors` block for the author and her ORCID. The abstract comes from the
 * manuscript itself, `paper/main.tex`, because it is the text printed on the
 * paper's front page.
 *
 * That distinction matters. The top-level `abstract` in `CITATION.cff`
 * describes the software, not the paper, so it must not be published as the
 * paper's abstract: a reader would be shown one abstract while the PDF they
 * download opens with another, and a citation index would record the wrong
 * one. The paper's abstract lives in `preferred-citation.abstract` instead.
 *
 * All three places therefore change together: the manuscript, `CITATION.cff`
 * and this file. Editing the title, the DOI, the year or the abstract means
 * editing all three in the same breath, because the paper page and the
 * citation tags an index reads are both built from this object.
 *
 * Nothing is inferred and nothing is completed: a field the sources do not
 * carry is left out of this object rather than filled in from somewhere else.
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
   * The public download URL for the deposited `paper/framework.pdf`.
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
    "A field survey leaves a trail: a quote, a crew schedule, observations, " +
    "photographs, CAD drawings, an invoice, a payment. In most practices that " +
    "trail is broken across paper field books, spreadsheets, shared drives and " +
    "separate accounting software, so the deliverable handed to a client can no " +
    "longer be tied to the record it came from. We built SiteSurveyor to close " +
    "that gap, and this paper reports it as a security-engineering problem " +
    "rather than a geospatial one: who can reach a record, what a third party " +
    "can verify about a file once it leaves, and how much a model may do to the " +
    "record unattended. The system is an open-source reference architecture, " +
    "released as a multi-tenant workspace where projects, jobs, quotes, " +
    "invoices, evidence and payments share one PostgreSQL database guarded by " +
    "row-level security. Confidential files stay off-chain. Solana is used only " +
    "where the database cannot give the guarantee on its own: wallet sign-in, " +
    "stablecoin settlement, and wallet-signed SHA-256 digests that let a third " +
    "party confirm a file is byte-identical to the one anchored, without seeing " +
    "its contents. Every anchoring attempt, success or failure, lands in an " +
    "append-only ledger whose chain-reached rows database triggers refuse to " +
    "delete, reset or reassign. An AI assistant works the same records through " +
    "a typed, allowlisted tool surface, reads back what it wrote, and asks " +
    "before deleting anything. This paper gives the design, maps the " +
    "cybersecurity risks of surveying practice onto the controls that answer " +
    "them, states plainly what an anchored digest does not prove, and lists the " +
    "automated checks (1,392 TypeScript tests, 173 edge-function test cases, " +
    "272 engine tests, 38 protocol-server tests and 53 model-contract checks, " +
    "at commit f882cae) that hold those claims to account. Three pieces are " +
    "meant to be lifted out and reused: the tenant-scoped data core, the " +
    "anchoring service, and the allowlisted agent tool surface.",
};
