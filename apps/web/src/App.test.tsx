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
  isProviderSignup: vi.fn(() => false),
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
vi.mock("./components/SplashScreen", () => ({ default: () => <div>Loading</div> }));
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

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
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

    act(() => mocks.authListener?.("SIGNED_OUT"));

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
});
