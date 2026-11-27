/**
 * SiteSurveyor Academy curriculum logic.
 *
 * Lesson and quiz content lives only in the database (public.academy_courses,
 * created and published by platform admins from the admin panel) — there is
 * no built-in seed course list anymore. What is stored per user is their
 * progress (public.academy_progress) and, once every published course is
 * passed, their certificate (public.academy_certificates).
 *
 * The helpers below are pure: scoring a quiz, computing progress and
 * deciding certificate eligibility never touch the network, so they are unit
 * tested directly and reused by the page and the repository. They all take
 * the lesson list as a parameter so they work against the DB-loaded courses.
 */

export interface QuizQuestion {
  question: string;
  /** Four options; `answer` is the index of the correct one. */
  options: [string, string, string, string];
  answer: number;
  /** Shown after submitting, right or wrong, so a retake teaches something. */
  explain: string;
}

export interface AcademyLesson {
  id: string;
  track: string;
  title: string;
  minutes: number;
  summary: string;
  /** Short walkthrough steps of the tool the lesson is about. */
  steps: string[];
  quiz: QuizQuestion[];
  /* ── Rich content (optional; admin-editable courses) ─────────────────── */
  level?: string;
  tags?: string[];
  /** Hero video URL (YouTube or any https URL), embedded above the lesson. */
  videoUrl?: string | null;
  videoTitle?: string;
  blocks?: CourseBlock[];
  resources?: CourseResource[];
  /** Ordered submodules splitting the course body into titled sections. */
  submodules?: CourseSubmodule[];
  /** Optional prerequisite course id — the lesson stays locked until its quiz is passed. */
  prerequisiteId?: string | null;
}

/** One structured content block of a course body. */
export type CourseBlock =
  | { type: "paragraph"; text: string }
  | { type: "heading"; text: string }
  | { type: "list"; items: string[] }
  | { type: "video"; url: string; title?: string }
  | { type: "image"; url: string; caption?: string }
  | { type: "callout"; tone: "info" | "warning" | "success"; text: string };

/** An external link attached to a course (download, docs, tool). */
export interface CourseResource {
  label: string;
  url: string;
  /** Optional cover picture shown on the resource card and on the full-page reader. */
  imageUrl?: string | null;
  /** Optional one-liner shown under the label on the card and reader page. */
  description?: string | null;
}

/**
 * One submodule of a course — a titled section with its own summary, content
 * blocks ("the text") and its own quiz questions (e.g. a management course
 * split into People / Money / Delivery, each ending in its own questions).
 * Submodules render as collapsible sections inside the lesson, Udemy-style.
 * A submodule carries blocks, a quiz, or both.
 */
export interface CourseSubmodule {
  id: string;
  title: string;
  summary?: string;
  blocks: CourseBlock[];
  quiz: QuizQuestion[];
}

/** Progress-row key for a submodule quiz: "<courseId>#<submoduleId>". */
export function submoduleProgressKey(courseId: string, submoduleId: string): string {
  return `${courseId}#${submoduleId}`;
}

/**
 * Converts a YouTube watch/share/shorts URL into its embed URL.
 * Returns null for anything that is not a YouTube link (callers then render
 * the raw link instead of an iframe).
 */
export function youtubeEmbedUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  const match = trimmed.match(
    /(?:youtube\.com\/(?:watch\?[^#]*v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/i,
  );
  if (!match) return null;
  return `https://www.youtube.com/embed/${match[1]}`;
}

/** True when a URL can be safely embedded as a media iframe. */
export function isEmbeddableVideoUrl(url: string | null | undefined): boolean {
  return youtubeEmbedUrl(url) !== null;
}

export interface AcademyTrack {
  id: string;
  label: string;
  blurb: string;
}

/** A quiz is passed only with every question correct — a certificate means mastery. */
export const QUIZ_PASS_PERCENT = 100;

export const ACADEMY_TRACKS: AcademyTrack[] = [
  {
    id: "foundations",
    label: "Foundations",
    blurb: "Find your way around the workspace before you run a job in it.",
  },
  {
    id: "work",
    label: "Running the work",
    blurb: "Projects, Earth Observation, market and logistics — the tools you use daily.",
  },
  {
    id: "practice",
    label: "Growing your practice",
    blurb: "Money, credits and the professional face you show the market.",
  },
];



export function lessonsForTrack(
  trackId: string,
  lessons: readonly AcademyLesson[] = [],
): AcademyLesson[] {
  return lessons.filter((lesson) => lesson.track === trackId);
}

function prettifyTrackId(trackId: string): string {
  const words = trackId.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Derives the track list from the lessons themselves, so admin-created courses
 * under a brand-new track still render as a section. Known track ids keep
 * their curated label and blurb; unknown ones get a prettified id.
 */
export function groupLessonsByTrack(
  lessons: readonly AcademyLesson[],
): AcademyTrack[] {
  const known = new Map(ACADEMY_TRACKS.map((track) => [track.id, track]));
  const seen = new Set<string>();
  const tracks: AcademyTrack[] = [];
  for (const lesson of lessons) {
    if (seen.has(lesson.track)) continue;
    seen.add(lesson.track);
    const curated = known.get(lesson.track);
    tracks.push(
      curated
        ? { ...curated }
        : {
            id: lesson.track,
            label: prettifyTrackId(lesson.track),
            blurb: "Courses in this track.",
          },
    );
  }
  return tracks;
}

/* ── Pure progress logic ─────────────────────────────────────────────────── */

/** Shape of one row of public.academy_progress (only the fields the UI needs). */
export interface AcademyProgressRow {
  lesson_id: string;
  quiz_score: number;
  attempts: number;
  completed_at: string;
  /** Reading points earned by finishing course pages (0 on quiz-only rows). */
  points?: number;
}

/** Points awarded for finishing one course page in the page-by-page reader. */
export const PAGE_POINTS = 10;

/** Progress-row key for a finished reader page: "<courseId>#page-<index>". */
export function pageProgressKey(courseId: string, pageIndex: number): string {
  return `${courseId}#page-${pageIndex}`;
}

/** True when a progress row is a reader page (never a quiz pass). */
export function isPageRow(lessonId: string): boolean {
  return /#page-\d+$/.test(lessonId);
}

/** Total reading points across all of a user's progress rows. */
export function totalPoints(rows: AcademyProgressRow[]): number {
  return rows.reduce((sum, row) => sum + (row.points ?? 0), 0);
}

/** Pages of the page-by-page reader: the course overview, then each submodule. */
export interface CoursePage {
  id: string;
  title: string;
  summary?: string;
  blocks: CourseBlock[];
}

export function coursePages(lesson: AcademyLesson): CoursePage[] {
  const pages: CoursePage[] = [];
  const overviewBlocks: CourseBlock[] = [
    { type: "paragraph", text: lesson.summary },
    ...(lesson.blocks ?? []),
  ];
  if (overviewBlocks.length > 1 || (lesson.blocks ?? []).length > 0) {
    pages.push({ id: "overview", title: "Course overview", blocks: overviewBlocks });
  }
  for (const [index, submodule] of (lesson.submodules ?? []).entries()) {
    pages.push({
      id: submodule.id || `sm-${index}`,
      title: submodule.title,
      summary: submodule.summary,
      blocks: submodule.blocks ?? [],
    });
  }
  if (pages.length === 0) {
    pages.push({ id: "overview", title: lesson.title, blocks: [{ type: "paragraph", text: lesson.summary }] });
  }
  return pages;
}

/** Percent of questions answered correctly, 0–100. Unanswered counts wrong. */
export function scoreQuiz(lesson: Pick<AcademyLesson, "quiz">, answers: Array<number | null>): number {
  if (lesson.quiz.length === 0) return 0;
  const correct = lesson.quiz.reduce(
    (sum, question, index) => sum + (answers[index] === question.answer ? 1 : 0),
    0,
  );
  return Math.round((correct / lesson.quiz.length) * 100);
}

export function isPassingScore(score: number): boolean {
  return score >= QUIZ_PASS_PERCENT;
}

export interface AcademyProgressSummary {
  total: number;
  completed: number;
  percent: number;
  passedLessonIds: string[];
  averageScore: number;
}

export function summarizeProgress(
  rows: AcademyProgressRow[],
  lessons: readonly AcademyLesson[] = [],
): AcademyProgressSummary {
  const index = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  const passed = rows.filter((row) => {
    const lesson = index.get(row.lesson_id);
    return lesson !== undefined && isPassingScore(row.quiz_score);
  });
  const total = lessons.length;
  const completed = passed.length;
  return {
    total,
    completed,
    percent: total === 0 ? 0 : Math.round((completed / total) * 100),
    passedLessonIds: passed.map((row) => row.lesson_id),
    averageScore:
      passed.length === 0
        ? 0
        : Math.round(passed.reduce((sum, row) => sum + row.quiz_score, 0) / passed.length),
  };
}

/** True when every lesson in the curriculum has a passing row. */
export function isAcademyComplete(
  rows: AcademyProgressRow[],
  lessons: readonly AcademyLesson[] = [],
): boolean {
  const index = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  const passed = new Set(
    rows
      .filter((row) => {
        const lesson = index.get(row.lesson_id);
        return lesson !== undefined && isPassingScore(row.quiz_score);
      })
      .map((row) => row.lesson_id),
  );
  // An empty curriculum is never "complete" — otherwise a learner would be
  // certified before any course is published.
  return lessons.length > 0 && lessons.every((lesson) => passed.has(lesson.id));
}

/** Mean best score across passed lessons — the number printed on the certificate. */
export function finalScore(
  rows: AcademyProgressRow[],
  lessons: readonly AcademyLesson[] = [],
): number {
  return summarizeProgress(rows, lessons).averageScore;
}

/* ── Certificate number ──────────────────────────────────────────────────── */

const CERT_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Certificate numbers are public handles (verifiable through
 * public.academy_certificate_verify), so they are random, unambiguous
 * (no 0/O or 1/I) and carry the SSA prefix, e.g. SSA-4K7Q2M9XWD.
 */
export function newCertificateNo(random: () => string = () => crypto.randomUUID()): string {
  const raw = random().replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  let body = "";
  for (let i = 0; i < 10 && body.length < 10; i += 1) {
    const char = raw[i];
    body += CERT_ALPHABET.includes(char) ? char : CERT_ALPHABET[i % CERT_ALPHABET.length];
  }
  while (body.length < 10) body += CERT_ALPHABET[Math.floor(Math.random() * CERT_ALPHABET.length)];
  return `SSA-${body.slice(0, 5)}-${body.slice(5)}`;
}
