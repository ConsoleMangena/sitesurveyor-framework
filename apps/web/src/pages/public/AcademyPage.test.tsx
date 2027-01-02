import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";

import type { UiUser } from "../../features/workspace/types";
import { useAuthStore } from "../../lib/auth/auth-store";
import AcademyPage from "./AcademyPage";

/**
 * The page is only ever reached by a signed-in reader, so the session is
 * stubbed rather than left empty.
 *
 * That is not scenery. The shared header the page wears decides its own links
 * from the session, so a render without one would draw the door the route
 * never shows and make the "no sign-in link" assertion below a test of the
 * chrome instead of the page. With the session in place the whole document is
 * the document a reader actually sees, and the assertion can cover all of it.
 */
const READER: UiUser = {
  id: "user-1",
  workspaceId: "workspace-1",
  name: "Sam",
  email: "sam@example.com",
  company: "Example",
  accountType: "personal",
  signupAccountType: "personal",
  isPlatformAdmin: false,
};

function renderAcademy() {
  useAuthStore.setState({ user: READER });
  return render(
    <MemoryRouter initialEntries={["/academy"]}>
      <AcademyPage />
    </MemoryRouter>,
  );
}

/**
 * Every test starts from the state a fresh app boots into, then signs in
 * through the page's own helper. The reset runs before the render, not after
 * it: a store write while a previous render is still mounted is an update
 * outside `act`, and the warning it earns buries the assertion that failed.
 */
beforeEach(() => {
  useAuthStore.setState({ user: null });
});

describe("academy page", () => {
  it("lays the curriculum out as sections a reader can scan", () => {
    renderAcademy();

    // One h1 and a heading per section: the page is read top to bottom, and
    // the outline says what each part of it is before the cards do.
    const levelOne = screen.getAllByRole("heading", { level: 1 });
    expect(levelOne).toHaveLength(1);
    expect(levelOne[0]).toHaveTextContent("Master the tools, earn the certificate");

    for (const heading of [
      "Three tracks, one curriculum",
      "A quiz in every module",
      "Progress that follows your account",
      "Verifiable, and earned",
      "Free, hands-on training for the surveying trade",
      "The workspace is what the curriculum trains you on",
    ]) {
      expect(screen.getByRole("heading", { level: 2, name: heading })).toBeInTheDocument();
    }
  });

  it("ports the tracks, the quiz rule and the certificate from the static page", () => {
    renderAcademy();

    // The three tracks, with the wording the static page carried: this is a
    // port of material that already exists, not a curriculum written here.
    for (const [label, name] of [
      ["Track 01", "Foundations"],
      ["Track 02", "Running the work"],
      ["Track 03", "Growing your practice"],
    ] as const) {
      expect(screen.getByText(label)).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 3, name })).toBeInTheDocument();
    }
    expect(
      screen.getByRole("heading", { level: 3, name: "Quizzes that mean something" }),
    ).toBeInTheDocument();

    // The 100% pass bar and the per-account certificate are the two claims the
    // page cannot soften: they are what a certificate means.
    expect(screen.getByText(/The pass bar:/)).toHaveTextContent("100%");
    expect(screen.getByText(/Everyone who finishes the curriculum/)).toHaveTextContent(
      "kept per account",
    );
  });

  it("says the material is for signed-in accounts, without asking anyone to sign in", () => {
    renderAcademy();

    expect(
      screen.getByText(/The material is for signed-in accounts/),
    ).toBeInTheDocument();
    // The status line stays, because the curriculum is a design and not a
    // shipped course player; a page that hid that would be selling seats on a
    // course nobody can take yet.
    expect(screen.getByText(/Status: the curriculum is not shipped yet/)).toBeInTheDocument();
  });

  it("carries no way back to the old pages: no sign-up, no sign-in, no repository", () => {
    const { container } = renderAcademy();

    const hrefs = Array.from(container.querySelectorAll("a[href]"), (anchor) =>
      anchor.getAttribute("href") ?? "",
    );

    // The buttons that stood on the static page — "Create account", "Read the
    // design", "View the source" — were deleted rather than ported. These are
    // the four addresses they led to, and none of them belongs on a page read
    // by someone who already has an account.
    expect(hrefs.filter((href) => /github\.com/.test(href))).toEqual([]);
    expect(hrefs.filter((href) => /sitesurveyor\.tech\/signup/.test(href))).toEqual([]);
    expect(hrefs.filter((href) => href === "/signup" || href === "/login")).toEqual([]);
    expect(
      hrefs.filter((href) => /(find|academy)\.sitesurveyor\.tech/.test(href)),
    ).toEqual([]);

    // The page's own measure holds no link at all: what it offers is text.
    // Nothing here is a call to action, which is what "no standalone sign-in"
    // and "no account creation" leave behind.
    expect(screen.getByRole("main").querySelectorAll("a[href]")).toHaveLength(0);

    // The labels are gone with the buttons, not merely unlinked: a reader who
    // is already signed in is never invited to create an account or to read
    // the code behind the page.
    expect(screen.queryByText(/create an account/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/view the source/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/read the (design|code)/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^sign in$/i })).not.toBeInTheDocument();
  });
});
