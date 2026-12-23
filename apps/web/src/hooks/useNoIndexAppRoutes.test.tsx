import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import { useNoIndexAppRoutes } from "./useNoIndexAppRoutes";

/**
 * The route table is the other half of the rule, and it is read live here on
 * purpose: "/terms" and "/privacy" are the pages `src/lib/seo/routes.ts`
 * publishes, so a test that mounts them exercises the same lookup the app
 * performs rather than a copy of it.
 */

/** The one-line mount `App.tsx` uses: the hook, and nothing on the glass. */
function RouteRobots() {
  useNoIndexAppRoutes();
  return null;
}

/** Stands in for a link the app renders, so a test can leave one route for another. */
function GoTo({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to)}>
      Go to {to}
    </button>
  );
}

function renderAt(path: string, children: ReactNode = null) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <RouteRobots />
      {children}
    </MemoryRouter>,
  );
}

/**
 * The head a published page leaves behind: the tag it wrote for itself and the
 * canonical address it claims. Seeded before render, because the point is what
 * the hook does to state that already exists.
 */
function seedPublicHead(path: string): void {
  const robots = document.createElement("meta");
  robots.setAttribute("name", "robots");
  robots.setAttribute("content", "index, follow");
  document.head.appendChild(robots);

  const canonical = document.createElement("link");
  canonical.setAttribute("rel", "canonical");
  canonical.setAttribute("href", `https://sitesurveyor.tech${path}`);
  document.head.appendChild(canonical);
}

function robotsOf(): string | null {
  return document.head
    .querySelector('meta[name="robots"]')
    ?.getAttribute("content") ?? null;
}

function canonicalOf(): string | null {
  return document.head
    .querySelector('link[rel="canonical"]')
    ?.getAttribute("href") ?? null;
}

describe("useNoIndexAppRoutes", () => {
  afterEach(() => {
    document.head.replaceChildren();
  });

  it("marks a signed-in path noindex, nofollow", () => {
    renderAt("/workspace/42");

    expect(robotsOf()).toBe("noindex, nofollow");
  });

  it("marks the root noindex, nofollow, because it redirects to the sign-in page", () => {
    renderAt("/");

    expect(robotsOf()).toBe("noindex, nofollow");
  });

  it("marks an unknown path noindex, nofollow, because it renders the not-found screen", () => {
    // A static host answers a typo with HTTP 200 and this shell, so the status
    // line is no help to a crawler: only the document can say what it is.
    renderAt("/pricing-2024");

    expect(robotsOf()).toBe("noindex, nofollow");
  });

  it("leaves a published page's own robots tag alone", () => {
    seedPublicHead("/terms");
    renderAt("/terms");

    expect(robotsOf()).toBe("index, follow");
    // Its own tag is reused rather than joined by a second, contradictory one.
    expect(document.head.querySelectorAll('meta[name="robots"]')).toHaveLength(1);
  });

  it("replaces the tag content when a published page is left for a signed-in one", () => {
    seedPublicHead("/terms");
    renderAt("/terms", <GoTo to="/workspace" />);

    fireEvent.click(screen.getByRole("button", { name: "Go to /workspace" }));

    expect(robotsOf()).toBe("noindex, nofollow");
  });

  it("drops a pre-existing canonical on a path that is not a page", () => {
    // The static head names the landing page as canonical; on a signed-in
    // surface that points the crawler at a page it is not looking at.
    seedPublicHead("/");
    renderAt("/workspace/42");

    expect(canonicalOf()).toBeNull();
  });

  it("keeps a pre-existing canonical on a published page", () => {
    seedPublicHead("/privacy");
    renderAt("/privacy");

    expect(canonicalOf()).toBe("https://sitesurveyor.tech/privacy");
  });
});
