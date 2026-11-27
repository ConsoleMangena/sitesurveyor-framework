import { describe, expect, it } from "vitest";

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
  isEmbeddableVideoUrl,
  lessonsForTrack,
  newCertificateNo,
  scoreQuiz,
  summarizeProgress,
  youtubeEmbedUrl,
  type AcademyLesson,
  type AcademyProgressRow,
} from "./curriculum.ts";

function row(lessonId: string, quizScore: number): AcademyProgressRow {
  return { lesson_id: lessonId, quiz_score: quizScore, attempts: 1, completed_at: "2026-11-28T00:00:00Z" };
}

/** Local fixture curriculum — the helpers take the lesson list as a parameter. */
const LESSONS: AcademyLesson[] = [
  {
    id: "foundations-a",
    track: "foundations",
    title: "Foundations A",
    minutes: 4,
    summary: "Fixture lesson one.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["a", "b", "c", "d"], answer: 0, explain: "Fixture explanation one." },
      { question: "Q2?", options: ["a", "b", "c", "d"], answer: 1, explain: "Fixture explanation two." },
      { question: "Q3?", options: ["a", "b", "c", "d"], answer: 2, explain: "Fixture explanation three." },
    ],
  },
  {
    id: "work-b",
    track: "work",
    title: "Work B",
    minutes: 5,
    summary: "Fixture lesson two.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["a", "b", "c", "d"], answer: 3, explain: "Fixture explanation one." },
      { question: "Q2?", options: ["a", "b", "c", "d"], answer: 0, explain: "Fixture explanation two." },
      { question: "Q3?", options: ["a", "b", "c", "d"], answer: 1, explain: "Fixture explanation three." },
    ],
  },
  {
    id: "work-c",
    track: "work",
    title: "Work C",
    minutes: 6,
    summary: "Fixture lesson three.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["a", "b", "c", "d"], answer: 2, explain: "Fixture explanation one." },
    ],
  },
];

describe("lessonsForTrack", () => {
  it("groups the given lessons by track and defaults to an empty list", () => {
    expect(lessonsForTrack("work", LESSONS).map((l) => l.id)).toEqual(["work-b", "work-c"]);
    expect(lessonsForTrack("foundations", LESSONS).map((l) => l.id)).toEqual(["foundations-a"]);
    expect(lessonsForTrack("work")).toEqual([]);
  });
});

describe("scoreQuiz", () => {
  const lesson = LESSONS[0];

  it("scores 100 only when every answer is correct", () => {
    const allCorrect = lesson.quiz.map((q) => q.answer);
    expect(scoreQuiz(lesson, allCorrect)).toBe(100);
    expect(isPassingScore(scoreQuiz(lesson, allCorrect))).toBe(true);

    const oneWrong = lesson.quiz.map((q, i) => (i === 0 ? (q.answer + 1) % 4 : q.answer));
    const score = scoreQuiz(lesson, oneWrong);
    expect(score).toBeLessThan(QUIZ_PASS_PERCENT);
    expect(isPassingScore(score)).toBe(false);
  });

  it("counts unanswered questions as wrong", () => {
    expect(scoreQuiz(lesson, lesson.quiz.map(() => null))).toBe(0);
  });
});

describe("progress summary", () => {
  it("summarizes passed lessons against the curriculum it is given", () => {
    const rows = [row(LESSONS[0].id, 100), row(LESSONS[1].id, 100)];
    const summary = summarizeProgress(rows, LESSONS);
    expect(summary.total).toBe(LESSONS.length);
    expect(summary.completed).toBe(2);
    expect(summary.percent).toBe(Math.round((2 / LESSONS.length) * 100));
    expect(summary.passedLessonIds).toHaveLength(2);
    expect(summary.averageScore).toBe(100);
  });

  it("defaults to an empty curriculum when no lesson list is given", () => {
    const summary = summarizeProgress([row("anything", 100)]);
    expect(summary.total).toBe(0);
    expect(summary.completed).toBe(0);
    expect(summary.percent).toBe(0);
    expect(isAcademyComplete([row("anything", 100)])).toBe(false); // no courses -> never complete
  });

  it("ignores rows whose score does not pass or whose lesson is unknown", () => {
    const rows = [row(LESSONS[0].id, 50), row("no-such-lesson", 100)];
    const summary = summarizeProgress(rows, LESSONS);
    expect(summary.completed).toBe(0);
    expect(summary.percent).toBe(0);
    expect(isAcademyComplete(rows, LESSONS)).toBe(false);
  });

  it("is complete only when every lesson has a passing row", () => {
    const all = LESSONS.map((lesson) => row(lesson.id, 100));
    expect(isAcademyComplete(all, LESSONS)).toBe(true);
    expect(isAcademyComplete(all.slice(0, -1), LESSONS)).toBe(false);
    expect(finalScore(all, LESSONS)).toBe(100);
  });

  it("measures progress against the lesson list it is given (DB-loaded courses)", () => {
    // An admin-trimmed curriculum of two courses: passing both is complete.
    const custom: AcademyLesson[] = LESSONS.slice(0, 2);
    const rows = custom.map((lesson) => row(lesson.id, 100));
    const summary = summarizeProgress(rows, custom);
    expect(summary.total).toBe(2);
    expect(summary.completed).toBe(2);
    expect(summary.percent).toBe(100);
    expect(isAcademyComplete(rows, custom)).toBe(true);
    // Against the full curriculum the same rows are not complete.
    expect(isAcademyComplete(rows, LESSONS)).toBe(false);
    // A row for a lesson that no longer exists counts for nothing.
    expect(summarizeProgress([row("deleted-course", 100)], custom).completed).toBe(0);
  });
});

describe("groupLessonsByTrack", () => {
  it("keeps curated labels for known tracks and prettifies new ones", () => {
    const withNew = [
      ...LESSONS,
      { ...LESSONS[0], id: "extra", track: "advanced-analytics" },
    ];
    const tracks = groupLessonsByTrack(withNew);
    const ids = tracks.map((track) => track.id);
    expect(ids).toEqual([...new Set(withNew.map((lesson) => lesson.track))]);
    expect(tracks.find((track) => track.id === "foundations")?.label).toBe("Foundations");
    expect(tracks.find((track) => track.id === "advanced-analytics")?.label).toBe("Advanced analytics");
    // every lesson lands in exactly one group
    for (const track of tracks) {
      expect(lessonsForTrack(track.id, withNew).length).toBeGreaterThan(0);
    }
  });
});

describe("youtubeEmbedUrl", () => {
  it("converts watch, share and shorts URLs to embed URLs", () => {
    expect(youtubeEmbedUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    );
    expect(youtubeEmbedUrl("https://youtu.be/dQw4w9WgXcQ?t=42")).toBe(
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    );
    expect(youtubeEmbedUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    );
    expect(youtubeEmbedUrl("https://www.youtube.com/embed/dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/embed/dQw4w9WgXcQ",
    );
  });

  it("rejects non-YouTube or malformed URLs", () => {
    expect(youtubeEmbedUrl("https://vimeo.com/12345")).toBeNull();
    expect(youtubeEmbedUrl("not a url")).toBeNull();
    expect(youtubeEmbedUrl("")).toBeNull();
    expect(youtubeEmbedUrl(null)).toBeNull();
    expect(isEmbeddableVideoUrl("https://youtu.be/dQw4w9WgXcQ")).toBe(true);
    expect(isEmbeddableVideoUrl("https://example.com/video.mp4")).toBe(false);
  });
});

describe("newCertificateNo", () => {
  it("builds an SSA-prefixed, unambiguous number", () => {
    const no = newCertificateNo(() => "01234567-89ab-cdef-0123-456789abcdef");
    expect(no).toMatch(/^SSA-[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
    expect(newCertificateNo()).toMatch(/^SSA-/);
    expect(newCertificateNo()).not.toBe(newCertificateNo());
  });
});

describe("page-by-page reader", () => {
  it("splits a course into the overview page plus one page per submodule", () => {
    const lesson = LESSONS[0];
    const withSubs: AcademyLesson = {
      ...lesson,
      blocks: [{ type: "paragraph", text: "intro" }],
      submodules: [
        { id: "sm-1", title: "One", blocks: [{ type: "paragraph", text: "a" }], quiz: [] },
        { id: "sm-2", title: "Two", blocks: [{ type: "paragraph", text: "b" }], quiz: [] },
      ],
    };
    const pages = coursePages(withSubs);
    expect(pages.map((p) => p.title)).toEqual(["Course overview", "One", "Two"]);
    expect(pages[0].blocks[0]).toEqual({ type: "paragraph", text: lesson.summary });
  });

  it("falls back to a single overview page when there are no submodules", () => {
    const pages = coursePages(LESSONS[0]);
    expect(pages).toHaveLength(1);
    expect(pages[0].id).toBe("overview");
  });

  it("keys page rows as <courseId>#page-<n> and never as quiz passes", () => {
    expect(pageProgressKey("ss-foundations-overview", 3)).toBe("ss-foundations-overview#page-3");
    expect(isPageRow("ss-foundations-overview#page-3")).toBe(true);
    expect(isPageRow("ss-foundations-overview#sm-1")).toBe(false);
    expect(isPageRow("ss-foundations-overview")).toBe(false);
  });

  it("sums reading points and ignores quiz rows without points", () => {
    const rows: AcademyProgressRow[] = [
      { ...row("c1#page-0", 0), points: PAGE_POINTS },
      { ...row("c1#page-1", 0), points: PAGE_POINTS },
      row("c1", 100),
    ];
    expect(totalPoints(rows)).toBe(PAGE_POINTS * 2);
    expect(totalPoints([])).toBe(0);
  });
});
