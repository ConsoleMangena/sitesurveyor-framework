import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import SignInPage from "./SignInPage.tsx";

const { mockSignInWithEmail, mockEnsureAccountProvisioned } = vi.hoisted(() => ({
  mockSignInWithEmail: vi.fn(),
  mockEnsureAccountProvisioned: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock("../../lib/auth/email-auth.ts", () => ({
  signInWithEmail: (...args: unknown[]) => mockSignInWithEmail(...args),
}));

vi.mock("../../lib/auth/provisioning.ts", () => ({
  ensureAccountProvisioned: (...args: unknown[]) =>
    mockEnsureAccountProvisioned(...args),
}));

const AUTH_USER = { id: "user-1", email: "sam@example.com" };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/login"]}>
      <Routes>
        <Route path="/login" element={<SignInPage />} />
        <Route path="/" element={<div>App home</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function fillForm(email: string, password: string) {
  fireEvent.change(screen.getByLabelText("Email Address"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: password },
  });
}

describe("SignInPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnsureAccountProvisioned.mockResolvedValue(undefined);
    document.title = "SiteSurveyor";
  });

  it("renders the email form plus GitHub option and no wallet option", () => {
    renderPage();

    expect(
      screen.getByRole("heading", { name: "Login" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Email Address")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^login$/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^github$/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /continue with wallet/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /forgot password/i }),
    ).toHaveAttribute("href", "/forgot-password");
    expect(
      screen.getByRole("link", { name: /don't have an account\?/i }),
    ).toHaveAttribute("href", "/signup");
  });

  it("offers the template's persistence box, ticked by default", () => {
    renderPage();

    const box = screen.getByRole("checkbox", { name: /keep me sign in/i });
    expect(box).toBeChecked();

    fireEvent.click(box);
    expect(box).not.toBeChecked();
  });

  it("shows validation errors and never calls auth when the form is empty", async () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));

    expect(await screen.findByText("Enter your email address.")).toBeInTheDocument();
    expect(await screen.findByText("Enter your password.")).toBeInTheDocument();
    expect(mockSignInWithEmail).not.toHaveBeenCalled();
    expect(screen.queryByText("App home")).not.toBeInTheDocument();
  });

  it("rejects a malformed email address", async () => {
    renderPage();

    fillForm("not-an-email", "hunter2");
    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));

    expect(await screen.findByText("Enter a valid email address.")).toBeInTheDocument();
    expect(mockSignInWithEmail).not.toHaveBeenCalled();
  });

  it("signs in, provisions the account, then routes to the app", async () => {
    mockSignInWithEmail.mockResolvedValue({ session: {}, user: AUTH_USER });
    renderPage();

    fillForm("sam@example.com", "correct horse");
    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));

    await waitFor(() =>
      expect(screen.getByText("App home")).toBeInTheDocument(),
    );
    expect(mockSignInWithEmail).toHaveBeenCalledWith({
      email: "sam@example.com",
      password: "correct horse",
    });
    expect(mockEnsureAccountProvisioned).toHaveBeenCalledWith(AUTH_USER);
  });

  it("shows a busy state while the request is in flight", async () => {
    let release!: (value: unknown) => void;
    mockSignInWithEmail.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    renderPage();

    fillForm("sam@example.com", "correct horse");
    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));

    await waitFor(() =>
      expect(screen.getByText("Signing in…")).toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Email Address")).toBeDisabled();

    release({ session: {}, user: AUTH_USER });
    await waitFor(() =>
      expect(screen.getByText("App home")).toBeInTheDocument(),
    );
  });

  it("surfaces the server message when sign-in fails", async () => {
    mockSignInWithEmail.mockRejectedValue(
      new Error("Invalid login credentials"),
    );
    renderPage();

    fillForm("sam@example.com", "wrong password");
    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));

    expect(
      await screen.findByText("Invalid login credentials"),
    ).toBeInTheDocument();
    expect(mockEnsureAccountProvisioned).not.toHaveBeenCalled();
    expect(screen.queryByText("App home")).not.toBeInTheDocument();
  });

  it("blocks sign-in when provisioning cannot complete", async () => {
    mockSignInWithEmail.mockResolvedValue({ session: {}, user: AUTH_USER });
    mockEnsureAccountProvisioned.mockRejectedValue(
      new Error("Add your details to continue."),
    );
    renderPage();

    fillForm("sam@example.com", "correct horse");
    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));

    expect(
      await screen.findByText("Add your details to continue."),
    ).toBeInTheDocument();
    expect(screen.queryByText("App home")).not.toBeInTheDocument();
  });

  it("summarises a failed submit and moves focus to the field it names", async () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));

    const summary = await screen.findByRole("alert", { name: "Check the form" });
    const email = screen.getByLabelText("Email Address");
    const password = screen.getByLabelText("Password");

    // Both messages stay inline, and each field names the one that belongs to
    // it so it is read out on the field rather than only in the summary.
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(email).toHaveAttribute("aria-describedby", "signin-email-error");
    expect(document.getElementById("signin-email-error")).toHaveTextContent(
      "Enter your email address.",
    );
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAttribute("aria-describedby", "signin-password-error");
    expect(document.getElementById("signin-password-error")).toHaveTextContent(
      "Enter your password.",
    );
    expect(
      within(summary).getByRole("button", { name: /^Password:/ }),
    ).toBeInTheDocument();

    fireEvent.click(within(summary).getByRole("button", { name: /^Email Address:/ }));

    await waitFor(() => expect(email).toHaveFocus());
  });

  it("marks the tab title while the form is invalid and restores it after", async () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));

    await waitFor(() => expect(document.title).toBe("Error: SiteSurveyor"));

    fillForm("sam@example.com", "correct horse");

    await waitFor(() => expect(document.title).toBe("SiteSurveyor"));
  });

  it("restores the tab title when the page unmounts with errors showing", async () => {
    const { unmount } = renderPage();

    fireEvent.click(screen.getByRole("button", { name: /^login$/i }));
    await waitFor(() => expect(document.title).toBe("Error: SiteSurveyor"));

    unmount();

    expect(document.title).toBe("SiteSurveyor");
  });
});
