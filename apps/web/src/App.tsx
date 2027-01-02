import { lazy, Suspense, useCallback, useEffect } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import SplashScreen from "./components/SplashScreen";
import ErrorBoundary from "./components/ErrorBoundary";
import AppErrorPage from "./components/AppErrorPage";
import RecoveryRedirect from "./components/auth/RecoveryRedirect";
import ProtectedRoute from "./components/ProtectedRoute";
import { PublicWebOnly } from "./components/shared/PublicWebOnly";
import WorkspaceRouter from "./components/WorkspaceRouter";
import { setEngineWorkspace } from "./lib/activeWorkspace";
import PageLoader from "./components/PageLoader";
import GlobalLoader from "./components/GlobalLoader";
import OfflineStatusBanner from "./components/OfflineStatusBanner";
import { PlatformBanner } from "./components/shared/PlatformBanner";
import { Toaster } from "./components/ui/sonner";
import { useNoIndexAppRoutes } from "./hooks/useNoIndexAppRoutes.ts";
import { isTauri } from "./lib/desktop/tauri";

/** Keeps the signed-in routes out of the search index. */
function RouteRobots() {
  useNoIndexAppRoutes();
  return null;
}

const OAuthConsentPage = lazy(() => import("./pages/public/OAuthConsentPage"));
const PublicSurveyPage = lazy(() => import("./pages/public/PublicSurveyPage"));
const TermsPage = lazy(() => import("./pages/public/TermsPage"));
const PrivacyPage = lazy(() => import("./pages/public/PrivacyPage"));
const PaperPage = lazy(() => import("./pages/public/PaperPage"));
/**
 * The two former subdomains.
 *
 * `find.sitesurveyor.tech` and `academy.sitesurveyor.tech` are 301s now — the
 * deploys under `sites/` send every request to `/find/` and `/academy/` — so
 * the printed and bookmarked addresses keep working while the pages
 * themselves are served from here. They are imported with the other lazy
 * pages but mounted inside the `ProtectedRoute` block below, not with the
 * public routes above: the reader is signed in, and the session is what makes
 * the directory and the material theirs.
 */
const FindPage = lazy(() => import("./pages/public/FindPage"));
const AcademyPage = lazy(() => import("./pages/public/AcademyPage"));
const WorkbenchPage = lazy(() => import("./features/workbench/WorkbenchPage"));

/**
 * The auth pages are the first thing a signed-out visitor sees, so all eight
 * used to sit in the entry chunk and had to be parsed before the app could
 * paint anything. Each one is its own route entry with its own chunk instead;
 * the chunk is fetched when its route first renders, in parallel with the
 * session check the router now runs behind the splash.
 */
const SignInPage = lazy(() => import("./pages/auth/SignInPage"));
const SignUpPage = lazy(() => import("./pages/auth/SignUpPage"));
const ForgotPasswordPage = lazy(() => import("./pages/auth/ForgotPasswordPage"));
const ResetPasswordPage = lazy(() => import("./pages/auth/ResetPasswordPage"));
const VerifyEmailPage = lazy(() => import("./pages/auth/VerifyEmailPage"));
const AuthCallbackPage = lazy(() => import("./pages/auth/AuthCallbackPage"));
const AccountSecurityPage = lazy(() => import("./pages/auth/AccountSecurityPage"));
const OnboardingPage = lazy(() => import("./pages/auth/OnboardingPage"));

/**
 * A route-level boundary per auth page, matching how WorkbenchPage is wrapped
 * at its route. One boundary around <Routes> would replace the whole router —
 * including the redirect watchers that live inside it — with a loader every
 * time a page chunk arrives.
 */
function authPage(element: React.ReactNode) {
  return <Suspense fallback={<PageLoader />}>{element}</Suspense>;
}

/** Public routes are browser-only; the desktop shell stays in the workspace. */
function lazyPublic(element: React.ReactNode) {
  return (
    <PublicWebOnly>
      <Suspense fallback={<div className="min-h-screen bg-background" />}>
        {element}
      </Suspense>
    </PublicWebOnly>
  );
}

/**
 * The Sandbox is a desktop feature: the Tauri shell runs the Rust Earth
 * Observation engine in a local Docker container on the user's own machine, so
 * the web build has no engine for the page to talk to. A browser that reaches
 * the path is sent back to the workspace instead of being shown a page that
 * could only fail to connect.
 */
function DesktopOnlySandbox({ children }: { children: React.ReactNode }) {
  if (!isTauri()) return <Navigate to="/workspace" replace />;
  return <>{children}</>;
}
import {
  getCurrentAppUserWithDiagnostics,
  type AppUserContext,
  type AppUserLoadDiagnostics,
} from "./lib/auth/app-user.ts";
import {
  getCurrentSession,
  loadStoredSession,
  onAuthStateChange,
} from "./lib/auth/session.ts";
import { isProviderSignup } from "./lib/auth/provisioning.ts";
import PendingOnboardingRedirect from "./components/PendingOnboardingRedirect";
import { isOnline } from "./lib/supabase/client.ts";
import { installBodyPointerEventsGuard } from "./lib/ui/body-pointer-events.ts";

import {
  saveCachedUser,
  loadCachedUser,
  clearCachedUser,
} from "./lib/auth/authCache.ts";
import { mapAppUserToUiUser } from "./features/workspace/account.ts";
import { useAuthStore } from "./lib/auth/auth-store";

function anyFetchFailed(d: AppUserLoadDiagnostics): boolean {
  return (
    d.profileFetchFailed ||
    d.defaultWorkspaceFetchFailed ||
    d.workspacesFetchFailed
  );
}

function workspaceNotReadyMessage(diagnostics: AppUserLoadDiagnostics): string {
  if (anyFetchFailed(diagnostics)) {
    return (
      "We could not load your profile or workspace (connection or server error). " +
      "Check your network and try signing in again. If this continues, contact support."
    );
  }
  const base =
    "Your workspace is still being set up, or your account is missing a workspace. " +
    "Please try signing in again in a few seconds. " +
    "If this keeps happening, sign out and contact an administrator to verify your account in the database.";
  if (import.meta.env.DEV) {
    return `${base} (Dev: check Supabase profile.default_workspace_id and workspace_members.)`;
  }
  return base;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
    promise.then(
      (value) => { window.clearTimeout(timeoutId); resolve(value); },
      (error) => { window.clearTimeout(timeoutId); reject(error); },
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * True when the signed-in session is a provider signup (GitHub) that
 * has not completed the onboarding survey yet.
 *
 * The signup trigger deliberately leaves these accounts without a workspace
 * and without `auth_signup_account_type`, so `mapAppUserToUiUser` returns
 * null for them by design. That state needs the onboarding form, not the
 * generic "workspace not ready" error. The profile row is the authority (the
 * metadata mirror can lag), and a failed profile fetch stays a network
 * problem — flagging it here would route a connection error into the survey.
 */
function isPendingProviderOnboarding(
  context: AppUserContext,
  diagnostics: AppUserLoadDiagnostics,
): boolean {
  if (diagnostics.profileFetchFailed || !context.profile) return false;
  if (!context.session?.user) return false;
  return (
    isProviderSignup(context.session.user) &&
    !context.profile.auth_signup_account_type
  );
}

/**
 * How long each auth read may take before the error path takes over.
 *
 * Deliberately fail-fast. The splash used to hide the whole wait, so 8s and
 * 10s cost nothing the user could see; now the overlay lifts only once
 * `isLoading` clears, so a stalled read keeps the app painted-but-covered for
 * exactly that long. 4s covers a cold Supabase round trip with margin, and 6s
 * leaves room for the profile and workspace reads behind it.
 */
const SESSION_TIMEOUT_MS = 4000;
const WORKSPACE_TIMEOUT_MS = 6000;

/**
 * One retry, one short wait — and only for a genuinely transient condition.
 *
 * A *failed* read is transient: the request never reached the server, so the
 * next attempt can succeed. A *clean* read that still does not map is not:
 * the profile and workspace both answered, the signup trigger simply has not
 * written the workspace yet. Sleeping there changed nothing — it delayed the
 * same "your workspace is still being set up" answer by 3.4s (the old
 * 0/400ms/1s/2s ladder) for a state only time and the trigger can fix.
 */
const RETRY_DELAY_MS = 300;
const MAX_ATTEMPTS = 2;

/** At most two attempts, with at most one short wait between them. */
async function mapUserWithRetries(): Promise<{
  user: ReturnType<typeof mapAppUserToUiUser>;
  diagnostics: AppUserLoadDiagnostics;
  context: AppUserContext;
}> {
  let lastResult: {
    context: AppUserContext;
    diagnostics: AppUserLoadDiagnostics;
  } = {
    context: {
      session: null,
      profile: null,
      defaultWorkspace: null,
      workspaces: [],
    },
    diagnostics: {
      profileFetchFailed: false,
      defaultWorkspaceFetchFailed: false,
      workspacesFetchFailed: false,
    },
  };

  // When offline, don't waste time retrying network calls.
  if (!isOnline()) {
    const { context, diagnostics } = await getCurrentAppUserWithDiagnostics();
    lastResult = { context, diagnostics };
    const mapped = mapAppUserToUiUser(context);
    return { user: mapped, diagnostics, context };
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      await sleep(RETRY_DELAY_MS);
    }

    const { context, diagnostics } = await getCurrentAppUserWithDiagnostics();
    lastResult = { context, diagnostics };
    const mapped = mapAppUserToUiUser(context);
    if (mapped) {
      return { user: mapped, diagnostics, context };
    }
    // Nothing failed, so there is nothing for a retry to fix.
    if (!anyFetchFailed(diagnostics)) {
      return { user: null, diagnostics, context };
    }
  }

  return {
    user: null,
    diagnostics: lastResult.diagnostics,
    context: lastResult.context,
  };
}

export default function App() {
  const { setUser, setLoading, setAuthLoading, setError, setSessionExpired, setPendingOnboarding } =
    useAuthStore();
  const isLoading = useAuthStore((s) => s.isLoading);
  const user = useAuthStore((s) => s.user);

  /**
   * Ends a session that resolved to nobody, and keeps the reason why.
   *
   * The store's `setUser` is `(user) => set({ user, error: null })`: writing a
   * user retires the error. That is right when a user appears (their old error
   * is stale) and wrong when one disappears — `setError(msg); setUser(null)`
   * wipes `msg` in the same tick, so the reader is dropped on /login with a
   * blank state instead of the explanation the branch just built. The message
   * therefore has to be written *after* the user is cleared.
   *
   * Both writes live here rather than at each branch so the order cannot drift
   * per branch. It is the closest the store allows to a single write: it
   * exposes no combined `user + error` action, and auth-store.ts is outside
   * this file's scope, so the ordering is what we can honestly control. The
   * pairing is pinned by App.test.tsx ("keeps the workspace-not-ready
   * explanation..."), which fails if it is ever reordered.
   */
  const clearUserWithError = useCallback(
    (message: string | null) => {
      setUser(null);
      setError(message);
    },
    [setUser, setError],
  );

  // Every engine call names the workspace it is about; the engine checks the
  // membership, so this only says where the work belongs.
  useEffect(() => {
    setEngineWorkspace(user?.workspaceId);
  }, [user?.workspaceId]);

  const syncUser = useCallback(async () => {
    try {
      let session = await withTimeout(getCurrentSession(), SESSION_TIMEOUT_MS, "Session check");
      if (!session && !isOnline()) {
        session = loadStoredSession();
      }
      if (!session) {
        clearCachedUser();
        setUser(null);
        setLoading(false);
        return;
      }

      const {
        user: mappedUser,
        diagnostics,
        context,
      } = await withTimeout(
        mapUserWithRetries(),
        WORKSPACE_TIMEOUT_MS,
        "Workspace loading",
      );
      if (mappedUser) {
        saveCachedUser(mappedUser);
        setUser(mappedUser);
        setPendingOnboarding(false);
      } else {
        const cached = !isOnline() ? loadCachedUser() : null;
        if (cached && cached.id === session.user.id) {
          setUser(cached);
          setPendingOnboarding(false);
        } else if (isPendingProviderOnboarding(context, diagnostics)) {
          // A GitHub signup that still owes the onboarding survey: not
          // an error. Route it to the survey (PendingOnboardingRedirect) and
          // keep the session; the survey allocates the workspace on submit.
          // `null` because there is nothing to report — the survey is the next
          // screen, not a failure.
          clearUserWithError(null);
          setPendingOnboarding(true);
        } else {
          setPendingOnboarding(false);
          // The account is signed in but maps to no workspace: say so. This is
          // the message that used to be built and then thrown away.
          clearUserWithError(workspaceNotReadyMessage(diagnostics));
        }
      }
    } catch (err) {
      // Same pairing as the branches above, for the same reason: the user is
      // cleared first so the message written after it is the one that stays.
      clearUserWithError(
        err instanceof Error
          ? err.message
          : "Unexpected error while loading your workspace.",
      );
    } finally {
      setLoading(false);
    }
  }, [setUser, setLoading, setPendingOnboarding, clearUserWithError]);

  useEffect(() => {
    // A modal that closes can leave <body> with pointer events disabled, which
    // freezes the whole UI until the page is reloaded.
    return installBodyPointerEventsGuard();
  }, []);

  useEffect(() => {
    // Desktop-shell-only initialisation: deep-link routing, offline tile cache,
    // update check, and the offline outbox. All no-ops in the browser.
    let disposed = false;
    void (async () => {
      const { isTauri, loadEvent, loadFs } = await import("./lib/desktop/tauri.ts");
      if (!isTauri() || disposed) return;

      const { applyDeepLinkRouting } = await import("./lib/desktop/deepLinks.ts");
      applyDeepLinkRouting();

      const { installTileCache } = await import("./lib/desktop/tileCache.ts");
      installTileCache();

      const { checkForDesktopUpdate } = await import("./lib/desktop/updates.ts");
      void checkForDesktopUpdate();

      // Tray menu "Check for updates" reaches the webview as this event.
      const { listen } = await loadEvent();
      await listen("desktop://check-update", () => void checkForDesktopUpdate());

      const { flushOutbox, listOutbox } = await import("./lib/offline/outbox.ts");
      const { uploadWorkspaceAttachment } = await import("./lib/repositories/attachments.ts");
      const fs = await loadFs();
      const { BaseDirectory } = await (await import("./lib/desktop/tauri.ts")).loadPath();
      const flush = async () => {
        await flushOutbox(async (entry) => {
          if (entry.type !== "attachment-upload") return;
          const meta = JSON.parse(
            await fs.readTextFile(`${entry.payloadDir}meta.json`, { baseDir: BaseDirectory.AppData }),
          ) as { name: string; type: string } & Record<string, unknown>;
          const bytes = await fs.readFile(`${entry.payloadDir}file.bin`, { baseDir: BaseDirectory.AppData });
          const file = new File([bytes], meta.name, { type: meta.type });
          const { name: _name, type: _type, ...rest } = meta;
          await uploadWorkspaceAttachment(entry.workspaceId, file, rest);
        });
      };
      if ((await listOutbox()).length > 0) void flush();
      window.addEventListener("online", () => void flush());
    })();
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let isMounted = true;

    void syncUser();

    const subscription = onAuthStateChange((event) => {
      if (!isMounted) return;
      if (event === "SIGNED_OUT") {
        if (!isOnline()) {
          // Ignore sign-out events triggered by failed token refresh while offline.
          return;
        }
        clearCachedUser();
        setUser(null);
        setLoading(false);
        setAuthLoading(false);
        setSessionExpired(true);
        setPendingOnboarding(false);
        return;
      }
      if (event === "SIGNED_IN" || event === "USER_UPDATED") {
        setSessionExpired(false);
        // SIGNED_IN fires as soon as SIWS succeeds, which is before signup
        // finishes writing the profile. USER_UPDATED runs after that write so
        // the session is mapped as a recognised account instead of bouncing
        // the user back to "wallet not recognised".
        setAuthLoading(true);
        void syncUser().finally(() => setAuthLoading(false));
      }
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [syncUser, setSessionExpired, setAuthLoading, setPendingOnboarding, setLoading, setUser]);

  // The splash is an overlay, not a gate. The tree below renders on the very
  // first commit, so the browser paints chrome and the route for the URL while
  // the session and workspace resolve behind it — and the lazy chunks those
  // routes need start downloading then, instead of after the network answers.
  // Route protection is untouched: ProtectedRoute still renders nothing until
  // `isLoading` clears, so no protected content can appear under the splash.
  //
  // Why keep an overlay at all: a returning user landing on `/` is sent to
  // /login by the router before the session answers, so without one they would
  // read the sign-in page as "I was signed out" for as long as the check takes.
  // The trade-off is that the app is painted but not visible (and not
  // clickable) for that window, so the wait itself has to stay short — hence
  // the fail-fast timeouts and the single retry above.
  return (
    <ErrorBoundary>
      <GlobalLoader />
      <OfflineStatusBanner />
      <PlatformBanner />
      <Toaster position="bottom-right" richColors closeButton />
      <BrowserRouter>
        <RecoveryRedirect />
        <PendingOnboardingRedirect />
        <RouteRobots />
        <Routes>
          {/* Unified sign-in: email, GitHub, or hand off to the wallet page. */}
          <Route
            path="/login"
            element={
              user ? (
                <Navigate to="/workspace" replace />
              ) : (
                authPage(<SignInPage />)
              )
            }
          />
          <Route
            path="/signup"
            element={
              user ? (
                <Navigate to="/workspace" replace />
              ) : (
                authPage(<SignUpPage />)
              )
            }
          />
          <Route
            path="/forgot-password"
            element={
              user ? (
                <Navigate to="/workspace" replace />
              ) : (
                authPage(<ForgotPasswordPage />)
              )
            }
          />
          {/* Reached from the emailed reset link; a session may already exist. */}
          <Route path="/reset-password" element={authPage(<ResetPasswordPage />)} />
          <Route path="/verify-email" element={authPage(<VerifyEmailPage />)} />
          {/* OAuth + email-link landing point; provisioning runs inside. */}
          <Route path="/auth/callback" element={authPage(<AuthCallbackPage />)} />
          <Route element={<ProtectedRoute allowPendingOnboarding />}>
            <Route path="/onboarding" element={authPage(<OnboardingPage />)} />
          </Route>
          <Route
            path="/auth/wallet"
            element={<Navigate to="/login" replace />}
          />
          <Route element={<ProtectedRoute />}>
            <Route path="/account/security" element={authPage(<AccountSecurityPage />)} />
          </Route>
          {/* SiteSurveyor as an OAuth 2.1 provider — a system screen, not a
              public page. */}
          <Route
            path="/oauth/consent"
            element={lazyPublic(<OAuthConsentPage />)}
          />
          {/* Public, read-only view of one shared survey run — no sign-in needed. */}
          <Route path="/survey/:token" element={lazyPublic(<PublicSurveyPage />)} />
          {/* The terms and the privacy policy are drafts, but they are the two
              documents the sign-up screen points at, so a visitor has to be
              able to read them before an account exists. Public means public:
              outside every ProtectedRoute, like the shared survey above. */}
          <Route path="/terms" element={lazyPublic(<TermsPage />)} />
          <Route path="/privacy" element={lazyPublic(<PrivacyPage />)} />
          <Route path="/paper" element={lazyPublic(<PaperPage />)} />
          {/* The app is a system now: the root sends you to the workspace
              when signed in and to the door when not. */}
          <Route
            path="/"
            element={
              user ? (
                <Navigate to="/workspace" replace />
              ) : (
                <Navigate to="/login" replace />
              )
            }
          />
          <Route element={<ProtectedRoute />}>
            <Route path="/workspace/*" element={
              <WorkspaceRouter />
            } />
            {/* The Sandbox: a QGIS-style window over the Earth Observation
                engine. Desktop only — the shell runs that engine in a local
                Docker container on the user's own machine, so a browser is
                sent home rather than shown a page with nothing to connect to. */}
            <Route
              path="/workbench"
              element={
                <DesktopOnlySandbox>
                  <Suspense fallback={<PageLoader />}>
                    <WorkbenchPage />
                  </Suspense>
                </DesktopOnlySandbox>
              }
            />
            {/* Find and the Academy, the two pages the subdomains used to
                serve. They sit inside this block on purpose: same origin as
                the portal, so the session and the row-level rules that guard
                the workspace guard them too, and a reader with no session is
                sent to the door the same way `/workspace` would send them.
                The public chrome they wear (`PublicPage`) is layout, not
                permission. Neither path is in `PUBLIC_ROUTES`, which is what
                makes the app write `noindex` on them, and both are named in
                `APP_ONLY_PREFIXES`, which is what writes the `Disallow:` lines
                in `robots.txt`. Each is wrapped by the same per-route Suspense
                boundary the auth pages use, so a chunk arriving late costs a
                loader rather than the router. */}
            <Route path="/find" element={authPage(<FindPage />)} />
            <Route path="/academy" element={authPage(<AcademyPage />)} />
            <Route path="*" element={<AppErrorPage kind="not-found" />} />
          </Route>
          <Route
            path="*"
            element={<Navigate to="/" replace />}
          />
        </Routes>
      </BrowserRouter>
      {/* Last in the tree so it paints over GlobalLoader and the banners at
          the same z-index; it lifts the moment `isLoading` clears. */}
      {isLoading && <SplashScreen hold />}
    </ErrorBoundary>
  );
}
