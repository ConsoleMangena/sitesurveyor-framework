import type { ReactNode } from "react";

import { PublicPage } from "../../components/shared/PublicPage.tsx";
import { PublicSection } from "../../components/shared/PublicSection.tsx";

/**
 * The Academy, at /academy, for a reader whose session already exists.
 *
 * This page used to be a subdomain of its own — `academy.sitesurveyor.tech`,
 * one hand-written HTML file with its own stylesheet and its own idea of who
 * was reading. It is a route inside the app now, and the subdomain only 301s
 * here. That move is the whole point: behind `ProtectedRoute` the page is
 * served from the portal's own origin, so the session and the row-level rules
 * that already stand in front of the workspace stand in front of this too,
 * rather than being re-argued on a second host.
 *
 * The copy is the static page's, ported rather than rewritten: the three
 * tracks and their descriptions, the quiz rule, the page-by-page reader, the
 * reading points, the certificate. The buttons are the one thing that did not
 * come across — "Create account", "Read the design" and "View the source"
 * pointed at a sign-up screen, a repository and a second copy of the same
 * claim, and a reader who is already signed in needs none of them. Nothing
 * has been added to replace them, because a page that sells an account to
 * someone who has one is the mistake this route exists to avoid.
 *
 * The page describes the curriculum as designed. It is not a course player:
 * the app ships no academy surface yet, so there is no enrolment, no lesson
 * list and no progress to show, and the opening says so instead of offering to
 * start something that is not there.
 */

/**
 * One card of the curriculum grids.
 *
 * The tracks are numbered where this material came from ("Track 01"), and the
 * ordinal is drawn above the title rather than folded into it: a screen reader
 * meets the number first and the name second, which is the order the
 * curriculum reads in.
 */
interface AcademyCardContent {
  /** The ordinal, on the items the static page numbers. */
  readonly label?: string;
  readonly title: string;
  readonly body: string;
}

/** The four facts the old page put under its heading, kept as they read there. */
const HIGHLIGHTS = [
  "3 tracks",
  "Quiz in every module",
  "100% to pass",
  "Verifiable certificate",
] as const;

/** What the curriculum teaches, in the tracks the static page draws. */
const TRACKS: readonly AcademyCardContent[] = [
  {
    label: "Track 01",
    title: "Foundations",
    body: "Find your way around the workspace before you run a job in it.",
  },
  {
    label: "Track 02",
    title: "Running the work",
    body: "Projects, Earth Observation, market and logistics — the tools you use daily.",
  },
  {
    label: "Track 03",
    title: "Growing your practice",
    body: "Money, credits and the professional face you show the market.",
  },
];

/**
 * What a module is made of.
 *
 * The two cards keep the static page's model — a lesson read page by page, and
 * a quiz that has to be answered completely — and lose its sentence about
 * signed-out visitors, who no longer reach this page at all.
 */
const MODULES: readonly AcademyCardContent[] = [
  {
    title: "Lessons you can read",
    body: "The reader presents each lesson page by page, the way a course is worked through, not as one endless scroll.",
  },
  {
    title: "Quizzes that mean something",
    body: "The pass bar is 100%. Taking a quiz, earning reading points and claiming the certificate are recorded against your account.",
  },
];

/**
 * How progress is kept: per account, per page of a lesson.
 *
 * The status line in the opening covers this section as much as the others —
 * it is the design the curriculum follows, not a surface the app ships.
 */
const PROGRESS: readonly AcademyCardContent[] = [
  {
    title: "Page-by-page reading points",
    body: "Each page of a lesson carries reading points, recorded as you work through the reader — so progress reflects the whole module, not a single click at the end.",
  },
  {
    title: "Submodules",
    body: "Courses break into submodules with their own reading pages and quizzes, so a long subject is worked one piece at a time.",
  },
];

/** One card: the label where the item is numbered, the title, the paragraph. */
function CurriculumCard({ label, title, body }: AcademyCardContent) {
  return (
    <div className="rounded-lg border border-border p-4">
      {label ? (
        <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </p>
      ) : null}
      <h3 className="mt-1 text-base font-semibold text-foreground">{title}</h3>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{body}</p>
    </div>
  );
}

interface AcademySectionProps {
  /** The small label above the heading, as the static page set one. */
  readonly eyebrow: string;
  readonly title: string;
  readonly children: ReactNode;
}

/** One section of the page: its label, its heading, then whatever it holds. */
function AcademySection({ eyebrow, title, children }: AcademySectionProps) {
  return (
    <section className="mt-12">
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground">
        {eyebrow}
      </p>
      <h2 className="mt-2 text-lg font-semibold text-foreground sm:text-xl">{title}</h2>
      {children}
    </section>
  );
}

export default function AcademyPage() {
  return (
    <PublicPage section="Academy">
      <PublicSection>
        <article className="mx-auto w-full max-w-3xl">
          <header>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
              Master the tools, earn the certificate
            </h1>
            <p className="mt-3 max-w-[62ch] text-base leading-relaxed text-foreground">
              Free, hands-on training that empowers you to master
              SiteSurveyor&apos;s modern tools. A quiz in every module, and a
              verifiable certificate when you finish the curriculum.
            </p>
            {/* The one line the gating earns: a reader arrives through the
                portal's session, and the material is theirs because of it. */}
            <p className="mt-4 text-sm text-muted-foreground">
              The material is for signed-in accounts — it sits behind the same
              session as the workspace.
            </p>
          </header>

          <ul className="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
            {HIGHLIGHTS.map((highlight) => (
              <li key={highlight}>{highlight}</li>
            ))}
          </ul>

          <p className="mt-6 max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
            Status: the curriculum is not shipped yet. This page describes the
            design it follows — the tracks, the quiz rule, the reader model and
            the certificate.
          </p>

          <AcademySection eyebrow="The curriculum" title="Three tracks, one curriculum">
            <div className="mt-5 grid gap-4 sm:grid-cols-3">
              {TRACKS.map((track) => (
                <CurriculumCard key={track.title} {...track} />
              ))}
            </div>
          </AcademySection>

          <AcademySection eyebrow="The modules" title="A quiz in every module">
            <p className="mt-3 max-w-[68ch] text-base leading-relaxed text-foreground">
              Each module carries its own questions. A quiz is passed only with
              every question correct — a certificate means mastery, not
              attendance.
            </p>
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {MODULES.map((module) => (
                <CurriculumCard key={module.title} {...module} />
              ))}
            </div>
          </AcademySection>

          <AcademySection
            eyebrow="Reading & progress"
            title="Progress that follows your account"
          >
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {PROGRESS.map((item) => (
                <CurriculumCard key={item.title} {...item} />
              ))}
            </div>
          </AcademySection>

          <AcademySection eyebrow="The certificate" title="Verifiable, and earned">
            <p className="mt-3 max-w-[68ch] text-base leading-relaxed text-foreground">
              Everyone who finishes the curriculum earns the certificate —
              including those who finished before certificates existed. The name
              on it is yours, and the record is kept per account.
            </p>
            <p className="mt-3 max-w-[68ch] text-base leading-relaxed text-foreground">
              The pass bar: <strong className="font-semibold">100%</strong> in
              every module&apos;s quiz. Anything less keeps the module open and
              the certificate waiting.
            </p>
          </AcademySection>

          <AcademySection
            eyebrow="Who it is for"
            title="Free, hands-on training for the surveying trade"
          >
            <p className="mt-3 max-w-[68ch] text-base leading-relaxed text-foreground">
              The curriculum is organised the way the work is: find your feet,
              run the work, then grow the practice around it.
            </p>
            <p className="mt-3 max-w-[68ch] text-base leading-relaxed text-foreground">
              The training arm of SiteSurveyor, an open-source initiative and
              Eineva Labs product.
            </p>
          </AcademySection>

          <AcademySection
            eyebrow="The workspace"
            title="The workspace is what the curriculum trains you on"
          >
            <p className="mt-3 max-w-[68ch] text-base leading-relaxed text-foreground">
              Every track runs on the workspace you are already in. Foundations
              takes you around it before you run a job in it; Running the work
              covers the tools you use daily — projects, Earth Observation,
              market and logistics; Growing your practice covers money, credits
              and the professional face you show the market.
            </p>
            <p className="mt-3 max-w-[68ch] text-base leading-relaxed text-foreground">
              Courses are data: the workspace&apos;s admin editor curates them,
              so the curriculum grows with the product instead of shipping
              frozen.
            </p>
          </AcademySection>
        </article>
      </PublicSection>
    </PublicPage>
  );
}
