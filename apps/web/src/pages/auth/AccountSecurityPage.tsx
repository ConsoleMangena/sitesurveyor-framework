import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, Loader2, LogOut } from "lucide-react";

import AccountSecurity from "../../components/auth/AccountSecurity";
import AuthDownloads from "../../components/auth/AuthDownloads";
import { DashboardHeader, DashboardShell } from "../../components/dashboard/DashboardShell.tsx";
import ErrorNotice from "../../components/errors/ErrorNotice";
import SessionExpiredBanner from "../../components/SessionExpiredBanner";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { MainCard } from "../../components/ui/main-card";
import { Skeleton } from "../../components/ui/skeleton";
import { getCurrentUser, signOut } from "../../lib/auth/session.ts";
import { useAuthStore } from "../../lib/auth/auth-store";

/**
 * `/account/security` — manage which credentials can sign you in.
 *
 * Reads the live user object rather than the mapped `UiUser` (which carries
 * no identities), and re-reads it after every link/unlink so the method list
 * reflects what Auth actually has on record.
 *
 * The page wears the account surface — DashboardShell, DashboardHeader and
 * MainCard, the frame Profile and Workspace Settings wear — rather than
 * AuthShell. It is a settings screen that happens to sit outside the workspace
 * sidebar, not a sign-in screen, and until the other account pages moved across
 * it was still wearing the sign-in screen's chrome: a centred card over the
 * auth backdrop, with the white-paper and desktop-download band under it.
 *
 * Two things are kept from the old frame deliberately. The session-expired
 * notice is rendered here because AuthShell used to supply it and nothing else
 * reaches this route — WorkspaceShell supplies it inside the workspace, and
 * this page is not in the workspace. And the panel title carries an explicit
 * heading role rather than a bare <h2>, because index.css styles every h2 at
 * 17px with a bottom margin, unlayered, which would override MainCard's title
 * and leave this one panel reading larger than every other one in the app.
 *
 * The route itself is unchanged and still outside the workspace shell. Moving
 * it into the view registry would change its address and its navigation, which
 * is a separate decision from how it looks.
 */

const METHODS_SUBHEADER =
  "Any one of these gets you in. Keep at least one — the last one can't be removed.";

export default function AccountSecurityPage() {
  const navigate = useNavigate();
  const setUser = useAuthStore((s) => s.setUser);
  const setAuthLoading = useAuthStore((s) => s.setAuthLoading);
  const cachedUser = useAuthStore((s) => s.user);

  const [user, setUserObject] = useState<Awaited<ReturnType<typeof getCurrentUser>>>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const current = await getCurrentUser();
      if (!current) {
        navigate("/login", { replace: true });
        return;
      }
      setUserObject(current);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load your sign-in methods.",
      );
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  useEffect(() => {
    void load();
    // Only on mount: later refreshes come from `onChanged`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleLogout() {
    setAuthLoading(true);
    try {
      await signOut();
      setUser(null);
      navigate("/login", { replace: true });
    } finally {
      setAuthLoading(false);
    }
  }

  const displayName =
    cachedUser?.name || user?.user_metadata?.full_name || "Your account";
  const email = user?.email ?? cachedUser?.email ?? null;

  return (
    <div className="flex min-h-svh flex-1 flex-col">
      <main className="mx-auto w-full max-w-[1680px] flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <DashboardShell className="ss-account w-full max-w-full">
          <SessionExpiredBanner />

          <DashboardHeader
            badge={<Badge variant="secondary">{displayName}</Badge>}
            title="Account security"
            subtitle="Choose how you sign in to SiteSurveyor."
            meta={email ?? "No email on record"}
            actions={
              <>
                <Button asChild variant="outline" size="sm" className="gap-1.5">
                  <Link to="/workspace">
                    <ArrowLeft className="size-4" aria-hidden="true" />
                    Back to workspace
                  </Link>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 text-muted-foreground"
                  onClick={() => void handleLogout()}
                >
                  <LogOut className="size-3.5" aria-hidden="true" />
                  Sign out
                </Button>
              </>
            }
          />

          {error ? (
            <ErrorNotice tone="danger" onDismiss={() => setError(null)}>
              {error}
            </ErrorNotice>
          ) : null}

          {loading || !user ? (
            <MainCard title="How you sign in" subheader={METHODS_SUBHEADER}>
              <div
                className="space-y-3"
                aria-busy="true"
                aria-label="Loading your sign-in methods"
              >
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
              <p
                role="status"
                className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"
              >
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                Loading your sign-in methods…
              </p>
            </MainCard>
          ) : (
            <MainCard
              title={
                <span role="heading" aria-level={2}>
                  How you sign in
                </span>
              }
              subheader={METHODS_SUBHEADER}
            >
              <AccountSecurity
                user={user}
                onChanged={async () => {
                  await load();
                }}
              />
            </MainCard>
          )}
        </DashboardShell>
      </main>

      {/* The two files a reader can take away without an account. AuthShell
          used to render this band under every auth screen; this page is not an
          auth screen any more, but the paper and the Windows build are still
          how a reader gets them, so the band stays. */}
      <footer className="auth-foot">
        <AuthDownloads />
      </footer>
    </div>
  );
}
