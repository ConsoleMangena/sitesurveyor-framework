/**
 * The text of the two public legal documents, in one place.
 *
 * The page components render this as plain headings, paragraphs and bullets,
 * so the copy can be edited here without touching JSX, and a change shows up
 * on both the route and any future export of the same text.
 *
 * Status: **draft**. Nothing here has been reviewed by a lawyer. Every
 * sentence that describes what the software does is taken from this
 * repository (DESIGN.md, README.md, SECURITY.md, USER_GUIDE.md, PRICING.md,
 * the Supabase schema and the client source). Anything the repository cannot
 * answer — a legal entity, a governing law, a retention period, a contact
 * address — is left as a visible `[TO CONFIRM: …]` marker rather than
 * guessed. Find every one of them with `grep -rn "TO CONFIRM" src/lib/legal`.
 */

/** The date both documents take effect. Shown as "Last updated". */
export const LEGAL_EFFECTIVE_DATE = "2026-12-23";

/** Draft until a reviewer signs the copy off. Drives the on-page notice. */
export const LEGAL_REVIEW_STATUS = "draft";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * `LEGAL_EFFECTIVE_DATE` as the pages print it: "23 December 2026".
 *
 * Built from the parts rather than through `toLocaleDateString`, so the same
 * words appear in every browser, in the build and in a test.
 */
export function legalEffectiveDateLabel(): string {
  const [year, month, day] = LEGAL_EFFECTIVE_DATE.split("-").map(Number);
  return `${day} ${MONTH_NAMES[month - 1]} ${year}`;
}

export interface LegalSection {
  /** Rendered as the section's `h2`. */
  heading: string;
  /** One or more paragraphs, in order. */
  paragraphs: string[];
  /** Optional list under the paragraphs. */
  bullets?: string[];
}

export interface LegalDocument {
  /** Rendered as the page's `h1`. */
  title: string;
  /** The opening statement: draft status and what the document covers. */
  summary: string;
  sections: LegalSection[];
}

/**
 * Terms of Service.
 *
 * The payments, AI and accuracy sections are the ones that must stay close to
 * the implementation: a claim the product does not support is worse than no
 * claim at all.
 */
export const TERMS_OF_SERVICE: LegalDocument = {
  title: "Terms of Service",
  summary:
    "These are the terms for using SiteSurveyor. This is a draft prepared for review: it is not yet " +
    "a binding agreement, and it should not be relied on until it has been checked and published. It " +
    "describes how the service is meant to work, who owns what, and what the software does not do. " +
    "Anything this repository cannot answer is marked [TO CONFIRM].",
  sections: [
    {
      heading: "Who these terms are between",
      paragraphs: [
        "SiteSurveyor is the software in this repository: a multi-tenant workspace that keeps a " +
          "project's quotes, jobs, evidence, files, invoices and payments in one PostgreSQL database, " +
          "with Solana used for wallet sign-in, prepaid settlement and file-integrity anchors.",
        "The software is open source under the MIT licence. These terms are about the hosted service " +
          "you are using — the deployment whose pages you reached — not about the source code, " +
          "which you may run under that licence without these terms.",
        "In these terms, \"we\" and \"the operator\" mean whoever runs the deployment you are using. " +
          "If you are using a deployment run by your employer or another organisation, that " +
          "organisation is the operator for you.",
        "[TO CONFIRM: legal entity name and registered address]",
      ],
    },
    {
      heading: "Creating your account",
      paragraphs: [
        "You create an account with an email address and password, or with GitHub. When you sign up " +
          "with an email address and password, we send a confirmation link to that address before the " +
          "account can be used. Signing in with a Solana wallet is also supported.",
        "You are responsible for the credentials on your account and for the wallet you connect. " +
          "Transactions are signed by that wallet, so anyone who can sign with it can act as you. " +
          "Tell us promptly if you think someone else has access to your account or wallet.",
        "A workspace has a person who owns it and other members with roles that decide what they can " +
          "see and change. Only give access to people who should have it.",
      ],
    },
    {
      heading: "Who may use the service",
      paragraphs: [
        "You must be able to enter into a contract to accept these terms. If you sign up on behalf " +
          "of a firm or another organisation, you confirm that you may agree to these terms for it.",
        "[TO CONFIRM: minimum age for an account, and whether the service may be offered to consumers or only to businesses]",
      ],
    },
    {
      heading: "Your workspace data, and who owns it",
      paragraphs: [
        "The records in your workspace belong to the customer whose workspace it is. That is you, " +
          "or the organisation whose workspace you joined. We process those records only to run the " +
          "service: to store them, show them to the people you have given access to, act on your " +
          "instructions, and keep the audit and payment trails the application needs.",
        "Tenant tables are protected by PostgreSQL row-level security, and file objects are held in " +
          "per-workspace storage. That is an access control, not a change of ownership: we do not " +
          "become the owner of your projects, files or client records by storing them.",
        "You must have the right to upload what you upload, including any consent needed from a " +
          "client or landowner for the data you record about them. We do not acquire that permission " +
          "on your behalf.",
      ],
    },
    {
      heading: "Acceptable use",
      paragraphs: [
        "Use the service for professional work you are allowed to do, and do not:",
      ],
      bullets: [
        "upload or store material you do not have the right to hold, or use the service to break a duty of confidence;",
        "try to reach a workspace, project or file that you have not been given access to, or test the database's row-level security without written permission;",
        "probe, scan or load the service in a way that degrades it for other tenants;",
        "misrepresent an anchored digest, a payment reference or a satellite reading as something it is not (see the section below on readings and integrity);",
        "delete or edit records that you have a legal or contractual duty to keep — the assistant can delete records once you confirm, and that deletion is real;",
        "use the assistant to break these terms, including to work around a permission you were not given.",
      ],
    },
    {
      heading: "Payments",
      paragraphs: [
        "Invoices can be settled through PesePay (cards and mobile money), by a USDC transfer from " +
          "your own Solana wallet, or from a prepaid USD balance. Card and mobile money checkout is " +
          "completed on PesePay's page, and the service records the provider's reference against the " +
          "invoice.",
        "A USDC payment is an on-chain transfer that your wallet signs and pays the network fee for. " +
          "It cannot be reversed once the network confirms it, and the transaction is public: the " +
          "amount, the wallets involved and the signature can be read by anyone. Settlement runs on " +
          "the Solana cluster the deployment configures; a deployment with development defaults uses " +
          "the devnet and does not move real value.",
        "PesePay checkout runs against a sandbox in development. A sandbox payment proves nothing " +
          "about money changing hands, and a pending transaction is not a settled one. [TO CONFIRM: " +
          "which deployments accept live payments rather than sandbox ones]",
        "You may not use a wallet or payment instrument you are not authorised to use, and you are " +
          "responsible for any tax that applies to what you buy.",
      ],
    },
    {
      heading: "Prepaid balance and storage packages",
      paragraphs: [
        "The prepaid USD balance is a credit inside your workspace, not a bank deposit. Its balance " +
          "settles USD invoices and package purchases only. Deposits into the balance cannot be " +
          "refunded or withdrawn. [TO CONFIRM: any validity period for the balance, and whether a " +
          "balance can be transferred to another workspace]",
        "Storage is sold as a timed package: it adds an allowance to your workspace for a set number " +
          "of days, and the allowance ends with that period. The application does not delete your " +
          "files automatically when an allowance expires, so what happens to files that no longer fit " +
          "the allowance is a policy question: [TO CONFIRM: what happens to stored files that exceed " +
          "the allowance after a storage package ends]",
        "Where a payment has to come back, the PesePay integration exposes no refund call. A platform " +
          "administrator records the refund after it has been settled with the provider, and the " +
          "credits, storage or balance that the purchase granted are taken back — no more than the " +
          "workspace still holds. [TO CONFIRM: refund policy, including any statutory cancellation " +
          "right]",
      ],
    },
    {
      heading: "AI-assisted features",
      paragraphs: [
        "The assistant reaches your workspace only through an allowlisted set of tools over allowlisted " +
          "tables. It reads back what it writes before reporting success, and it asks you to confirm " +
          "a destructive delete. Those controls bound what it can do; they do not make its output " +
          "true.",
        "Prompts, conversation history and the tool context fetched for a turn are sent to the AI " +
          "provider the deployment configures, with no provider key in the browser. The default " +
          "provider in this repository is NVIDIA NIM, and the code also carries a second provider " +
          "path. Check your own client obligations before you submit restricted information to any " +
          "assistant.",
        "Verify coordinates, datums, units, totals, dates and record identifiers before you rely on " +
          "them. AI output is not a substitute for a licensed surveyor or independent QA, and the " +
          "assistant cannot draft: it reads CAD drawings and does not act on them.",
      ],
    },
    {
      heading: "Survey readings, geospatial data and file integrity",
      paragraphs: [
        "Satellite and geodetic readings can be wrong, out of date, or too coarse for the decision in " +
          "front of you. Geodetic sources describe a region rather than a contact: a gravity model at " +
          "roughly 60 km and a mascon at roughly 300 km are not site measurements.",
        "Heights need one datum to be comparable. The engine removes the geoid undulation before it " +
          "compares heights, and records what it removed and where the value came from. With no geoid " +
          "grid provisioned it estimates the offset from the area and labels the reading as an " +
          "estimate, and a difference too large to be a geoid is reported as a disagreement rather " +
          "than absorbed. Treat a reading that carries a datum you did not expect as one to check.",
        "An anchor proves one thing: the bytes you present are the bytes whose SHA-256 digest the " +
          "wallet signed, at the slot the transaction recorded. It does not prove who produced the " +
          "file, that the survey is correct, or who owns the land. A digest is not a title deed, and " +
          "the repository does not claim that it is.",
        "The application does not certify survey accuracy and is not a substitute for licensed survey " +
          "work, statutory quality assurance or the professional standards that apply to you. Nothing " +
          "in these terms transfers that work to us, and you remain responsible for the professional " +
          "judgement you sign. [TO CONFIRM: whether any reliance on readings or output is permitted, " +
          "and whether a professional-use restriction applies]",
      ],
    },
    {
      heading: "Availability and changes to the service",
      paragraphs: [
        "The service is offered as it is and as it is available. We do not state a service level in " +
          "this draft: [TO CONFIRM: service availability commitment, if any]",
        "The application can change, and some of its screens say so. Tools marked as coming soon do " +
          "not work yet. The application's service worker caches static assets and public files so a " +
          "page can open offline, but authenticated responses are not cached, so a cached screen is not " +
          "evidence that a remote operation succeeded. The Earth Observation Sandbox is a desktop " +
          "feature: the browser app has no engine to run it against.",
        "We may fix, change or withdraw a feature. We may also change how a payment rail, a provider or " +
          "a cluster is configured, because the deployment reads that configuration from its " +
          "environment.",
      ],
    },
    {
      heading: "Suspending or ending your access",
      paragraphs: [
        "You can end your use at any time. Deleting your account from the profile settings " +
          "permanently deletes your account, profile, embedded wallet, and the workspaces and data " +
          "you own; the application asks you to type a confirmation before it does so.",
        "Some things cannot be undone by deletion. A Memo written to Solana is part of the ledger, " +
          "and the network does not remove an existing Memo. An anchored digest therefore stays " +
          "public after your account is gone.",
        "We may suspend or end access for a material breach of these terms, or where the law requires " +
          "it. [TO CONFIRM: notice period and process for suspending or ending an account]",
      ],
    },
    {
      heading: "Liability",
      paragraphs: [
        "Nothing in these terms excludes a liability that cannot be excluded by law, including " +
          "liability for fraud or for death and personal injury caused by negligence.",
        "Subject to that, we do not promise that the service or any reading, report, assistant answer " +
          "or payment record is accurate, complete or fit for a particular purpose, and we are not " +
          "liable for the decisions you take on the strength of them. [TO CONFIRM: the liability cap " +
          "and the exclusions that apply, and whether they differ for consumers and businesses]",
      ],
    },
    {
      heading: "Governing law and disputes",
      paragraphs: [
        "Which law applies, and where a dispute is heard, depend on where the operator is established " +
          "and where you are. This repository does not record that, so it is not filled in here.",
        "[TO CONFIRM: governing law, the courts that hear disputes, and whether a mediation or arbitration step applies first]",
      ],
    },
    {
      heading: "Changes to these terms",
      paragraphs: [
        "The date at the top of this page is the date this version took effect. When the terms change, " +
          "that date changes with them, and the text that changed is the text you should read again.",
        "This is a draft, so the first published version is still to come. [TO CONFIRM: how far in " +
          "advance a change is notified, and by what route]",
      ],
    },
    {
      heading: "Contact",
      paragraphs: [
        "Questions about these terms, and any notice you are required to give us, go to: [TO CONFIRM: " +
          "contact email address for legal notices]",
        "To report a security problem rather than a legal one, follow the reporting notes in this " +
          "repository's SECURITY.md, and do not put credentials or client data in the report.",
      ],
    },
  ],
};

/**
 * Privacy Policy.
 *
 * Every recipient named here is one the code demonstrably talks to. A complete
 * sub-processor list needs the operator's own contracts, so it stays a
 * placeholder.
 */
export const PRIVACY_POLICY: LegalDocument = {
  title: "Privacy Policy",
  summary:
    "This policy explains what SiteSurveyor collects, who receives it, and what you can do about it. " +
    "This is a draft prepared for review: it is not yet a binding statement of practice, and it " +
    "should not be relied on until it has been checked and published. Anything this repository " +
    "cannot answer is marked [TO CONFIRM].",
  sections: [
    {
      heading: "Who is responsible for your data",
      paragraphs: [
        "\"We\" and \"the operator\" mean whoever runs the deployment you are using. The software is " +
          "open source: if you run your own copy, you are the operator of your copy and this policy " +
          "describes the application's behaviour rather than your own obligations.",
        "For the records inside your workspace, the customer whose workspace it is decides what is " +
          "recorded and who may see it; we process those records to run the service. [TO CONFIRM: " +
          "legal entity name and registered address, and whether the operator is a controller or a " +
          "processor for each type of record]",
      ],
    },
    {
      heading: "What we collect, and why",
      paragraphs: [
        "We collect what the application needs to sign you in, keep your workspace separate from " +
          "everyone else's, and keep the records you ask it to keep. In practice that is:",
      ],
      bullets: [
        "account details — your name, email address, account type (personal or business) and, for a business account, the company name you enter, so the account and its workspace can exist and be shown back to you;",
        "the sign-in method you choose — a password handled by Supabase Auth, a GitHub identity, or a Solana wallet address; a wallet address is public by nature, and it is the identity the chain records;",
        "workspace membership and your role in it, so row-level security can decide what you may open;",
        "the operational records you create — projects, jobs, quotes, invoices, contacts, field observations and their attachments — because that record is the product;",
        "your files, stored in Supabase Storage, with their metadata in the database, so you can retrieve them and prove they have not changed;",
        "file digests and anchor records — an attachment identifier and a SHA-256 digest, plus the transaction signature, slot and fee when an anchor is confirmed;",
        "assistant conversations, their summaries and any structured memory you ask it to keep, so the conversation has context;",
        "payment records — PesePay references and statuses, Solana signatures and amounts, purchase and refund records — because a payment has to be reconciled;",
        "preferences held in your browser, such as theme, layout, the last project you opened and any cached device location, so the app opens where you left it;",
        "a profile photo, if you upload one, into a private bucket scoped to your user id.",
      ],
    },
    {
      heading: "What becomes public on the Solana blockchain",
      paragraphs: [
        "Anchoring writes a short Memo to Solana, signed and fee-paid by the wallet you connect. In the " +
          "default hash-only mode the Memo carries the attachment identifier, the record's SHA-256 " +
          "digest, and the transaction itself; the file's contents and your project data do not go on " +
          "chain. In the opt-in full-file mode the Memo additionally carries the manifest digest and " +
          "the chunk count, and the encrypted chunk copies stay in Supabase Storage, not on chain.",
        "The chain is public and permanent. Anyone can read a Memo and associate it with an " +
          "attachment identifier, and the Solana network does not remove an existing Memo — not when " +
          "you delete a file, and not when you delete your account. Do not treat an anchor as a place " +
          "to hide information.",
      ],
    },
    {
      heading: "Who receives your data",
      paragraphs: [
        "The application talks to these recipients. Each one receives only the part of the record it " +
          "needs for the task described:",
      ],
      bullets: [
        "Supabase — the database, file storage and authentication behind the workspace, including the profile, workspace membership, operational records and uploaded files;",
        "PesePay — the card and mobile money checkout: the amount, the invoice or package reference and the contact details the checkout asks for, so the payment can be taken and reconciled;",
        "the Solana network — the anchor Memo, the transfer you sign, the wallets involved, and the transaction metadata that follows from them; it is public by design;",
        "the AI provider the deployment configures — the prompt, the conversation history and the tool context for each assistant turn (see the next section);",
        "the hosting provider that serves the app, whose access logs record ordinary web requests.",
      ],
    },
    {
      heading: "AI features and what leaves your workspace",
      paragraphs: [
        "When you use the assistant, your prompt, the conversation history and the workspace context " +
          "its tools fetch are sent to the configured AI provider. The default provider in this " +
          "repository is NVIDIA NIM; the code also carries a second provider path, so the deployment " +
          "you are using decides which one answers.",
        "The provider's own retention and data-use terms apply to what it receives, and they are not " +
          "set by this application. Check your client obligations before you send restricted " +
          "information to any assistant, and do not put a client's confidential data into a prompt " +
          "unless you are allowed to.",
        "The frontend holds no provider key: the request is made by an authenticated backend " +
          "function, and the model that answers is chosen from a server-side allowlist.",
      ],
    },
    {
      heading: "How long we keep data",
      paragraphs: [
        "Deleting a project, a file or a conversation removes it from your workspace, and deleting " +
          "your account deletes your account, profile, embedded wallet, and the workspaces and data " +
          "you own.",
        "Some copies are governed by a schedule this repository does not state. Backups, provider logs " +
          "and payment records each follow the operator's own rules. [TO CONFIRM: the retention period " +
          "for each type of record, including backups and payment records]",
        "What is not affected by any retention period is the chain: an anchored digest stays public " +
          "for as long as the ledger keeps it. Preference data in your browser lasts as long as the " +
          "cookie or storage entry does — the layout cookie a week, the font choice a year, the cached " +
          "identity until you sign out or clear site data.",
      ],
    },
    {
      heading: "Your choices and rights",
      paragraphs: [
        "You can edit your profile, change your password, remove a file, delete a conversation, and " +
          "delete your account from the settings screen. Deleting the account is the strongest step " +
          "available, and it deletes the data you own in the workspace.",
        "Depending on where you live, you may also have the right to ask for a copy of your data, to " +
          "correct it, to have it erased, to restrict or object to some processing, and to complain to " +
          "a regulator. [TO CONFIRM: how a request is made, the period for answering it, and whether " +
          "any fee applies]",
        "[TO CONFIRM: which supervisory authority or regulator applies]",
        "We do not sell your personal data, and the application ships with no advertising or " +
          "analytics trackers. The parties that receive it are the ones named above, plus the network " +
          "endpoints a feature you use talks to — a Solana RPC endpoint, for example — which see the " +
          "request they are asked to serve.",
      ],
    },
    {
      heading: "Security",
      paragraphs: [
        "Tenant tables are guarded by PostgreSQL row-level security, and repository modules scope " +
          "records by workspace and use the authenticated client rather than a service key. File " +
          "buckets are private, and avatars live in a per-user folder. Password-reset links carry a " +
          "single-use code rather than session tokens in the URL, and session tokens are kept in your " +
          "browser's storage or, in the desktop app, in the operating system's keychain.",
        "No system is completely secure. A passing test or a signed digest proves the properties it " +
          "tests and nothing more, and you should not put data into any service that you could not " +
          "afford to lose. [TO CONFIRM: the incident-notification commitment and its timeframe]",
      ],
    },
    {
      heading: "Cookies and local storage",
      paragraphs: [
        "The application sets a small number of cookies and storage entries, all of them for the " +
          "interface or the session rather than for advertising. There are no third-party advertising " +
          "or analytics cookies in the client code.",
      ],
      bullets: [
        "the layout cookie remembers whether the sidebar was open, and expires after about a week;",
        "the font cookie remembers the typeface you picked, and expires after a year;",
        "the theme entry in local storage remembers light or dark;",
        "a cached identity entry lets the app open offline with your name and workspace already known;",
        "the last project, tab and pane you opened are remembered, and a cached device location is kept if you asked for nearby results;",
        "the session token lives in local storage while \"keep me signed in\" is ticked; untick it and the token moves to session storage, which the tab's close ends; in the desktop app the token goes to the OS keychain instead;",
        "a service worker caches static assets, images and public storage objects so a page can load offline; authenticated API responses are deliberately not cached.",
      ],
    },
    {
      heading: "Children",
      paragraphs: [
        "The service is built for professional survey work and is not intended for children. We do not " +
          "knowingly collect data from a child. [TO CONFIRM: the minimum age for an account, and how " +
          "that age is checked]",
      ],
    },
    {
      heading: "Changes to this policy",
      paragraphs: [
        "The date at the top of this page is the date this version took effect. This is a draft, so " +
          "the first published version is still to come. [TO CONFIRM: how far in advance a change is " +
          "notified, and by what route]",
      ],
    },
    {
      heading: "Contact and complaints",
      paragraphs: [
        "Write to us about anything in this policy: [TO CONFIRM: operator privacy contact and data " +
          "protection officer]",
        "If you are not satisfied with our answer, you can complain to the regulator named above. " +
          "[TO CONFIRM: which supervisory authority or regulator applies]",
      ],
    },
  ],
};
