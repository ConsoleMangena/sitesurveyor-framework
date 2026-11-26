import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import PublicAcademyPage from "./PublicAcademyPage.tsx";

let mockUser: { name: string } | null = null;

vi.mock("../../lib/auth/auth-store.ts", () => ({
  useAuthStore: (selector: (state: { user: unknown }) => unknown) =>
    selector({ user: mockUser }),
}));

vi.mock("../../components/shared/PublicPage.tsx", () => ({
  PublicPage: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/academy/AcademyExperience.tsx", () => ({
  default: ({ userName }: { userName?: string | null }) => (
    <div data-testid="academy-experience" data-username={userName ?? "anon"} />
  ),
}));

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/academy"]}>
      <PublicAcademyPage />
    </MemoryRouter>,
  );
}

describe("PublicAcademyPage (/academy)", () => {
  beforeEach(() => {
    mockUser = null;
  });

  it("renders the public Academy hero and hands anonymous visitors the read-only experience", () => {
    renderPage();
    expect(screen.getByRole("heading", { name: "SiteSurveyor Academy" })).toBeInTheDocument();
    expect(screen.getByTestId("academy-experience")).toHaveAttribute("data-username", "anon");
  });

  it("passes the signed-in user's name to the experience so quizzes and the certificate work", () => {
    mockUser = { name: "Ada Surveyor" };
    renderPage();
    expect(screen.getByTestId("academy-experience")).toHaveAttribute("data-username", "Ada Surveyor");
  });
});
