import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import { ArrowLeft, Loader2, ShieldAlert } from "lucide-react";
import AuthShell, { AuthMark } from "../../components/auth/AuthShell";
import { Button } from "../../components/ui/button";
import ErrorNotice from "../../components/errors/ErrorNotice";
import { supabase } from "../../lib/supabase/client.ts";
import { isDesktopShell } from "../../lib/platform.ts";
import {
  ProvisioningError,
  ensureAccountProvisioned,
} from "../../lib/auth/provisioning.ts";
import {
  formatAuthInitializationError,
  formatAuthUserFacingError,
} from "../../lib/auth/auth-errors.ts";
import { githubEmailIsUsable } from "../../lib/auth/oauth.ts";
import { getAuthUrlError } from "../../lib/auth/auth-url.ts";
import { useAuthStore } from "../../lib/auth/auth-store";

type Phase = "working" | "needs-details" | "needs-email" | "failed";

/**
 * Landing point for every redirect-based flow: GitHub OAuth, email
 * verification links, and password-recovery links.
 *
 * The Supabase client exchanges the `?code=` / hash token in the URL as the
 * page loads (`detectSessionInUrl`), so all this screen does is wait for
 * that session, run the shared provisioning step the workspace mapper
 * requires, and then hand over. It never trusts query parameters as proof
 * of anything — only the resulting session counts.
 */
export default function AuthCallbackPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const setAuthLoading = useAuthStore((s) => s.setAuthLoading);
  const [phase, setPhase] = useState<Phase>("working");
  const [message, setMessage] = useState<string | null>(null);
  /** Technical reason from the auth client when the URL exchange failed. */
  const [detail, setDetail] = useState<string | null>(null);
  const [emailWasPrivate, setEmailWasPrivate] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    void (async () => {
      // OAuth can return an error in the URL instead of a session.
      const urlError = getAuthUrlError(
        `${window.location.origin}${location.pathname}${location.search}${location.hash}`,
      );
      if (urlError) {
        setPhase("failed");
        setMessage(
          formatAuthUserFacingError(
            urlError,
            "Sign-in could not be completed. Please try signing in again.",
          ),
        );
        return;
      }

      // Wait for the client to finish exchanging the token. On a desktop
      // cold start the OS deep link reloads the webview, and the keychain
      // read plus the code exchange can take far longer than a browser tab —
      // so subscribe to auth state (fires the moment the session lands) and
      // keep a generous deadline: 60s in the desktop shell, 15s in browsers.
      const deadline = Date.now() + (isDesktopShell() ? 60_000 : 15_000);
      let done = false;
      const finishWithSession = async (session: Session | null) => {
        if (done || !session?.user) return;
        done = true;
        {
          try {
            setAuthLoading(true);
            await ensureAccountProvisioned(session.user);
            // Honor a return path passed via router state (e.g. the OAuth
            // consent screen sending the user through sign-in first).
            const stateFrom = (location.state as { from?: unknown } | null)?.from;
            const returnTo =
              typeof stateFrom === "string" && stateFrom.startsWith("/") && !stateFrom.startsWith("//")
                ? stateFrom
                : "/workspace";
            navigate(returnTo, { replace: true });
          } catch (err) {
            // Sign-in itself worked; the account just still has gaps the
            // user can fill. `ensureAccountProvisioned` throws for both of
            // these, so branch on the blocker rather than the message.
            if (err instanceof ProvisioningError) {
              setAuthLoading(false);
              if (err.blocker === "EMAIL_REQUIRED") {
                setEmailWasPrivate(!githubEmailIsUsable(session.user));
                setPhase("needs-email");
                return;
              }
              if (err.blocker === "DETAILS_REQUIRED") {
                setPhase("needs-details");
                return;
              }
              // Provider signup that has not completed the onboarding
              // survey: send them to it. The survey allocates the dashboard
              // (personal or business) on submit.
              if (err.blocker === "ONBOARDING_REQUIRED") {
                setAuthLoading(false);
                navigate("/onboarding", { replace: true });
                return;
              }
            }
            setPhase("failed");
            setMessage(
              formatAuthUserFacingError(
                err,
                "Your account could not be set up. Please try signing in again.",
              ),
            );
            setAuthLoading(false);
          }
          return;
        }
      };
      const { data: authSub } = supabase.auth.onAuthStateChange((_event, session) => {
        void finishWithSession(session);
      });
      let sessionError: unknown = null;
      let initializationTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const initialization = await Promise.race([
          supabase.auth.initialize(),
          new Promise<null>((resolve) => {
            initializationTimer = setTimeout(
              () => resolve(null),
              Math.max(0, deadline - Date.now()),
            );
          }),
        ]);
        if (initializationTimer) clearTimeout(initializationTimer);

        if (!done && !initialization) {
          setPhase("failed");
          setMessage("The sign-in is taking too long to finish. Please start again.");
          setDetail(
            "The secure sign-in session did not finish initializing before the deadline.",
          );
          return;
        }
        if (!done && initialization?.error) {
          setPhase("failed");
          setMessage(
            "We could not restore the secure sign-in session needed to finish signing in.",
          );
          setDetail(formatAuthInitializationError(initialization.error));
          return;
        }

        while (!done && Date.now() < deadline) {
          const { data, error } = await supabase.auth.getSession();
          if (error) {
            sessionError = error;
            break;
          }
          await finishWithSession(data.session);
          if (!done) await new Promise((resolve) => setTimeout(resolve, 250));
        }
      } catch (error) {
        sessionError = error;
      } finally {
        if (initializationTimer) clearTimeout(initializationTimer);
        authSub.subscription.unsubscribe();
      }

      if (!done) {
        setPhase("failed");
        setMessage(
          "The provider returned to SiteSurveyor, but a sign-in session was not created. Please start again.",
        );
        setDetail(
          sessionError
            ? formatAuthInitializationError(sessionError)
            : "Supabase initialized without a session before the sign-in deadline.",
        );
      }
    })();
  }, [location.hash, location.pathname, location.search, location.state, navigate, setAuthLoading]);

  return (
    <AuthShell
      title="Signing you in"
      description="Finishing your SiteSurveyor sign-in."
      footer={
        <Link
          to="/login"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to sign in
        </Link>
      }
    >
      <div className="auth-content auth-note">
        {phase === "working" ? (
          <p role="status" className="auth-status">
            <Loader2
              className="size-5 animate-spin text-primary"
              aria-hidden="true"
            />
            Verifying and loading your workspace…
          </p>
        ) : phase === "needs-details" ? (
          <>
            <AuthMark>
              <ShieldAlert className="size-5" aria-hidden="true" />
            </AuthMark>

            <div className="auth-note-body">
              <h2 className="auth-note-title">A few details to finish</h2>
              <p className="auth-note-lead">
                That sign-in didn&apos;t carry a name we can build your
                workspace from. Create the account once with your details and
                this method will work from then on.
              </p>
            </div>

            <Button asChild>
              <Link to="/signup">Finish setting up</Link>
            </Button>
          </>
        ) : phase === "needs-email" ? (
          <>
            <AuthMark>
              <ShieldAlert className="size-5" aria-hidden="true" />
            </AuthMark>

            <div className="auth-note-body">
              <h2 className="auth-note-title">Add an email address</h2>
              <p className="auth-note-lead">
                {emailWasPrivate
                  ? "That sign-in account keeps its email address private, so SiteSurveyor has nothing to build your account around. Add one and this sign-in will work from then on."
                  : "SiteSurveyor couldn't read an email address off that sign-in, and it needs one for your account. Add one and this sign-in will work from then on."}
              </p>
            </div>

            <Button asChild>
              <Link to="/signup">Add an email address</Link>
            </Button>
          </>
        ) : (
          <>
            <AuthMark tone="danger">
              <ShieldAlert className="size-5" aria-hidden="true" />
            </AuthMark>

            <div className="auth-note-body">
              <h2 className="auth-note-title">
                Sign-in could not be completed
              </h2>
            </div>

            <ErrorNotice tone="danger">{message}</ErrorNotice>
            {detail ? (
              <p className="rounded-md border border-border bg-muted px-3 py-2 text-xs text-muted-foreground">
                Technical detail: {detail}
              </p>
            ) : null}

            <Button asChild>
              <Link to="/login">Back to sign in</Link>
            </Button>
          </>
        )}
      </div>
    </AuthShell>
  );
}
