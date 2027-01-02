import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AuthShell from "./AuthShell";
import { useAuthStore } from "../../lib/auth/auth-store";

function renderShell(
  props: Partial<React.ComponentProps<typeof AuthShell>> = {},
) {
  return render(
    <MemoryRouter>
      <AuthShell {...props}>Card body</AuthShell>
    </MemoryRouter>,
  );
}

afterEach(() => {
  act(() => {
    useAuthStore.setState({ sessionExpired: false });
  });
});

describe("AuthShell", () => {
  it("renders the brand block, page heading, children and footer", () => {
    renderShell({
      title: "Welcome back to the field.",
      description: "Sign in to your SiteSurveyor account.",
      footer: <p>New to SiteSurveyor?</p>,
    });

    expect(
      screen.getByRole("heading", { level: 1, name: "SiteSurveyor" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Welcome back to the field." }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Sign in to your SiteSurveyor account."),
    ).toBeInTheDocument();
    expect(screen.getByText("Card body")).toBeInTheDocument();
    expect(screen.getByText("New to SiteSurveyor?")).toBeInTheDocument();
  });

  it("keeps the theme toggle and no longer offers a public escape hatch", () => {
    renderShell();

    expect(
      screen.getByRole("button", { name: /switch to (light|dark) theme/i }),
    ).toBeInTheDocument();
    // The public pages are gone with the public site: the auth top bar must
    // not link out to a route that no longer exists.
    expect(
      screen.queryByRole("link", { name: "Surveyor's Market" }),
    ).not.toBeInTheDocument();
  });

  it("hides the brand wordmark when showBrand is false but keeps title and description", () => {
    renderShell({
      showBrand: false,
      title: "Continue with wallet.",
      description: "Pick a wallet to continue.",
    });

    expect(
      screen.queryByRole("heading", { level: 1, name: "SiteSurveyor" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Continue with wallet." }),
    ).toBeInTheDocument();
    expect(screen.getByText("Pick a wallet to continue.")).toBeInTheDocument();
    expect(screen.getByText("Card body")).toBeInTheDocument();
  });

  it("always draws the footer band, carrying the installer", () => {
    // The band is no longer conditional, and the only download a visitor can
    // take without an account is the installer.
    const { container } = renderShell();

    const band = container.querySelector("footer");
    expect(band).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /download for windows/i }),
    ).toBeInTheDocument();
    expect(band).toHaveTextContent(/download for windows/i);
    // The paper lives on its own page, not beside the sign-in form.
    expect(screen.queryByText(/white paper/i)).not.toBeInTheDocument();
  });

  it("puts a stale session at the top of the card, above the heading", () => {
    useAuthStore.setState({ sessionExpired: true });
    renderShell({ title: "Welcome back to the field." });

    const notice = screen.getByText("Session Expired").closest("[data-tone]");
    const heading = screen.getByRole("heading", {
      level: 2,
      name: "Welcome back to the field.",
    });

    expect(notice).not.toBeNull();
    // It explains the page, not the form, so it is read before the title — and
    // inside the card, which settles with auto margins and therefore scrolls
    // into view from the top rather than above it.
    expect(
      (notice as HTMLElement).compareDocumentPosition(heading) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps a page's own footer content alongside the downloads", () => {
    renderShell({ footer: <p>New to SiteSurveyor?</p> });

    expect(screen.getByText("New to SiteSurveyor?")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /download for windows/i }),
    ).toBeInTheDocument();
  });
});
