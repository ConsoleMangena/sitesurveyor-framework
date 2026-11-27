import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AuthCallbackPage from "./AuthCallbackPage.tsx";
import { supabase } from "../../lib/supabase/client.ts";

const { mockGetSession, mockEnsureAccountProvisioned, ProvisioningError } =
  vi.hoisted(() => {
    class ProvisioningError extends Error {
      readonly blocker: string;

      constructor(blocker: string, message: string) {
        super(message);
        this.name = "ProvisioningError";
        this.blocker = blocker;
      }
    }
    return {
      mockGetSession: vi.fn(),
      mockEnsureAccountProvisioned: vi.fn(),
      ProvisioningError,
    };
  });

vi.mock("../../lib/auth/provisioning.ts", () => ({
  ProvisioningError,
  ensureAccountProvisioned: (...args: unknown[]) =>
    mockEnsureAccountProvisioned(...args),
}));

function githubUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "user-1",
    email: "sam@example.com",
    user_metadata: { full_name: "Sam Ranger" },
    identities: [],
    ...overrides,
  };
}

function renderCallback(search = "") {
  return render(
    <MemoryRouter initialEntries={[`/auth/callback${search}`]}>
      <Routes>
        <Route path="/auth/callback" element={<AuthCallbackPage />} />
        <Route path="/signup" element={<div>Sign up screen</div>} />
        <Route path="/login" element={<div>Sign in screen</div>} />
        <Route path="/workspace" element={<div>App workspace</div>} />
        <Route path="/onboarding" element={<div>Onboarding screen</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("AuthCallbackPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSession.mockResolvedValue({
      data: { session: { user: githubUser() } },
      error: null,
    });
    vi.spyOn(supabase.auth, "getSession").mockImplementation(
      (...args: unknown[]) => mockGetSession(...args) as never,
    );
    vi.spyOn(supabase.auth, "initialize").mockResolvedValue({
      error: null,
    } as never);
    mockEnsureAccountProvisioned.mockResolvedValue({ created: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows the root cause of an initialization failure", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    vi.spyOn(supabase.auth, "initialize").mockResolvedValue({
      error: {
        name: "AuthUnknownError",
        message: "Unexpected error during initialization",
        originalError: new TypeError("Storage adapter failed"),
      },
    } as never);

    renderCallback();

    expect(
      await screen.findByText("Technical detail: TypeError: Storage adapter failed"),
    ).toBeInTheDocument();
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it("shows a deadline error when initialization never settles", async () => {
    vi.useFakeTimers();
    vi.spyOn(supabase.auth, "initialize").mockReturnValue(
      new Promise(() => {}) as never,
    );

    renderCallback();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });

    expect(
      screen.getByText(
        "Technical detail: The secure sign-in session did not finish initializing before the deadline.",
      ),
    ).toBeInTheDocument();
    expect(mockGetSession).not.toHaveBeenCalled();
  });

  it("surfaces a session read error instead of waiting for the deadline", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: null },
      error: new TypeError("Keychain read failed"),
    });

    renderCallback();

    expect(
      await screen.findByText("Technical detail: TypeError: Keychain read failed"),
    ).toBeInTheDocument();
  });

  it("waits for the session, provisions the account and hands over", async () => {
    renderCallback();

    expect(await screen.findByText("App workspace")).toBeInTheDocument();
    expect(mockEnsureAccountProvisioned).toHaveBeenCalledTimes(1);
  });

  it("rejects provider errors returned in the URL fragment", async () => {
    renderCallback("#error=access_denied&error_description=User+cancelled+sign-in");

    expect(await screen.findByText("User cancelled sign-in")).toBeInTheDocument();
    expect(mockGetSession).not.toHaveBeenCalled();
    expect(mockEnsureAccountProvisioned).not.toHaveBeenCalled();
  });

  it("does not decode an already-decoded error a second time", async () => {
    renderCallback("?error_description=Progress+100%25+complete");

    expect(await screen.findByText("Progress 100% complete")).toBeInTheDocument();
  });

  it("turns GoTrue's provider error into an actionable explanation", async () => {
    renderCallback(
      "?error=server_error&error_description=Error+getting+user+profile+from+external+provider",
    );

    expect(
      await screen.findByRole("heading", {
        name: "Sign-in could not be completed",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/hand your profile back to SiteSurveyor/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/external provider/)).toBeNull();
  });

  it("tells a user whose GitHub app is not enabled what to do", async () => {
    renderCallback("?error_description=Provider+is+not+enabled");

    expect(await screen.findByText(/isn't enabled on this deployment/)).toBeInTheDocument();
  });

  it("sends a private-email GitHub account to add an address instead of failing", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: { user: githubUser({ email: undefined }) } },
      error: null,
    });
    mockEnsureAccountProvisioned.mockRejectedValue(
      new ProvisioningError("EMAIL_REQUIRED", "Add an email address."),
    );

    renderCallback();

    expect(
      await screen.findByRole("heading", { name: "Add an email address" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/keeps its email address private/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Add an email address" }),
    ).toHaveAttribute("href", "/signup");
    expect(
      screen.queryByRole("heading", { name: "Sign-in could not be completed" }),
    ).toBeNull();
  });

  it("changes the wording when GitHub reported an address the session lost", async () => {
    mockGetSession.mockResolvedValue({
      data: {
        session: {
          user: githubUser({
            email: undefined,
            identities: [
              {
                id: "identity-1",
                provider: "github",
                created_at: "2026-11-03T00:00:00Z",
                identity_data: { email: "sam@example.com" },
              },
            ],
          }),
        },
      },
      error: null,
    });
    mockEnsureAccountProvisioned.mockRejectedValue(
      new ProvisioningError("EMAIL_REQUIRED", "Add an email address."),
    );

    renderCallback();

    expect(
      await screen.findByText(/couldn't read an email address off that sign-in/),
    ).toBeInTheDocument();
  });

  it("keeps a nameless account on the finish-setup path", async () => {
    mockEnsureAccountProvisioned.mockRejectedValue(
      new ProvisioningError("DETAILS_REQUIRED", "Add your name."),
    );

    renderCallback();

    expect(
      await screen.findByRole("heading", { name: "A few details to finish" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /finish setting up/i }),
    ).toHaveAttribute("href", "/signup");
  });

  it("sends a provider signup that owes the survey to onboarding, not an error", async () => {
    mockEnsureAccountProvisioned.mockRejectedValue(
      new ProvisioningError(
        "ONBOARDING_REQUIRED",
        "Tell us a little about yourself to finish setting up this account.",
      ),
    );

    renderCallback();

    expect(await screen.findByText("Onboarding screen")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Sign-in could not be completed" }),
    ).toBeNull();
    expect(screen.queryByText(/Tell us a little about yourself/)).toBeNull();
  });

  it("still reports genuine provisioning failures", async () => {
    mockEnsureAccountProvisioned.mockRejectedValue(new Error("Backend is down"));

    renderCallback();

    expect(await screen.findByText("Backend is down")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Sign-in could not be completed" }),
    ).toBeInTheDocument();
  });
});
