import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, Loader2, ShieldAlert } from "lucide-react";
import AuthShell, { AuthMark } from "../../components/auth/AuthShell";
import { Button } from "../../components/ui/button";
import ErrorNotice from "../../components/errors/ErrorNotice";
import { getCurrentSession } from "../../lib/auth/session.ts";
import { supabase } from "../../lib/supabase/client.ts";
import { isDesktopShell } from "../../lib/platform.ts";
import {
  ProvisioningError,
  ensureAccountProvisioned,
} from "../../lib/auth/provisioning.ts";
import { formatAuthUserFacingError } from "../../lib/auth/auth-errors.ts";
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
      const finishWithSession = async (session: Awaited<ReturnType<typeof getCurrentSession>>) => {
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
      try {
        while (!done && Date.now() < deadline) {
          await finishWithSession(await getCurrentSession());
          if (!done) await new Promise((resolve) => setTimeout(resolve, 250));
        }
      } finally {
        authSub.subscription.unsubscribe();
      }

      if (!done) {
        setPhase("failed");
        setMessage(
          "We could not complete the sign-in. The link may have expired — request a new one and try again.",
        );
        // The client's init already tried the URL exchange; surface its real
        // error (e.g. a missing PKCE verifier) instead of only the timeout text.
        try {
          const init = await supabase.auth.initialize();
          const initError = init && "error" in init ? init.error : null;
          if (initError) {
            setDetail(
              initError.name === "AuthPKCECodeVerifierMissingError"
                ? "The sign-in was started in a different app session, so this link cannot be completed here. Start the sign-in again from this app."
                : initError.message,
            );
          }
        } catch {
          // best-effort diagnostics only
        }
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
