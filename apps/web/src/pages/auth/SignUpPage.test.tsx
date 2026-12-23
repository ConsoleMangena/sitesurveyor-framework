import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import SignUpPage from "./SignUpPage";

vi.mock("../../lib/auth/email-auth.ts", () => ({ signUpWithEmail: vi.fn() }));
vi.mock("../../lib/auth/oauth.ts", () => ({ isEmailAlreadyRegistered: vi.fn() }));
vi.mock("../../lib/auth/provisioning.ts", () => ({ ensureAccountProvisioned: vi.fn() }));
vi.mock("../../components/auth/GitHubButton", () => ({ GitHubButton: () => <button>GitHub</button> }));
vi.mock("../../components/AuthBackground", () => ({ default: () => null }));
vi.mock("../../components/theme/ThemeToggle", () => ({ ThemeToggle: () => null }));

function renderPage() {
  return render(<MemoryRouter><SignUpPage /></MemoryRouter>);
}

function fieldOrder(form: HTMLElement) {
  return Array.from(form.querySelectorAll("input:not([type='radio']), [role='radio']")).map(
    (input) => input.getAttribute("name") ?? input.id,
  );
}

describe("SignUpPage responsive structure", () => {
  it("uses a responsive two-column form without changing field focus order", () => {
    renderPage();

    const submit = screen.getByRole("button", { name: "Create Account" });
    const form = submit.closest("form");
    expect(form).toHaveClass("grid", "grid-cols-1", "items-start", "min-[520px]:grid-cols-2");
    expect(submit).toHaveClass("col-span-full", "w-full");
    expect(screen.getByRole("radiogroup")).toHaveClass(
      "auth-choice-set",
      "grid-cols-1",
      "min-[420px]:grid-cols-2",
    );
    expect(fieldOrder(form!)).toEqual([
      "signup-scope-personal",
      "signup-scope-business",
      "fullName",
      "email",
      "password",
      "confirmPassword",
    ]);

    const emailItem = within(form!).getByLabelText("Email Address").closest("[data-slot='form-item']");
    expect(emailItem).not.toHaveClass("col-span-full");

    fireEvent.click(screen.getByRole("radio", { name: /Business Firm/ }));
    expect(fieldOrder(form!)).toEqual([
      "signup-scope-personal",
      "signup-scope-business",
      "fullName",
      "companyName",
      "email",
      "password",
      "confirmPassword",
    ]);
    expect(within(form!).getByLabelText("Company")).toBeInTheDocument();
    expect(emailItem).toHaveClass("col-span-full");
  });
});

describe("SignUpPage validation feedback", () => {
  it("summarises a failed submit and points each field at its own message", async () => {
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Create Account" }));

    const summary = await screen.findByRole("alert", { name: "Check the form" });
    expect(
      within(summary).getByRole("button", { name: /^Email Address:/ }),
    ).toBeInTheDocument();
    expect(
      within(summary).getByRole("button", { name: /^Confirm Password:/ }),
    ).toBeInTheDocument();

    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("aria-invalid", "true");
    // The strength meter's hint is named alongside the error, so the field is
    // read out with both its message and its guidance.
    const describedBy = (password.getAttribute("aria-describedby") ?? "").split(
      /\s+/,
    );
    expect(describedBy).toContain("signup-password-error");
    expect(describedBy).toContain("signup-password-hint");
    expect(document.getElementById("signup-password-error")).toHaveTextContent(
      "Password must be at least 8 characters.",
    );

    fireEvent.click(
      within(summary).getByRole("button", { name: /^Confirm Password:/ }),
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Confirm Password")).toHaveFocus(),
    );
  });

  it("marks the tab title while the form is invalid and restores it after", async () => {
    document.title = "SiteSurveyor";
    renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Create Account" }));

    await waitFor(() => expect(document.title).toBe("Error: SiteSurveyor"));

    fireEvent.change(screen.getByLabelText("Full Name"), {
      target: { value: "Samuel Vance, PLS" },
    });
    fireEvent.change(screen.getByLabelText("Email Address"), {
      target: { value: "sam@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "correct horse" },
    });
    fireEvent.change(screen.getByLabelText("Confirm Password"), {
      target: { value: "correct horse" },
    });

    await waitFor(() => expect(document.title).toBe("SiteSurveyor"));
  });
});

describe("SignUpPage consent line", () => {
  it("links the terms of service and the privacy policy at their public routes", () => {
    renderPage();

    const terms = screen.getByRole("link", { name: "Terms of Service" });
    const privacy = screen.getByRole("link", { name: "Privacy Policy" });

    expect(terms).toHaveAttribute("href", "/terms");
    expect(privacy).toHaveAttribute("href", "/privacy");

    // The sentence the reader sees, in one paragraph, under the submit button.
    expect(terms.closest("p")).toHaveTextContent(
      "By signing up, you agree to our Terms of Service and Privacy Policy.",
    );
  });
});
