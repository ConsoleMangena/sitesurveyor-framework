import { describe, expect, it } from "vitest";

import { fireEvent, render, screen } from "@testing-library/react";

import { CourseSubmodules } from "./CourseContent.tsx";

import type { CourseSubmodule } from "../../lib/academy/curriculum.ts";

const submodules: CourseSubmodule[] = [
  {
    id: "people-1",
    title: "Managing people",
    summary: "Hiring, roles and reviews.",
    blocks: [{ type: "paragraph", text: "People first." }],
    quiz: [
      { question: "Q?", options: ["a", "b", "c", "d"], answer: 0, explain: "Because." },
    ],
  },
  {
    id: "money-2",
    title: "Managing money",
    blocks: [{ type: "list", items: ["Budget", "Credits"] }],
    quiz: [],
  },
];

describe("CourseSubmodules", () => {
  it("renders nothing without submodules", () => {
    const { container } = render(<CourseSubmodules submodules={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists each submodule with its number, title and summary", () => {
    render(<CourseSubmodules submodules={submodules} />);
    expect(screen.getByText("Submodules")).toBeInTheDocument();
    expect(screen.getByText("Managing people")).toBeInTheDocument();
    expect(screen.getByText("Hiring, roles and reviews.")).toBeInTheDocument();
    expect(screen.getByText("Managing money")).toBeInTheDocument();
  });

  it("shows the question count per module and renders the quiz slot", () => {
    render(
      <CourseSubmodules
        submodules={submodules}
        courseId="course-1"
        renderQuiz={(sm) => <div data-testid={`quiz-slot-${sm.id}`}>quiz-ui</div>}
      />,
    );
    expect(screen.getByText(/1 question/)).toBeInTheDocument();
    // First submodule is open by default, so its quiz slot is visible.
    expect(screen.getByTestId("quiz-slot-people-1")).toBeInTheDocument();
  });

  it("marks a passed submodule on its trigger", () => {
    render(
      <CourseSubmodules
        submodules={submodules}
        courseId="course-1"
        passedSubmodules={new Set(["course-1#people-1"])}
      />,
    );
    expect(screen.getByText(/Passed · 1 question/)).toBeInTheDocument();
  });

  it("opens the first submodule by default and toggles the rest", () => {
    render(<CourseSubmodules submodules={submodules} />);
    // First submodule's content is visible without interaction.
    expect(screen.getByText("People first.")).toBeInTheDocument();
    // Second is collapsed until its trigger is clicked.
    expect(screen.queryByText("Budget")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Managing money"));
    expect(screen.getByText("Budget")).toBeInTheDocument();
    expect(screen.getByText("Credits")).toBeInTheDocument();
  });
});
