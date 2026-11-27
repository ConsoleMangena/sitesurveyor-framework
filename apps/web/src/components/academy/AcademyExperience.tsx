import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import {
  Award,
  BookOpen,
  CheckCircle2,
  ChevronRight,
  Circle,
  Flame,
  Info,
  Loader2,
  Lock,
  Play,
  Printer,
  RotateCcw,
  Shuffle,
  Star,
  Trophy,
  X,
  XCircle,
} from "lucide-react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Label } from "@/components/ui/label.tsx";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import ErrorNotice from "@/components/errors/ErrorNotice.tsx";
import { cn } from "@/lib/utils.ts";

import {
  PAGE_POINTS,
  QUIZ_PASS_PERCENT,
  coursePages,
  finalScore,
  isPageRow,
  pageProgressKey,
  totalPoints,
  groupLessonsByTrack,
  isAcademyComplete,
  isPassingScore,
  lessonsForTrack,
  scoreQuiz,
  submoduleProgressKey,
  summarizeProgress,
  type AcademyLesson,
  type AcademyProgressRow,
  type CourseSubmodule,
  type QuizQuestion,
} from "../../lib/academy/curriculum.ts";
import {
  formatCertificateDate,
  printCertificate,
  randomCertificateName,
} from "../../lib/academy/certificate.ts";
import {
  CourseBlocks,
  CourseHeroVideo,
  CourseResources,
  CourseSubmodules,
} from "./CourseContent.tsx";
import {
  fetchAcademyCertificate,
  fetchAcademyProgress,
  issueAcademyCertificate,
  saveAcademyQuizResult,
  savePagePoints,
  type AcademyCertificateRow,
} from "../../lib/repositories/academy.ts";
import { listPublishedAcademyCourses } from "../../lib/repositories/academyCourses.ts";
import {
  isCourseUnlocked,
  lockedReason,
  summarizeMyLearning,
} from "../../lib/academy/paths.ts";

interface AcademyExperienceProps {
  /**
   * Display name of the signed-in user, or null/undefined for a visitor.
   * Visitors can read every lesson; quizzes, progress and the certificate
   * need an account, so signed-out mode swaps the quiz buttons for a
   * sign-in link and never touches the database.
   */
  userName?: string | null;
}

/**
 * The SiteSurveyor Academy body: progress overview, per-lesson walkthroughs
 * and quizzes, and the certificate once the curriculum is complete. Rendered
 * by the public `/academy` page inside the public shell. Progress and the
 * certificate are stored per user (lib/repositories/academy.ts); the courses
 * themselves are loaded from public.academy_courses, where platform admins
 * create and publish them — there is no built-in fallback list.
 */
export default function AcademyExperience({ userName }: AcademyExperienceProps) {
  const signedIn = Boolean(userName);

  // Courses come only from the database (published rows); the list starts
  // empty and the empty state below shows until the published set arrives.
  const [courses, setCourses] = useState<AcademyLesson[]>([]);
  const [coursesLoaded, setCoursesLoaded] = useState(false);
  const [loading, setLoading] = useState(signedIn);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<AcademyProgressRow[]>([]);
  const [certificate, setCertificate] = useState<AcademyCertificateRow | null>(null);
  /** The name on the certificate: a random generated name — the account name
   *  is never placed on the document, and there is no name form. */
  const [holderName, setHolderName] = useState(() => randomCertificateName());

  const [openLesson, setOpenLesson] = useState<string | null>(null);
  const [quizLesson, setQuizLesson] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Array<number | null>>([]);
  const [submittedScore, setSubmittedScore] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [quizError, setQuizError] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);
  /** Page-by-page reader: { courseId, page } — null when not reading. */
  const [reading, setReading] = useState<{ courseId: string; page: number } | null>(null);
  const [pageSaving, setPageSaving] = useState(false);

  const summary = useMemo(() => summarizeProgress(rows, courses), [rows, courses]);
  const complete = useMemo(() => isAcademyComplete(rows, courses), [rows, courses]);
  const tracks = useMemo(() => groupLessonsByTrack(courses), [courses]);
  // "My learning" view model: streak, per-track progress and the next
  // unlocked course — only meaningful for signed-in learners. Plain
  // derivations (not useMemo) so the React Compiler can preserve the
  // memos above.
  const myLearning = signedIn ? summarizeMyLearning(courses, rows) : null;
  // Reading points: one progress row per finished page ("<courseId>#page-<n>").
  const points = totalPoints(rows);
  const finishedPages = new Set(
    rows.filter((r) => isPageRow(r.lesson_id)).map((r) => r.lesson_id),
  );
  const readingCourse = reading ? (courses.find((c) => c.id === reading.courseId) ?? null) : null;
  const readingPages = readingCourse ? coursePages(readingCourse) : [];

  // Published courses are public — load them for visitors and signed-in
  // users alike. An empty or unreachable table simply means "no courses
  // yet": the page shows its empty state rather than placeholder content.
  const loadCourses = useCallback(async () => {
    try {
      setCourses(await listPublishedAcademyCourses());
    } catch {
      setCourses([]);
    } finally {
      setCoursesLoaded(true);
    }
  }, []);

  useEffect(() => {
    // Deferred so the effect body never calls setState synchronously
    // (react-hooks/set-state-in-effect).
    const timer = window.setTimeout(() => {
      void loadCourses();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadCourses]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [progress, cert] = await Promise.all([
        fetchAcademyProgress(),
        fetchAcademyCertificate(),
      ]);
      setRows(progress);
      setCertificate(cert);
      // Everyone who finished the curriculum earns the certificate, even if
      // they finished before certificates existed.
      if (cert === null && isAcademyComplete(progress, courses)) {
        setIssuing(true);
        try {
          const issued = await issueAcademyCertificate(
            summarizeProgress(progress, courses).completed,
            finalScore(progress, courses),
          );
          setCertificate(issued);
        } finally {
          setIssuing(false);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your Academy progress.");
    } finally {
      setLoading(false);
    }
  }, [courses]);

  useEffect(() => {
    if (!signedIn) return;
    // Deferred so the effect body never calls setState synchronously
    // (react-hooks/set-state-in-effect).
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load, signedIn]);

  // The quiz target key is the course id, or "courseId#submoduleId" for a
  // submodule quiz — each module carries its own questions, Udemy-style.
  const activeQuizTarget = useMemo(() => {
    if (!quizLesson) return null;
    const hashIndex = quizLesson.indexOf("#");
    const lessonId = hashIndex === -1 ? quizLesson : quizLesson.slice(0, hashIndex);
    const subId = hashIndex === -1 ? null : quizLesson.slice(hashIndex + 1);
    const lesson = courses.find((l) => l.id === lessonId) ?? null;
    if (!lesson) return null;
    const submodule = subId
      ? (lesson.submodules ?? []).find((sm) => sm.id === subId) ?? null
      : null;
    return {
      lesson,
      submodule,
      key: quizLesson,
      quiz: submodule ? submodule.quiz : lesson.quiz,
    };
  }, [courses, quizLesson]);

  const passedTargets = new Set(
    rows.filter((r) => isPassingScore(r.quiz_score)).map((r) => r.lesson_id),
  );
  const passedSubmodules = new Set(
    [...passedTargets].filter((key) => key.includes("#")),
  );

  /**
   * Finishes the current reader page: awards PAGE_POINTS once per page
   * (signed-in users only) and advances to the next page. The last page
   * hands over to the course quiz.
   */
  async function finishPage() {
    if (!reading || !readingCourse || readingPages.length === 0) return;
    const page = readingPages[reading.page];
    if (!page) return;
    const key = pageProgressKey(reading.courseId, reading.page);
    const already = finishedPages.has(key);
    const isLast = reading.page >= readingPages.length - 1;
    if (signedIn && !already) {
      setPageSaving(true);
      try {
        const saved = await savePagePoints(key, PAGE_POINTS);
        setRows((current) => [...current.filter((r) => r.lesson_id !== saved.lesson_id), saved]);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save your page points.");
      } finally {
        setPageSaving(false);
      }
    }
    if (isLast) {
      setReading(null);
      setOpenLesson(reading.courseId);
      if (readingCourse.quiz.length > 0) startQuiz(readingCourse);
    } else {
      setReading({ courseId: reading.courseId, page: reading.page + 1 });
    }
  }

  function startQuiz(lesson: AcademyLesson) {
    if (signedIn && !passedIds.has(lesson.id) && !isCourseUnlocked(lesson, passedIds)) return;
    setQuizLesson(lesson.id);
    setAnswers(lesson.quiz.map(() => null));
    setSubmittedScore(null);
    setQuizError(null);
    setOpenLesson(lesson.id);
  }

  function startSubmoduleQuiz(lesson: AcademyLesson, submodule: CourseSubmodule) {
    if (signedIn && !passedIds.has(lesson.id) && !isCourseUnlocked(lesson, passedIds)) return;
    setQuizLesson(submoduleProgressKey(lesson.id, submodule.id));
    setAnswers(submodule.quiz.map(() => null));
    setSubmittedScore(null);
    setQuizError(null);
    setOpenLesson(lesson.id);
  }

  function setAnswer(questionIndex: number, value: string) {
    setAnswers((current) => current.map((v, i) => (i === questionIndex ? Number(value) : v)));
    setSubmittedScore(null);
  }

  async function submitQuiz() {
    if (!activeQuizTarget) return;
    const score = scoreQuiz({ quiz: activeQuizTarget.quiz }, answers);
    setSubmittedScore(score);
    if (!isPassingScore(score)) return;
    setSaving(true);
    setQuizError(null);
    try {
      const saved = await saveAcademyQuizResult(activeQuizTarget.key, score);
      const nextRows = [...rows.filter((r) => r.lesson_id !== saved.lesson_id), saved];
      setRows(nextRows);
      if (certificate === null && isAcademyComplete(nextRows, courses)) {
        setIssuing(true);
        try {
          const issued = await issueAcademyCertificate(
            summarizeProgress(nextRows, courses).completed,
            finalScore(nextRows, courses),
          );
          setCertificate(issued);
        } finally {
          setIssuing(false);
        }
      }
    } catch (err) {
      setQuizError(err instanceof Error ? err.message : "Could not save your quiz result.");
    } finally {
      setSaving(false);
    }
  }

  const passedIds = new Set(summary.passedLessonIds);

  return (
    <div className="flex flex-col gap-5">
      {!signedIn ? (
        <Card>
          <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:p-5">
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              Every course below is free to read. Sign in to take the quiz in each module, track your progress and earn your verifiable certificate.
            </p>
            <Button asChild size="sm" className="shrink-0 sm:ml-auto">
              <Link to="/login" state={{ from: "/academy" }}>Sign in to earn the certificate</Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {signedIn ? (
        loading ? (
          <div className="space-y-4" aria-busy="true" aria-label="Loading the Academy">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : error ? (
          <ErrorNotice title="Academy unavailable" action={<Button type="button" variant="outline" size="sm" onClick={() => void load()}>Retry</Button>}>
            {error}
          </ErrorNotice>
        ) : courses.length > 0 ? (
          <Card>
            <CardContent className="flex flex-col gap-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-foreground">
                  {complete
                    ? "Curriculum complete — your certificate is ready below."
                    : `${summary.completed} of ${summary.total} courses passed — each module has its own quiz`}
                </p>
                <span className="text-xs tabular-nums text-muted-foreground">
                  final score {summary.averageScore}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={summary.percent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Academy progress"
                className="h-2 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className={cn("h-full rounded-full bg-primary transition-all", complete && "bg-success")}
                  style={{ width: `${summary.percent}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Pass mark per quiz: {QUIZ_PASS_PERCENT}% — every question correct. Retakes are unlimited and keep your best score.
              </p>
            </CardContent>
          </Card>
        ) : null
      ) : null}

      {myLearning && courses.length > 0 ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Flame className="size-4 text-primary" /> My learning
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 p-4 pt-0 sm:p-5 sm:pt-0">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span className="tabular-nums text-muted-foreground">
                {myLearning.passed} of {myLearning.total} courses passed
              </span>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Flame className="size-3.5 text-warning" aria-hidden="true" />
                <span className="tabular-nums">{myLearning.streak.current}-day streak</span>
              </span>
              <span className="inline-flex items-center gap-1 text-muted-foreground" title="Points earned by finishing course pages">
                <Star className="size-3.5 text-warning" aria-hidden="true" />
                <span className="tabular-nums">{points} pts</span>
              </span>
              {myLearning.nextCourse ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="ml-auto gap-1.5"
                  onClick={() => startQuiz(myLearning.nextCourse as AcademyLesson)}
                >
                  <Award className="size-3.5" /> Next: {myLearning.nextCourse.title ?? myLearning.nextCourse.id}
                </Button>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              {myLearning.tracks.map((track) => (
                <div key={track.track} className="flex items-center gap-2">
                  <span className="w-28 shrink-0 truncate text-xs capitalize text-muted-foreground">
                    {track.track.replace(/[-_]+/g, " ")}
                  </span>
                  <div
                    role="progressbar"
                    aria-valuenow={track.percent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${track.track} progress`}
                    className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
                  >
                    <div className="h-full rounded-full bg-primary" style={{ width: `${track.percent}%` }} />
                  </div>
                  <span className="w-12 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                    {track.passed}/{track.total}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {certificate ? (
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Trophy className="size-4 text-primary" /> Your certificate
            </CardTitle>
            <Button
              type="button"
              size="sm"
              className="gap-1.5"
              onClick={() =>
                printCertificate({
                  holderName,
                  certificateNo: certificate.certificate_no,
                  issuedAt: certificate.issued_at,
                  lessonsCompleted: certificate.lessons_completed,
                  totalLessons: summary.total,
                  finalScore: certificate.final_score,
                })
              }
            >
              <Printer className="size-3.5" /> Print / Save as PDF
            </Button>
          </CardHeader>
          <CardContent>
            <div className="mb-4 flex items-center justify-between gap-2">
              <p className="text-[11px] text-muted-foreground">
                The certificate carries a generated name — your account name is never placed on it.
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 gap-1.5 text-[11px]"
                onClick={() => setHolderName(randomCertificateName())}
                title="Generate another name"
              >
                <Shuffle className="size-3" aria-hidden="true" /> New name
              </Button>
            </div>
            <div className="rounded-lg border-4 border-double border-primary bg-card p-6 text-center sm:p-8">
              <img src="/logo.svg" alt="SiteSurveyor logo" className="mx-auto h-9 w-auto" />
              <p className="mt-2 text-[11px] font-bold uppercase tracking-[0.3em] text-foreground">SiteSurveyor</p>
              <p className="mt-1 text-[10px] uppercase tracking-[0.4em] text-primary">SiteSurveyor Certification · Certificate of completion</p>
              <p className="mt-4 font-serif text-2xl italic text-foreground">{holderName}</p>
              <p className="mx-auto mt-3 max-w-md text-xs leading-relaxed text-muted-foreground">
                has completed the SiteSurveyor professional training program — {certificate.lessons_completed} of {summary.total} lessons —
                with a final score of {certificate.final_score}%.
              </p>
              <p className="mt-4 font-mono text-xs tabular-nums text-foreground">
                № {certificate.certificate_no} · issued {formatCertificateDate(certificate.issued_at)}
              </p>
              <svg viewBox="0 0 240 64" className="mx-auto mt-4 h-8 w-auto text-foreground" aria-hidden="true">
                <path d="M10 46 C 16 18, 30 8, 30 26 C 30 42, 18 52, 30 50 C 44 47, 50 26, 58 24 C 64 23, 60 42, 68 42 C 76 42, 80 22, 88 24 C 94 26, 90 44, 100 42 C 112 39, 118 20, 128 22 C 136 24, 130 44, 142 42 C 156 39, 164 24, 176 26 C 184 28, 178 42, 190 40 C 202 38, 210 30, 228 34"
                  fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
                <path d="M8 54 C 70 60, 160 58, 232 46" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.85" />
              </svg>
              <p className="mt-1 text-[11px] font-semibold text-foreground">Consolation Mangena</p>
              <p className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                Chief Technical Officer — Eineva Labs
              </p>
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">
              The certificate number is verifiable by anyone through the Academy verification view.
            </p>
          </CardContent>
        </Card>
      ) : issuing ? (
        <Card>
          <CardContent className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Issuing your certificate…
          </CardContent>
        </Card>
      ) : null}

      {coursesLoaded && courses.length === 0 ? (
        <Card>
          <CardContent className="flex items-start gap-3 p-4 sm:p-5">
            <BookOpen className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium text-foreground">No courses published yet</p>
              <p className="mt-1 text-sm text-muted-foreground">
                The Academy is gearing up — hands-on modules on SiteSurveyor's modern
                tools will land here once the platform team publishes the first courses.
                Check back soon.
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {reading && readingCourse && readingPages.length > 0 ? (
        <Card aria-labelledby="academy-reader-heading">
          <CardHeader className="flex flex-row items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                Page {reading.page + 1} of {readingPages.length} · {readingCourse.title}
              </p>
              <CardTitle id="academy-reader-heading" className="mt-1 text-lg">
                {readingPages[reading.page]?.title ?? "Reading"}
              </CardTitle>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => setReading(null)}
            >
              <X className="size-3.5" /> Exit reader
            </Button>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 border-t border-border pt-4">
            <div
              role="progressbar"
              aria-valuenow={reading.page + 1}
              aria-valuemin={1}
              aria-valuemax={readingPages.length}
              aria-label="Course reading progress"
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${((reading.page + 1) / readingPages.length) * 100}%` }}
              />
            </div>
            {readingPages[reading.page]?.summary ? (
              <p className="text-sm text-muted-foreground">{readingPages[reading.page].summary}</p>
            ) : null}
            <CourseBlocks blocks={readingPages[reading.page]?.blocks ?? []} />
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Star className="size-3.5 text-warning" aria-hidden="true" />
                {signedIn
                  ? `Finish this page to earn ${PAGE_POINTS} pts — ${points} pts so far.`
                  : "Sign in to earn points as you finish each page."}
              </p>
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                disabled={pageSaving}
                onClick={() => void finishPage()}
              >
                {pageSaving ? <Loader2 className="size-4 animate-spin" /> : null}
                {reading.page >= readingPages.length - 1 ? (
                  <>Continue to quiz <ChevronRight className="size-4" /></>
                ) : (
                  <>Finish page · +{PAGE_POINTS} pts <ChevronRight className="size-4" /></>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {tracks.map((track) => (
          <section key={track.id} aria-labelledby={`academy-track-${track.id}`}>
            <div className="mb-2">
              <h2 id={`academy-track-${track.id}`} className="text-sm font-semibold tracking-tight text-foreground">
                {track.label}
              </h2>
              <p className="text-xs text-muted-foreground">{track.blurb}</p>
            </div>
            <div className="flex flex-col gap-3">
              {lessonsForTrack(track.id, courses).map((lesson, index) => {
                const passed = passedIds.has(lesson.id);
                const locked = signedIn && !passed && !isCourseUnlocked(lesson, passedIds);
                const lockReason = locked ? lockedReason(lesson, courses, passedIds) : null;
                const isOpen = openLesson === lesson.id;
                const quizOpen = quizLesson === lesson.id && !locked;
                return (
                  <Card key={lesson.id}>
                    <CardHeader className="flex flex-row items-center justify-between gap-3">
                      <CardTitle className="flex min-w-0 items-center gap-2.5 text-sm font-semibold">
                        {signedIn ? (
                          passed ? (
                            <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Passed" />
                          ) : locked ? (
                            <Lock className="size-4 shrink-0 text-warning" aria-label="Locked" />
                          ) : (
                            <Circle className="size-4 shrink-0 text-muted-foreground" aria-label="Not started" />
                          )
                        ) : (
                          <BookOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        )}
                        <span className="truncate">
                          {index + 1}. {lesson.title}
                        </span>
                      </CardTitle>
                      <div className="flex shrink-0 items-center gap-2">
                        {lesson.level ? (
                          <Badge variant="secondary" className="hidden text-[10px] capitalize sm:inline-flex">
                            {lesson.level}
                          </Badge>
                        ) : null}
                        {signedIn ? (
                          <Badge variant={passed ? "default" : locked ? "outline" : "outline"} className="text-[10px]">
                            {passed ? "Passed" : locked ? "Locked" : "Not started"}
                          </Badge>
                        ) : null}
                        <span className="hidden text-[11px] tabular-nums text-muted-foreground sm:inline">{lesson.minutes} min</span>
                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          className="h-7 gap-1 px-2 text-xs"
                          onClick={() => setReading({ courseId: lesson.id, page: 0 })}
                        >
                          <Play className="size-3.5" /> Start course
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 gap-1 px-2 text-xs"
                          aria-expanded={isOpen}
                          onClick={() => setOpenLesson(isOpen ? null : lesson.id)}
                        >
                          <BookOpen className="size-3.5" /> {isOpen ? "Hide" : "Read"}
                        </Button>
                        {signedIn ? (
                          lesson.quiz.length > 0 ? (
                          <Button
                            type="button"
                            variant={passed ? "outline" : "default"}
                            size="sm"
                            className="h-7 gap-1 px-2 text-xs"
                            disabled={locked}
                            title={lockReason ?? undefined}
                            onClick={() => startQuiz(lesson)}
                          >
                            {passed ? <RotateCcw className="size-3.5" /> : locked ? <Lock className="size-3.5" /> : <Award className="size-3.5" />}
                            {passed ? "Retake quiz" : locked ? "Locked" : "Take quiz"}
                          </Button>
                          ) : null
                        ) : (
                          <Button asChild variant="default" size="sm" className="h-7 gap-1 px-2 text-xs">
                            <Link to="/login" state={{ from: "/academy" }}>
                              <Award className="size-3.5" /> Sign in to quiz
                            </Link>
                          </Button>
                        )}
                      </div>
                    </CardHeader>
                    {lockReason ? (
                      <CardContent className="border-t border-border py-2.5">
                        <p className="flex items-center gap-1.5 text-xs text-warning">
                          <Lock className="size-3.5 shrink-0" aria-hidden="true" /> {lockReason}
                        </p>
                      </CardContent>
                    ) : null}
                    {isOpen ? (
                      <CardContent className="flex flex-col gap-4 border-t border-border pt-4">
                        <p className="text-sm text-muted-foreground">{lesson.summary}</p>
                        {lesson.tags && lesson.tags.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {lesson.tags.map((tag) => (
                              <Badge key={tag} variant="outline" className="text-[10px]">
                                {tag}
                              </Badge>
                            ))}
                          </div>
                        ) : null}
                        <CourseHeroVideo url={lesson.videoUrl} title={lesson.videoTitle} />
                        {lesson.blocks && lesson.blocks.length > 0 ? (
                          <CourseBlocks blocks={lesson.blocks} />
                        ) : null}
                        {lesson.submodules && lesson.submodules.length > 0 ? (
                          <CourseSubmodules
                            submodules={lesson.submodules}
                            courseId={lesson.id}
                            passedSubmodules={passedSubmodules}
                            renderQuiz={(submodule) => {
                              if (submodule.quiz.length === 0) return null;
                              const key = submoduleProgressKey(lesson.id, submodule.id);
                              const subPassed = passedTargets.has(key);
                              const isActive = quizLesson === key && !locked;
                              return (
                                <div className="flex flex-col gap-2 border-t border-border pt-3">
                                  {signedIn ? (
                                    <div>
                                      <Button
                                        type="button"
                                        variant={subPassed ? "outline" : "default"}
                                        size="sm"
                                        className="h-7 gap-1 px-2 text-xs"
                                        disabled={locked}
                                        onClick={() => startSubmoduleQuiz(lesson, submodule)}
                                      >
                                        {subPassed ? <RotateCcw className="size-3.5" /> : <Award className="size-3.5" />}
                                        {subPassed ? "Retake module quiz" : "Take module quiz"} ({submodule.quiz.length})
                                      </Button>
                                    </div>
                                  ) : (
                                    <p className="text-xs text-muted-foreground">
                                      Sign in to take this module's quiz ({submodule.quiz.length} questions).
                                    </p>
                                  )}
                                  {isActive && activeQuizTarget?.submodule ? (
                                    <QuizPanel
                                      idPrefix={key}
                                      quiz={activeQuizTarget.quiz}
                                      answers={answers}
                                      onAnswer={setAnswer}
                                      submittedScore={submittedScore}
                                      saving={saving}
                                      quizError={quizError}
                                      onSubmit={() => void submitQuiz()}
                                      onRetake={() => startSubmoduleQuiz(lesson, submodule)}
                                    />
                                  ) : null}
                                </div>
                              );
                            }}
                          />
                        ) : null}
                        {lesson.steps.length > 0 ? (
                          <>
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                              Walkthrough
                            </h3>
                            <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-snug text-foreground">
                              {lesson.steps.map((step) => (
                                <li key={step}>{step}</li>
                              ))}
                            </ol>
                          </>
                        ) : null}
                        <CourseResources resources={lesson.resources ?? []} courseId={lesson.id} />
                      </CardContent>
                    ) : null}
                    {quizOpen && activeQuizTarget && !activeQuizTarget.submodule ? (
                      <CardContent className="border-t border-border pt-4">
                        <QuizPanel
                          idPrefix={activeQuizTarget.lesson.id}
                          quiz={activeQuizTarget.quiz}
                          answers={answers}
                          onAnswer={setAnswer}
                          submittedScore={submittedScore}
                          saving={saving}
                          quizError={quizError}
                          onSubmit={() => void submitQuiz()}
                          onRetake={() => startQuiz(activeQuizTarget.lesson)}
                        />
                      </CardContent>
                    ) : null}
                  </Card>
                );
              })}
            </div>
          </section>
      ))}
    </div>
  );
}


/* ── Quiz panel (shared by the course quiz and each submodule quiz) ──────── */

function QuizPanel({
  idPrefix,
  quiz,
  answers,
  onAnswer,
  submittedScore,
  saving,
  quizError,
  onSubmit,
  onRetake,
}: {
  idPrefix: string;
  quiz: QuizQuestion[];
  answers: Array<number | null>;
  onAnswer: (questionIndex: number, value: string) => void;
  submittedScore: number | null;
  saving: boolean;
  quizError: string | null;
  onSubmit: () => void;
  onRetake: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {quiz.map((question, qIndex) => {
        const answered = submittedScore !== null;
        const correct = answers[qIndex] === question.answer;
        return (
          <fieldset key={question.question} className="space-y-2">
            <legend className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              {answered ? (
                correct ? (
                  <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Correct" />
                ) : (
                  <XCircle className="size-4 shrink-0 text-destructive" aria-label="Incorrect" />
                )
              ) : null}
              Q{qIndex + 1}. {question.question}
            </legend>
            <RadioGroup
              value={answers[qIndex] === null ? "" : String(answers[qIndex])}
              onValueChange={(value) => onAnswer(qIndex, value)}
              disabled={answered || saving}
              className="gap-1.5"
            >
              {question.options.map((option, oIndex) => (
                <div key={option} className="flex items-center gap-2">
                  <RadioGroupItem value={String(oIndex)} id={`${idPrefix}-q${qIndex}-o${oIndex}`} />
                  <Label htmlFor={`${idPrefix}-q${qIndex}-o${oIndex}`} className="text-sm font-normal">
                    {option}
                  </Label>
                </div>
              ))}
            </RadioGroup>
            {answered ? (
              <p className={cn("pl-1 text-xs leading-snug", correct ? "text-success" : "text-muted-foreground")}>
                {question.explain}
              </p>
            ) : null}
          </fieldset>
        );
      })}

      {submittedScore !== null ? (
        <div
          role="status"
          className={cn(
            "rounded-md border px-3 py-2 text-xs leading-snug",
            isPassingScore(submittedScore)
              ? "border-success/40 bg-success/10 text-success"
              : "border-warning/40 bg-warning/10 text-warning",
          )}
        >
          Score {submittedScore}% —{" "}
          {isPassingScore(submittedScore)
            ? "passed! Your result is saved."
            : `below the ${QUIZ_PASS_PERCENT}% pass mark — review the explanations and retake.`}
        </div>
      ) : null}
      {quizError ? (
        <p role="alert" className="text-xs text-destructive">{quizError}</p>
      ) : null}

      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={answers.some((a) => a === null) || saving || submittedScore !== null}
          onClick={onSubmit}
        >
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
          Submit quiz
        </Button>
        {submittedScore !== null ? (
          <Button type="button" variant="outline" size="sm" onClick={onRetake}>
            <RotateCcw className="size-3.5" /> Retake
          </Button>
        ) : null}
      </div>
    </div>
  );
}
