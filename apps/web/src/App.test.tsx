import { act, render, screen } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { useAuthStore } from "./lib/auth/auth-store";
import type { UiUser } from "./features/workspace/types";

const mocks = vi.hoisted(() => ({
  online: true,
  authListener: null as ((event: string) => void) | null,
  getCurrentSession: vi.fn(),
  getCurrentAppUserWithDiagnostics: vi.fn(),
  loadCachedUser: vi.fn(),
  clearCachedUser: vi.fn(),
  saveCachedUser: vi.fn(),
  mapAppUserToUiUser: vi.fn(),
  // A handle rather than an inline vi.fn so a test can make the session a
  // provider signup that still owes the onboarding survey.
  isProviderSignup: vi.fn(() => false),
}));

vi.mock("./lib/supabase/client.ts", () => ({
  isOnline: () => mocks.online,
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn(() => Promise.resolve({ data: null, error: null })) })) })),
    })),
    functions: { invoke: vi.fn() },
  },
}));
vi.mock("./lib/auth/session.ts", () => ({
  getCurrentSession: mocks.getCurrentSession,
  loadStoredSession: vi.fn(() => null),
  onAuthStateChange: (listener: (event: string) => void) => {
    mocks.authListener = listener;
    return { unsubscribe: vi.fn() };
  },
}));
vi.mock("./lib/auth/app-user.ts", () => ({
  getCurrentAppUserWithDiagnostics: mocks.getCurrentAppUserWithDiagnostics,
}));
vi.mock("./lib/auth/authCache.ts", () => ({
  loadCachedUser: mocks.loadCachedUser,
  clearCachedUser: mocks.clearCachedUser,
  saveCachedUser: mocks.saveCachedUser,
}));
vi.mock("./features/workspace/account.ts", () => ({
  mapAppUserToUiUser: mocks.mapAppUserToUiUser,
}));
vi.mock("./lib/auth/provisioning.ts", () => ({
  isProviderSignup: mocks.isProviderSignup,
}));
vi.mock("./lib/ui/body-pointer-events.ts", () => ({
  installBodyPointerEventsGuard: vi.fn(() => vi.fn()),
}));
vi.mock("./hooks/useNoIndexAppRoutes.ts", () => ({
  useNoIndexAppRoutes: vi.fn(),
}));
vi.mock("./components/AppErrorPage", () => ({ default: () => null }));
vi.mock("./components/shared/PublicWebOnly", () => ({
  PublicWebOnly: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("./pages/auth/AccountSecurityPage", () => ({ default: () => null }));
vi.mock("./pages/auth/OnboardingPage", () => ({ default: () => null }));
vi.mock("./pages/auth/SignUpPage", () => ({ default: () => null }));
vi.mock("./pages/auth/ForgotPasswordPage", () => ({ default: () => null }));
vi.mock("./pages/auth/ResetPasswordPage", () => ({ default: () => null }));
vi.mock("./pages/auth/VerifyEmailPage", () => ({ default: () => null }));
vi.mock("./pages/auth/AuthCallbackPage", () => ({ default: () => null }));
// The splash is drawn over the app tree now, not instead of it, so give the
// stub its own handle: PageLoader also renders the word "Loading".
vi.mock("./components/SplashScreen", () => ({
  default: () => <div data-testid="splash">Loading</div>,
}));
vi.mock("./components/GlobalLoader", () => ({ default: () => null }));
vi.mock("./components/ui/sonner", () => ({ Toaster: () => null }));
vi.mock("./components/auth/RecoveryRedirect", () => ({ default: () => null }));
vi.mock("./components/PendingOnboardingRedirect", () => ({ default: () => null }));
vi.mock("./components/WorkspaceRouter", () => ({
  default: () => <div>Workspace</div>,
}));
vi.mock("./pages/auth/SignInPage", () => ({
  default: () => <div>Sign in</div>,
}));

const USER: UiUser = {
  id: "user-1",
  workspaceId: "workspace-1",
  name: "Sam",
  email: "sam@example.com",
  company: "Example",
  accountType: "personal",
  signupAccountType: "personal",
  isPlatformAdmin: false,
};
const SESSION = { user: { id: USER.id } };

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderApp(path = "/workspace") {
  window.history.replaceState({}, "", path);
  render(<App />);
}

describe("App session recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.online = true;
    mocks.authListener = null;
    mocks.getCurrentSession.mockResolvedValue(SESSION);
    mocks.getCurrentAppUserWithDiagnostics.mockResolvedValue({
      context: { session: SESSION, profile: null, defaultWorkspace: null, workspaces: [] },
      diagnostics: {
        profileFetchFailed: false,
        defaultWorkspaceFetchFailed: false,
        workspacesFetchFailed: false,
      },
    });
    mocks.mapAppUserToUiUser.mockReturnValue(USER);
    mocks.loadCachedUser.mockReturnValue(null);
    // clearAllMocks keeps implementations, so restore this default explicitly —
    // a test that turns it on would otherwise leak into the next one.
    mocks.isProviderSignup.mockReturnValue(false);
    useAuthStore.setState({
      user: USER,
      isLoading: false,
      isAuthLoading: true,
      error: "Old error",
      sessionExpired: false,
      pendingOnboarding: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears an online expired session and recovers after sign-in", async () => {
    renderApp();
    await settle();
    expect(screen.getByText("Workspace")).toBeInTheDocument();

    await act(async () => {
      mocks.authListener?.("SIGNED_OUT");
      await vi.advanceTimersByTimeAsync(0);
    });
    // The sign-in page is its own lazy chunk now, so give it a commit to
    // arrive before the store state below is read as rendered output.
    await settle();

    expect(mocks.clearCachedUser).toHaveBeenCalledOnce();
    expect(useAuthStore.getState()).toMatchObject({
      user: null,
      isLoading: false,
      isAuthLoading: false,
      sessionExpired: true,
      pendingOnboarding: false,
      error: null,
    });
    expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    expect(screen.getByText("Sign in")).toBeInTheDocument();

    // The expired session leaves the reader on the sign-in route. The notice
    // that explains why is drawn by the sign-in page itself, which this test
    // replaces with a stub, so it is asserted where it lives:
    // components/SessionExpiredBanner.test.tsx.
    expect(window.location.pathname).toBe("/login");

    await act(async () => {
      mocks.authListener?.("SIGNED_IN");
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(useAuthStore.getState()).toMatchObject({
      user: USER,
      sessionExpired: false,
      isAuthLoading: false,
    });
    expect(screen.getByText("Workspace")).toBeInTheDocument();
  });

  it("ignores failed-refresh sign-out events while offline", async () => {
    mocks.online = false;
    renderApp();
    await settle();

    act(() => mocks.authListener?.("SIGNED_OUT"));

    expect(mocks.clearCachedUser).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toBe(USER);
    expect(useAuthStore.getState().sessionExpired).toBe(false);
    expect(screen.getByText("Workspace")).toBeInTheDocument();
  });

  it("uses a matching cached user only while offline", async () => {
    mocks.online = false;
    mocks.mapAppUserToUiUser.mockReturnValue(null);
    mocks.loadCachedUser.mockReturnValue(USER);
    renderApp();
    await settle();

    expect(mocks.loadCachedUser).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().user).toBe(USER);
    expect(screen.getByText("Workspace")).toBeInTheDocument();
  });

  it("does not restore a cached user when online", async () => {
    mocks.mapAppUserToUiUser.mockReturnValue(null);
    mocks.loadCachedUser.mockReturnValue(USER);
    renderApp();
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });

    expect(mocks.loadCachedUser).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toBeNull();
    expect(screen.getByText("Sign in")).toBeInTheDocument();
  });

  // The bug this pins: the "workspace not ready" branch built the explanation,
  // called setError, and then called setUser(null) — whose store action is
  // `(user) => set({ user, error: null })` — so the message was wiped in the
  // same tick and the reader was left with a blank state and no reason for it.
  // The fix writes the user first and the message second, and this test fails
  // against the old order (error comes back null).
  //
  // A *clean* read that maps to nothing: profile and workspace both answered,
  // so this is the "still being set up" branch rather than the connection-error
  // one, and no retry runs (see the test above).
  it("keeps the workspace-not-ready explanation when a clean read maps to no workspace", async () => {
    mocks.mapAppUserToUiUser.mockReturnValue(null);

    renderApp();
    await settle();

    expect(mocks.getCurrentAppUserWithDiagnostics).toHaveBeenCalledOnce();

    const state = useAuthStore.getState();
    expect(state.user).toBeNull();
    expect(state.pendingOnboarding).toBe(false);
    // Not null: the whole point. Matched by content because the string carries
    // a dev-only suffix under `import.meta.env.DEV`.
    expect(state.error).not.toBeNull();
    expect(state.error).toContain("Your workspace is still being set up");
  });

  // The other end of the same pairing. A GitHub signup that still owes the
  // survey has no workspace on purpose, so it must reach /onboarding with no
  // error — and the reordered writes must still clear the previous one (the
  // store is seeded with "Old error" above), because that branch used to clear
  // the error *before* setUser, which happened to work and should keep working.
  it("leaves no error for a provider signup that still owes onboarding", async () => {
    mocks.mapAppUserToUiUser.mockReturnValue(null);
    mocks.isProviderSignup.mockReturnValue(true);
    mocks.getCurrentAppUserWithDiagnostics.mockResolvedValue({
      context: {
        session: SESSION,
        profile: { auth_signup_account_type: null },
        defaultWorkspace: null,
        workspaces: [],
      },
      diagnostics: {
        profileFetchFailed: false,
        defaultWorkspaceFetchFailed: false,
        workspacesFetchFailed: false,
      },
    });

    renderApp();
    await settle();

    expect(useAuthStore.getState()).toMatchObject({
      user: null,
      pendingOnboarding: true,
      error: null,
    });
  });

  // The splash used to be a gate: App returned it *instead of* the router tree,
  // so nothing painted until the session and workspace answered. These pin the
  // overlay that replaced it, and the shortened wait behind it.
  describe("auth resolution", () => {
    /** Leaves the session check pending, the way a slow network would. */
    function stallSessionCheck() {
      mocks.getCurrentSession.mockReturnValue(new Promise(() => {}));
    }

    it("draws the splash over the app tree instead of gating the first paint", async () => {
      stallSessionCheck();
      useAuthStore.setState({ user: null, isLoading: true, pendingOnboarding: false });

      renderApp("/login");
      await settle();

      // The splash is on screen...
      const splash = screen.getByTestId("splash");
      expect(splash).toBeInTheDocument();
      // ...and the route for the URL has already rendered underneath it, so
      // the browser paints chrome and the sign-in page, not a splash hiding an
      // empty document. As a gate, the splash would be the only thing here.
      expect(screen.getByText("Sign in")).toBeInTheDocument();
      expect(splash.parentElement).toContainElement(screen.getByText("Sign in"));
    });

    it("renders no protected content under the splash while auth resolves", async () => {
      stallSessionCheck();
      // A user object from an earlier resolution must not leak past the guard
      // just because the splash is now an overlay.
      useAuthStore.setState({ user: USER, isLoading: true, pendingOnboarding: false });

      renderApp("/workspace");
      await settle();

      expect(screen.getByTestId("splash")).toBeInTheDocument();
      expect(screen.queryByText("Workspace")).not.toBeInTheDocument();
    });

    it("gives up on a stalled session check after 4s", async () => {
      stallSessionCheck();
      useAuthStore.setState({ user: null, isLoading: true, pendingOnboarding: false });

      renderApp("/login");
      await settle(3999);
      expect(useAuthStore.getState().isLoading).toBe(true);

      await settle(1);
      expect(useAuthStore.getState().isLoading).toBe(false);
      expect(useAuthStore.getState().error).toBe("Session check timed out.");
    });

    it("does not re-fetch a clean read that still does not map", async () => {
      // Profile and workspace both answered; the mapping is still null because
      // the workspace has not been written yet. That is a state, not a blip, so
      // one read is enough.
      mocks.mapAppUserToUiUser.mockReturnValue(null);

      renderApp();
      await settle();

      expect(mocks.getCurrentAppUserWithDiagnostics).toHaveBeenCalledOnce();
      // Resolved without a wait: the old ladder held the answer back for 3.4s.
      expect(useAuthStore.getState().isLoading).toBe(false);
    });

    it("retries a failed read once, and stops there", async () => {
      mocks.mapAppUserToUiUser.mockReturnValue(null);
      mocks.getCurrentAppUserWithDiagnostics.mockResolvedValue({
        context: { session: SESSION, profile: null, defaultWorkspace: null, workspaces: [] },
        diagnostics: {
          profileFetchFailed: true,
          defaultWorkspaceFetchFailed: false,
          workspacesFetchFailed: false,
        },
      });

      renderApp();
      await settle();
      // The first attempt failed and the single short wait is still running.
      expect(mocks.getCurrentAppUserWithDiagnostics).toHaveBeenCalledOnce();

      await settle(300);
      expect(mocks.getCurrentAppUserWithDiagnostics).toHaveBeenCalledTimes(2);

      // And that is the last one: two attempts, one wait.
      await settle(2000);
      expect(mocks.getCurrentAppUserWithDiagnostics).toHaveBeenCalledTimes(2);
    });
  });
});
