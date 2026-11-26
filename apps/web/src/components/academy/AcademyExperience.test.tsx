import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import AcademyExperience from "./AcademyExperience.tsx";
import {
  type AcademyLesson,
  type AcademyProgressRow,
} from "../../lib/academy/curriculum.ts";

const fetchAcademyProgress = vi.fn();
const fetchAcademyCertificate = vi.fn();
const saveAcademyQuizResult = vi.fn();
const issueAcademyCertificate = vi.fn();
const printCertificate = vi.fn();
const listPublishedAcademyCourses = vi.fn();

vi.mock("../../lib/repositories/academy.ts", () => ({
  fetchAcademyProgress: (...args: unknown[]) => fetchAcademyProgress(...args),
  fetchAcademyCertificate: (...args: unknown[]) => fetchAcademyCertificate(...args),
  saveAcademyQuizResult: (...args: unknown[]) => saveAcademyQuizResult(...args),
  issueAcademyCertificate: (...args: unknown[]) => issueAcademyCertificate(...args),
}));

vi.mock("../../lib/repositories/academyCourses.ts", () => ({
  listPublishedAcademyCourses: (...args: unknown[]) => listPublishedAcademyCourses(...args),
}));

vi.mock("../../lib/academy/certificate.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/academy/certificate.ts")>();
  return { ...original, printCertificate: (...args: unknown[]) => printCertificate(...args) };
});

function row(lessonId: string, quizScore = 100): AcademyProgressRow {
  return { lesson_id: lessonId, quiz_score: quizScore, attempts: 1, completed_at: "2026-11-28T00:00:00Z" };
}

function renderPage() {
  return render(<MemoryRouter><AcademyExperience userName="Ada Surveyor" /></MemoryRouter>);
}

/** Local fixture curriculum standing in for the DB-published courses. */
const LESSONS: AcademyLesson[] = [
  {
    id: "workspace-overview",
    track: "foundations",
    title: "Your workspace at a glance",
    minutes: 4,
    summary: "Fixture foundations course.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["Q1-A", "Q1-B", "Q1-C", "Q1-D"], answer: 0, explain: "Fixture one." },
      { question: "Q2?", options: ["Q2-A", "Q2-B", "Q2-C", "Q2-D"], answer: 1, explain: "Fixture two." },
      { question: "Q3?", options: ["Q3-A", "Q3-B", "Q3-C", "Q3-D"], answer: 2, explain: "Fixture three." },
    ],
    submodules: [
      {
        id: "sm-people",
        title: "Managing people",
        summary: "Hiring and reviews.",
        blocks: [{ type: "paragraph", text: "People first." }],
        quiz: [
          { question: "SQ1?", options: ["SQ1-A", "SQ1-B", "SQ1-C", "SQ1-D"], answer: 2, explain: "Fixture sub." },
          { question: "SQ2?", options: ["SQ2-A", "SQ2-B", "SQ2-C", "SQ2-D"], answer: 0, explain: "Fixture sub." },
        ],
      },
    ],
  },
  {
    id: "projects-jobs-quotes",
    track: "work",
    title: "Projects, jobs, quotes & invoices",
    minutes: 6,
    summary: "Fixture work course.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["Q1-A", "Q1-B", "Q1-C", "Q1-D"], answer: 3, explain: "Fixture one." },
      { question: "Q2?", options: ["Q2-A", "Q2-B", "Q2-C", "Q2-D"], answer: 0, explain: "Fixture two." },
      { question: "Q3?", options: ["Q3-A", "Q3-B", "Q3-C", "Q3-D"], answer: 1, explain: "Fixture three." },
    ],
  },
  {
    id: "earth-observation",
    track: "work",
    title: "Earth Observation surveys",
    minutes: 7,
    summary: "Fixture EO course.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["Q1-A", "Q1-B", "Q1-C", "Q1-D"], answer: 2, explain: "Fixture one." },
      { question: "Q2?", options: ["Q2-A", "Q2-B", "Q2-C", "Q2-D"], answer: 1, explain: "Fixture two." },
      { question: "Q3?", options: ["Q3-A", "Q3-B", "Q3-C", "Q3-D"], answer: 0, explain: "Fixture three." },
    ],
  },
  {
    id: "marketplace-transport",
    track: "work",
    title: "Marketplace & transport",
    minutes: 5,
    summary: "Fixture market course.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["Q1-A", "Q1-B", "Q1-C", "Q1-D"], answer: 0, explain: "Fixture one." },
      { question: "Q2?", options: ["Q2-A", "Q2-B", "Q2-C", "Q2-D"], answer: 3, explain: "Fixture two." },
      { question: "Q3?", options: ["Q3-A", "Q3-B", "Q3-C", "Q3-D"], answer: 2, explain: "Fixture three." },
    ],
  },
  {
    id: "assets-schedule-time",
    track: "work",
    title: "Assets, calibration & time",
    minutes: 5,
    summary: "Fixture assets course.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["Q1-A", "Q1-B", "Q1-C", "Q1-D"], answer: 1, explain: "Fixture one." },
      { question: "Q2?", options: ["Q2-A", "Q2-B", "Q2-C", "Q2-D"], answer: 2, explain: "Fixture two." },
      { question: "Q3?", options: ["Q3-A", "Q3-B", "Q3-C", "Q3-D"], answer: 3, explain: "Fixture three." },
    ],
  },
  {
    id: "money-portfolio",
    track: "practice",
    title: "Billing, credits & your portfolio",
    minutes: 6,
    summary: "Fixture money course.",
    steps: ["Step one."],
    quiz: [
      { question: "Q1?", options: ["Q1-A", "Q1-B", "Q1-C", "Q1-D"], answer: 2, explain: "Fixture one." },
      { question: "Q2?", options: ["Q2-A", "Q2-B", "Q2-C", "Q2-D"], answer: 3, explain: "Fixture two." },
      { question: "Q3?", options: ["Q3-A", "Q3-B", "Q3-C", "Q3-D"], answer: 0, explain: "Fixture three." },
    ],
  },
];

describe("AcademyExperience", () => {
  beforeEach(() => {
    fetchAcademyProgress.mockReset();
    fetchAcademyCertificate.mockReset();
    saveAcademyQuizResult.mockReset();
    issueAcademyCertificate.mockReset();
    printCertificate.mockReset();
    listPublishedAcademyCourses.mockReset();
    fetchAcademyProgress.mockResolvedValue([]);
    fetchAcademyCertificate.mockResolvedValue(null);
    listPublishedAcademyCourses.mockResolvedValue(LESSONS);
  });

  it("lists every track and lesson with the progress summary", async () => {
    fetchAcademyProgress.mockResolvedValue([row(LESSONS[0].id)]);
    renderPage();
    // The header renders immediately; wait for the lessons to finish loading.
    expect(await screen.findByText(/Your workspace at a glance/)).toBeInTheDocument();
    for (const lesson of LESSONS) {
      // Titles can also appear in the "Next:" button of the My learning panel.
      expect(screen.getAllByText(new RegExp(lesson.title)).length).toBeGreaterThan(0);
    }
    expect(screen.getAllByText(/1 of 6 courses passed/).length).toBeGreaterThan(0);
    expect(screen.getByText("Passed")).toBeInTheDocument();
    expect(screen.getAllByText("Not started").length).toBe(LESSONS.length - 1);
  });

  it("shows the My learning panel with streak and the next unlocked course", async () => {
    fetchAcademyProgress.mockResolvedValue([row(LESSONS[0].id)]);
    renderPage();
    expect(await screen.findByText("My learning")).toBeInTheDocument();
    expect(screen.getByText(/day streak/)).toBeInTheDocument();
    // The next course after the passed foundations lesson is recommended.
    expect(screen.getByRole("button", { name: /^Next:/ })).toBeInTheDocument();
  });

  it("locks a course until its prerequisite is passed", async () => {
    const withPrereq = LESSONS.map((lesson, index) =>
      index === 1 ? { ...lesson, prerequisiteId: LESSONS[0].id } : lesson,
    );
    listPublishedAcademyCourses.mockResolvedValue(withPrereq);
    fetchAcademyProgress.mockResolvedValue([]); // nothing passed -> course 2 locked
    renderPage();
    await screen.findAllByText(/Your workspace at a glance/);
    // Badge + disabled quiz button both read "Locked".
    expect(screen.getAllByText("Locked").length).toBe(2);
    expect(
      screen.getByText(/Locked — pass “Your workspace at a glance” first/),
    ).toBeInTheDocument();
    const lockedQuiz = screen.getByRole("button", { name: "Locked" });
    expect(lockedQuiz).toBeDisabled();
  });

  it("saves a passing quiz result and marks the lesson passed", async () => {
    const lesson = LESSONS[0];
    saveAcademyQuizResult.mockResolvedValue(row(lesson.id, 100));
    renderPage();
    await screen.findAllByRole("button", { name: /take quiz/i });
    fireEvent.click(screen.getAllByRole("button", { name: /take quiz/i })[0]);
    for (const question of lesson.quiz) {
      fireEvent.click(screen.getByLabelText(question.options[question.answer]));
    }
    fireEvent.click(screen.getByRole("button", { name: /submit quiz/i }));
    await waitFor(() => expect(saveAcademyQuizResult).toHaveBeenCalledWith(lesson.id, 100), { timeout: 4000 });
    expect(await screen.findByText(/passed! Your result is saved/i, undefined, { timeout: 4000 })).toBeInTheDocument();
  });

  it("does not save a failing quiz", async () => {
    const lesson = LESSONS[0];
    renderPage();
    await screen.findAllByRole("button", { name: /take quiz/i });
    fireEvent.click(screen.getAllByRole("button", { name: /take quiz/i })[0]);
    for (const question of lesson.quiz) {
      fireEvent.click(screen.getByLabelText(question.options[(question.answer + 1) % 4]));
    }
    fireEvent.click(screen.getByRole("button", { name: /submit quiz/i }));
    expect(await screen.findByText(/below the 100% pass mark/i, undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(saveAcademyQuizResult).not.toHaveBeenCalled();
  });

  it("issues and shows the certificate when every lesson is passed", async () => {
    const allRows = LESSONS.map((lesson) => row(lesson.id));
    fetchAcademyProgress.mockResolvedValue(allRows);
    fetchAcademyCertificate.mockResolvedValue(null);
    issueAcademyCertificate.mockResolvedValue({
      certificate_no: "SSA-4K7Q2-M9XWD",
      issued_at: "2026-11-28T10:30:00.000Z",
      lessons_completed: LESSONS.length,
      final_score: 100,
    });
    renderPage();
    expect(await screen.findByText("Your certificate")).toBeInTheDocument();
    expect(issueAcademyCertificate).toHaveBeenCalledWith(LESSONS.length, 100);
    expect(screen.getByText(/SSA-4K7Q2-M9XWD/)).toBeInTheDocument();
    // The account name is never placed on the certificate; a random
    // generated name is shown and printed instead.
    expect(screen.queryByText("Ada Surveyor")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /print \/ save as pdf/i }));
    const printed = printCertificate.mock.calls.at(-1)?.[0] as { holderName: string } | undefined;
    expect(printed?.holderName).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(printed?.holderName).not.toBe("Ada Surveyor");
    // The printed name is the one shown in the preview.
    expect(screen.getByText(printed!.holderName)).toBeInTheDocument();
    // "New name" re-rolls the generated name in the preview.
    const previewName = () =>
      document.querySelector(".font-serif.text-2xl.italic")?.textContent ?? "";
    const before = previewName();
    fireEvent.click(screen.getByRole("button", { name: /new name/i }));
    expect(previewName()).not.toBe(before);
  });

  it("shows an existing certificate without re-issuing", async () => {
    fetchAcademyProgress.mockResolvedValue(LESSONS.map((lesson) => row(lesson.id)));
    fetchAcademyCertificate.mockResolvedValue({
      certificate_no: "SSA-OLD01-23456",
      issued_at: "2026-11-20T08:00:00.000Z",
      lessons_completed: LESSONS.length,
      final_score: 100,
    });
    renderPage();
    expect(await screen.findByText(/SSA-OLD01-23456/)).toBeInTheDocument();
    expect(issueAcademyCertificate).not.toHaveBeenCalled();
  });

  it("takes a submodule quiz and saves it under the module key", async () => {
    const lesson = LESSONS[0];
    const sub = lesson.submodules?.[0];
    saveAcademyQuizResult.mockResolvedValue(row(`${lesson.id}#${sub?.id}`, 100));
    renderPage();
    // Open the first lesson card.
    fireEvent.click((await screen.findAllByRole("button", { name: /read/i }))[0]);
    // First submodule is open by default; start its quiz.
    fireEvent.click(await screen.findByRole("button", { name: /take module quiz/i }));
    for (const question of sub?.quiz ?? []) {
      fireEvent.click(screen.getByLabelText(question.options[question.answer]));
    }
    fireEvent.click(screen.getByRole("button", { name: /submit quiz/i }));
    await waitFor(
      () => expect(saveAcademyQuizResult).toHaveBeenCalledWith(`${lesson.id}#${sub?.id}`, 100),
      { timeout: 4000 },
    );
  });

  it("shows an empty state instead of placeholder courses when none are published", async () => {
    listPublishedAcademyCourses.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No courses published yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /take quiz/i })).not.toBeInTheDocument();
  });

  it("lets visitors read every lesson but gates quizzes behind sign-in, without touching the database", async () => {
    render(<MemoryRouter><AcademyExperience userName={null} /></MemoryRouter>);
    // Lessons are readable immediately for anonymous visitors.
    expect(await screen.findByText(/Your workspace at a glance/)).toBeInTheDocument();
    expect(screen.getByText(/free to read/i)).toBeInTheDocument();
    const quizLinks = screen.getAllByRole("link", { name: /sign in to quiz/i });
    expect(quizLinks).toHaveLength(LESSONS.length);
    expect(quizLinks[0]).toHaveAttribute("href", "/login");
    expect(screen.getByRole("link", { name: /sign in to earn the certificate/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /take quiz/i })).not.toBeInTheDocument();
    expect(fetchAcademyProgress).not.toHaveBeenCalled();
    expect(fetchAcademyCertificate).not.toHaveBeenCalled();
  });
});
